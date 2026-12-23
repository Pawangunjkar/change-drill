// Change Drill: what did the last edit change that nobody asked for?
import { targetUrl, headerLines, lines, send, jsonOf, saveFile, loadJson, problem, warning, unknown, good, count, start, UserError } from './core.mjs';

const WATCHED = ['content-type', 'cache-control', 'location', 'access-control-allow-origin', 'content-security-policy', 'strict-transport-security', 'x-frame-options', 'x-content-type-options'];
const SECRET_NAME = /pass(word|wd)?|secret|token|hash|salt|api_?key|ssn|iban|card/i;
const typeOf = (v) => v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v;
const short = (v) => { const t = JSON.stringify(v) ?? 'nothing'; return t.length > 90 ? t.slice(0, 90) + '…' : t; };

/** Every difference between two JSON values: [place, kind, before, after] */
export function diff(a, b, at = '') {
  if (typeOf(a) !== typeOf(b)) return [[at, 'type', a, b]];
  if (typeOf(a) === 'list') return [...(a.length === b.length ? [] : [[at, 'length', a.length, b.length]]), ...a.slice(0, b.length).flatMap((x, i) => diff(x, b[i], `${at}[${i}]`))];
  if (typeOf(a) === 'object') return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => !(k in b) ? [[`${at}.${k}`, 'gone', a[k]]] : !(k in a) ? [[`${at}.${k}`, 'new', undefined, b[k]]] : diff(a[k], b[k], `${at}.${k}`));
  return a === b ? [] : [[at, 'value', a, b]];
}
const general = (place) => place.replace(/\[\d+\]/g, '[]');

const parse = (text) => lines(text).map((l) => {
  const m = /^(?:(GET|POST)\s+)?(\/\S*)\s*(.*)$/i.exec(l);
  if (!m || (m[3] && jsonOf(m[3]) === undefined)) throw new UserError(`"${l}" is not a request. Examples: /api/invoices or POST /api/search {"q":"bakery"}`);
  return { name: `${(m[1] || 'GET').toUpperCase()} ${m[2]}${m[3] ? ' ' + m[3] : ''}`, method: (m[1] || 'GET').toUpperCase(), path: m[2], body: m[3] || undefined };
});

async function visit(base, req, headers) {
  const url = new URL(req.path, base);
  if (url.origin !== base.origin) throw new UserError(`"${req.path}" is on another site.`);
  const r = await send(url, { method: req.method, headers: { ...headers, ...(req.body ? { 'content-type': 'application/json' } : {}) }, body: req.body });
  return { status: r.status, error: r.error, headers: { ...Object.fromEntries(WATCHED.filter((h) => r.headers[h]).map((h) => [h, r.headers[h]])),
    ...Object.fromEntries(r.cookies.map((c) => [`cookie ${c.split('=')[0]}`, c.split(';').slice(1).map((x) => x.trim()).filter((x) => /^(httponly|secure|samesite)/i.test(x)).sort().join('; ') || 'no protection'])) }, body: jsonOf(r.text) ?? r.text };
}
const file = (name) => `change-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'app'}.json`;

async function record(v, log) {
  const base = targetUrl(v.base, v.ownHost), login = headerLines(v.headers), requests = parse(v.requests), entries = [], findings = [];
  if (!requests.length) throw new UserError('Please list at least one page.');
  for (const req of requests) {
    log(`Recording ${req.name}`);
    const first = await visit(base, req, login);
    // Asked twice, so values that move by themselves (times, random ids) are not reported later.
    const second = req.method === 'GET' ? await visit(base, req, login) : first;
    const moving = [...new Set(diff(first.body, second.body).map(([place]) => general(place)))];
    const guest = req.method === 'GET' && Object.keys(login).length ? await visit(base, req, {}) : undefined;
    if (first.status === 0) { findings.push(unknown(`${req.name} did not answer`, 'It was not recorded.', first.error)); continue; }
    entries.push({ ...req, login: first, guest: guest && { status: guest.status }, moving });
    findings.push(good(`Recorded ${req.name}`, `status ${first.status}${guest ? `, without a login ${guest.status}` : ''}${moving.length && moving[0] ? `. Moves by itself: ${moving.slice(0, 5).join(', ')}` : ''}`));
  }
  if (!entries.length) return { findings };
  saveFile(file(v.name), JSON.stringify({ made: new Date().toISOString(), entries }));
  return { findings, notes: [`Saved ${count(entries.length, 'page')}. Now let your AI tool make its change, start the app again with the same test data, and choose "After the change".`, 'The recording holds the answers of your test app. It does not hold your login.'] };
}

async function compare(v, log) {
  const base = targetUrl(v.base, v.ownHost), login = headerLines(v.headers), old = loadJson(file(v.name));
  if (!old) throw new UserError(`There is no recording called "${v.name}". Choose "Before the change" first.`);
  const findings = [], ignore = new Set(lines(v.ignore).map((x) => x.startsWith('.') ? x : `.${x}`));
  const hadLogin = old.entries.some((e) => e.guest);
  if (hadLogin && !Object.keys(login).length) throw new UserError('The recording was made with a login. Please fill in the same login.');
  const alive = await send(base);
  if (alive.status === 0) throw new UserError(`Your app did not answer at ${base.origin}: ${alive.error}. Start it and try again.`);
  for (const e of old.entries) {
    log(`Checking ${e.name}`);
    const start_ = findings.length, was = e.login, is = await visit(base, e, login);
    if (e.guest) {
      const g = await visit(base, e, {});
      const open = (s) => s >= 200 && s < 300;
      if (!open(e.guest.status) && open(g.status)) findings.push(problem(`${e.name} now opens without a login`, 'The change removed a login check. Strangers can read this page.', `Without a login: before status ${e.guest.status}, now ${g.status}`, `Put the login check on ${e.path} back, exactly as it was, and add a test that fails when it is missing.`));
      else if (open(e.guest.status) && !open(g.status)) findings.push(warning(`${e.name} now needs a login`, 'That may be what you wanted. If not, visitors are locked out.', `Without a login: before status ${e.guest.status}, now ${g.status || g.error}`, `If this page should be public, let visitors without a login open ${e.path} again.`));
    }
    if ([401, 403].includes(was.status) && is.status >= 200 && is.status < 300) {
      findings.push(problem(`${e.name} now opens for a customer who was refused before`, 'The change removed a permission check.', `Before: status ${was.status}. Now: status ${is.status}`, `Put the permission check on ${e.path} back, exactly as it was, and add a test that fails when it is missing.`));
      continue;
    }
    if (is.status !== was.status) {
      const worse = is.status === 0 || (was.status < 400 && is.status >= 400);
      findings.push((worse ? problem : warning)(`${e.name} ${worse ? 'stopped working' : 'answers differently'}`, worse ? 'Customers who use this page now get an error.' : 'The kind of answer changed.', `Before: status ${was.status}. Now: ${is.error || `status ${is.status}`}`, `Make ${e.name} answer with status ${was.status} again, unless I asked for this change.`));
      if (worse) continue;
    }
    for (const h of new Set([...Object.keys(was.headers), ...Object.keys(is.headers)])) {
      const x = was.headers[h], y = is.headers[h];
      if (x === y || (/content-security-policy/.test(h) && x && y && x.replace(/nonce-[^']+/g, '') === y.replace(/nonce-[^']+/g, ''))) continue;
      const risky = (h.startsWith('cookie ') && x && y && x.split('; ').some((p) => !y.includes(p))) || (h === 'cache-control' && /private|no-store/.test(x || '') && !/private|no-store/.test(y || '')) || (h === 'access-control-allow-origin' && y === '*') || (/security|x-frame|x-content/.test(h) && !y);
      findings.push((risky ? problem : warning)(`${e.name}: ${h} changed`, risky ? 'This line protects your customers. The change made it weaker.' : 'Browsers and caches read this line.', `Before: ${x ?? 'not there'}. Now: ${y ?? 'not there'}`, `Set ${h} on ${e.path} back to: ${x ?? 'not sent'}. Change it only if I asked for it.`));
    }
    if (typeof was.body === 'string' && typeof is.body === 'string') {
      if (was.body !== is.body && !e.moving.includes('')) findings.push(warning(`${e.name}: the page changed`, 'Open it and look.', `Before: ${count(was.body.length, 'character')}. Now: ${is.body.length.toLocaleString('en-US')}`, `Tell me what changed on ${e.path} and why.`));
    } else {
      const groups = new Map();
      for (const [place, kind, x, y] of diff(was.body, is.body)) {
        const g = general(place);
        if (e.moving.some((m) => m && (g === m || g.startsWith(m + '.') || g.startsWith(m + '['))) || ignore.has(g) || [...ignore].some((i) => g.endsWith(i))) continue;
        const key = `${kind} ${g}`; groups.set(key, groups.get(key) ? { ...groups.get(key), n: groups.get(key).n + 1 } : { kind, g, x, y, n: 1 });
      }
      for (const { kind, g, x, y, n } of groups.values()) {
        const at = g.replace(/^\./, '') || 'the whole answer', times = n > 1 ? ` (${n} times)` : '';
        const fixIt = `In ${e.name}, put "${at}" back as it was, unless I asked for this change.`;
        if (kind === 'gone') findings.push(problem(`${e.name}: "${at}" is gone`, 'Any screen or customer that uses it will break.', `Before: ${short(x)}${times}`, fixIt));
        else if (kind === 'type') findings.push(problem(`${e.name}: "${at}" has a different type`, 'A screen that expects the old type can break.', `Before: ${short(x)}. Now: ${short(y)}${times}`, fixIt));
        else if (kind === 'new') findings.push((SECRET_NAME.test(g) ? problem : warning)(`${e.name}: "${at}" is new`, SECRET_NAME.test(g) ? 'The name looks like a secret that should never reach a browser.' : 'Check that it is safe for customers to see.', `${SECRET_NAME.test(g) ? 'Value not shown' : `Now: ${short(y)}`}${times}`, `Remove "${at}" from ${e.name}, unless I asked for it.`));
        else findings.push(warning(`${e.name}: ${kind === 'length' ? `the number of items in "${at}"` : `"${at}"`} changed`, kind === 'length' ? 'Customers may see too much or too little.' : 'Check whether you wanted this.', `Before: ${short(x)}. Now: ${short(y)}${times}`, fixIt));
      }
    }
    if (findings.length === start_) findings.push(good(`${e.name} is the same`, `status ${is.status}`));
  }
  return { findings, notes: [`Compared with the recording from ${old.made.slice(0, 16).replace('T', ' ')} UTC. Changes that you asked for are listed too.`] };
}

export const tool = {
  id: 'change-drill', name: 'Change Drill', version: '1.0.0',
  tagline: 'Shows what an AI edit really changed: lost login checks, missing data, broken pages.',
  warning: 'Record before the edit, compare after it, and use the same test data both times.',
  actions: [{ id: 'record', label: '1. Before the change', button: 'Record the app now', run: record }, { id: 'compare', label: '2. After the change', button: 'Compare with the recording', run: compare }],
  practice: { base: 'http://localhost:4310', name: 'practice', headers: 'Cookie: session=asha-session-token', requests: '/api/me\n/api/invoices\n/api/invoices/101\n/api/admin/customers' },
  fields: [
    { name: 'base', label: 'Address of your test app', required: true, example: 'http://localhost:3000' },
    { name: 'ownHost', label: 'Your test site', help: 'Only if the app is not on this computer: type its name to confirm that it is your own test copy.', example: 'staging.example.com' },
    { name: 'name', label: 'Name of the recording', required: true, value: 'my app' },
    { name: 'headers', label: 'Login of a test customer', type: 'area', secret: true, rows: 2, help: 'Press F12, open Network, click a request, and copy its Cookie or Authorization line. With a login, the drill also checks every page without it.', example: 'Cookie: session=...' },
    { name: 'requests', for: ['record'], label: 'Pages to watch', type: 'area', rows: 6, required: true, help: 'One on each line. POST is possible too, but use it only for requests that change nothing, such as a search.', example: '/api/me' },
    { name: 'ignore', for: ['compare'], label: 'Fields to ignore', type: 'area', rows: 2, example: 'updated_at' },
  ],
};
if (import.meta.main ?? process.argv[1]?.endsWith('change-drill.mjs')) start(tool);
