// Shared parts of the Launch Drills: safe requests, findings, the report, the browser page and the command line.
// Uses only Node.js itself. Copyright (c) 2026 Pawan Gunjkar. See LICENSE.txt.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, join, resolve } from 'node:path';

export const RESULTS = resolve(process.env.LAUNCH_DRILLS_RESULTS || 'launch-drills-results');
const MAX_BODY = 5_000_000;

export class UserError extends Error {}

// ---------------------------------------------------------------- where a drill may run
const isLocal = (host) => /^(localhost|127(\.\d{1,3}){3}|\[::1\]|.+\.localhost|.+\.test)$/i.test(host);

/** Drills run on this computer by default. Another host needs its exact name typed by its owner. */
export function targetUrl(text, ownHost = '') {
  let url;
  try { url = new URL(String(text).trim()); } catch { throw new UserError(`"${text}" is not a full address. Example: http://localhost:3000`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new UserError('The address must start with http:// or https://');
  if (url.username || url.password) throw new UserError('Please remove the name and password from the address.');
  if (!isLocal(url.hostname) && ownHost.trim().toLowerCase() !== url.hostname.toLowerCase()) {
    throw new UserError(`${url.hostname} is not on this computer. If it is your own test copy, type "${url.hostname}" in "Your test site". Never drill a live app or someone else's app.`);
  }
  return url;
}

export function headerLines(text) {
  const headers = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^([!#$%&'*+.^_`|~\w-]+)\s*:\s*(.+)$/.exec(line.trim());
    if (!m) throw new UserError('Write each login header on its own line, like "Cookie: session=abc". One of the lines does not look like that.');
    headers[m[1].toLowerCase()] = m[2];
  }
  return headers;
}

export const lines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** One request. Never follows a redirect, so a login header cannot travel to another site. */
export async function send(url, { method = 'GET', headers = {}, body, timeout = 20_000 } = {}) {
  const started = performance.now();
  try {
    const res = await fetch(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    const chunks = []; let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return { status: res.status, ok: res.status >= 200 && res.status < 300, headers: Object.fromEntries(res.headers), cookies: res.headers.getSetCookie(), text, size, ms: performance.now() - started };
  } catch (e) {
    const why = e.name === 'TimeoutError' ? `no answer in ${timeout / 1000} seconds` : e.cause?.code === 'ECONNREFUSED' ? 'nothing is running at that address' : (e.cause?.code || e.message);
    return { status: 0, ok: false, headers: {}, cookies: [], text: '', size: 0, ms: performance.now() - started, error: why };
  }
}

export const jsonOf = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
export const leaksCode = (text) => /\bat .+\(?[^\s()]+:\d+:\d+\)?|Traceback \(most recent call last\)|\bSQLITE_[A-Z]+|syntax error at or near|java\.lang\.\w+|node_modules[\\/]/.test(text);

// ---------------------------------------------------------------- findings
const LEVELS = { problem: 0, warning: 1, unknown: 2, ok: 3 };
/** meaning: what it means for the business. evidence: what the drill saw. fix: what to ask a developer or an AI tool for. */
export const problem = (title, meaning, evidence, fix) => ({ level: 'problem', title, meaning, evidence, fix });
export const warning = (title, meaning, evidence, fix) => ({ level: 'warning', title, meaning, evidence, fix });
export const unknown = (title, meaning, evidence = '') => ({ level: 'unknown', title, meaning, evidence });
export const good = (title, evidence = '') => ({ level: 'ok', title, evidence });

export const count = (n, word, many = word + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;

export function verdict(findings) {
  const n = (l) => findings.filter((f) => f.level === l).length;
  if (n('problem')) return `${count(n('problem'), 'problem')} to fix before launch`;
  if (n('unknown') && !n('ok')) return 'The drill could not finish';
  if (n('warning')) return `No serious problem found, ${count(n('warning'), 'thing')} to improve`;
  return n('unknown') ? 'No problem found, but some checks could not run' : 'Every check in this drill passed';
}

export function fixRequest(tool, findings) {
  const open = findings.filter((f) => f.fix && f.level !== 'ok').sort((a, b) => LEVELS[a.level] - LEVELS[b.level]);
  if (!open.length) return '';
  return [`I tested my app with ${tool}. Please fix the problems below.`,
    'Fix one at a time. For each one, show me the change, add a test that fails without it, and do not change anything else.', '',
    ...open.flatMap((f, i) => [`${i + 1}. ${f.title}`, `   What the test saw: ${f.evidence}`, `   What I need: ${f.fix}`, ''])].join('\n').trim();
}

/** Remove every secret that the user typed from anything that is shown or saved. */
export function hide(value, secrets) {
  const list = secrets.filter((s) => s && s.length >= 6).sort((a, b) => b.length - a.length);
  const clean = (v) => typeof v === 'string' ? list.reduce((t, s) => t.split(s).join('[hidden]'), v)
    : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v;
  return clean(value);
}
const secretsOf = (tool, values) => tool.fields.filter((f) => f.secret).flatMap((f) => {
  const text = String(values[f.name] || '');
  return [text, ...lines(text).flatMap((l) => { const v = l.replace(/^[\w-]+\s*:\s*/, ''); return [v, ...v.split(/[;\s]+/), ...v.split(/[;\s]+/).map((p) => p.replace(/^[^=]+=/, ''))]; })];
}).filter((s) => !/^(bearer|basic|cookie|authorization)$/i.test(s));

// ---------------------------------------------------------------- report
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LABEL = { problem: 'Fix before launch', warning: 'Improve', unknown: 'Not checked', ok: 'Passed' };

export const STYLE = `
:root{--ink:#17202b;--soft:#55606e;--line:#dfe3e8;--bg:#f6f5f1;--card:#fff;--accent:#c2410c;--problem:#b42318;--warning:#8a5a00;--unknown:#55606e;--ok:#17693a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:820px;margin:0 auto;padding:36px 20px 80px}h1{font-size:32px;line-height:1.15;margin:0 0 6px;letter-spacing:-.02em}h2{font-size:20px;margin:34px 0 12px}
.brand{font-weight:700;color:var(--accent);margin:0 0 18px}.lead{color:var(--soft);margin:0 0 24px;max-width:62ch}
.verdict{font-size:22px;font-weight:700;padding:18px 20px;background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 20px}
.f{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 20px;margin:0 0 12px}.f h3{margin:4px 0 6px;font-size:18px;line-height:1.3}.f p{margin:6px 0;overflow-wrap:anywhere}
.tag{font-size:13px;font-weight:700}.problem .tag{color:var(--problem)}.warning .tag{color:var(--warning)}.unknown .tag{color:var(--unknown)}.ok .tag{color:var(--ok)}
.ev{color:var(--soft);font-size:15px}.ok{padding:10px 20px}.ok h3{font-size:16px;font-weight:600;margin:2px 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;font:14px/1.5 ui-monospace,Consolas,monospace}
.note{color:var(--soft);font-size:14px;margin-top:32px}`;

export function reportBody({ tool, about, findings, notes = [] }) {
  const sorted = [...findings].sort((a, b) => LEVELS[a.level] - LEVELS[b.level]);
  const fix = fixRequest(tool.name, findings);
  return `<div class="verdict">${esc(verdict(findings))}</div>
${sorted.map((f) => `<section class="f ${f.level}"><span class="tag">${LABEL[f.level]}</span><h3>${esc(f.title)}</h3>${f.meaning ? `<p>${esc(f.meaning)}</p>` : ''}${f.evidence ? `<p class="ev">What the drill saw: ${esc(f.evidence)}</p>` : ''}${f.fix ? `<p><strong>How to fix it:</strong> ${esc(f.fix)}</p>` : ''}</section>`).join('\n')}
${fix ? `<h2>Paste this into your AI tool</h2><pre id="fix">${esc(fix)}</pre>` : ''}
${notes.map((n) => `<p>${esc(n)}</p>`).join('\n')}
<p class="note">${esc(about)}. This drill tries a fixed list of mistakes on a test copy. It cannot prove that an app is safe.</p>`;
}

export const reportPage = (r) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(r.tool.name)} report</title><style>${STYLE}</style></head><body><main><p class="brand">Launch Drills</p><h1>${esc(r.tool.name)} report</h1><p class="lead">${esc(r.tool.tagline)}</p>${reportBody(r)}</main></body></html>`;

export function reportText(r) {
  const sorted = [...r.findings].sort((a, b) => LEVELS[a.level] - LEVELS[b.level]);
  return [`${r.tool.name}: ${verdict(r.findings)}`, '', ...sorted.flatMap((f) => [`[${LABEL[f.level]}] ${f.title}`, ...(f.meaning ? [`  ${f.meaning}`] : []), ...(f.evidence ? [`  Saw: ${f.evidence}`] : []), ...(f.fix ? [`  Fix: ${f.fix}`] : [])]), ...(r.notes?.length ? ['', ...r.notes] : [])].join('\n');
}

export function saveFile(name, text) {
  mkdirSync(RESULTS, { recursive: true });
  const path = join(RESULTS, basename(name));
  writeFileSync(path, text);
  return path;
}
export function loadJson(name) {
  try { return JSON.parse(readFileSync(join(RESULTS, basename(name)), 'utf8')); } catch { return undefined; }
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

// ---------------------------------------------------------------- run one drill
export async function runTool(tool, actionId, input, log = () => {}) {
  const action = tool.actions.find((a) => a.id === actionId);
  if (!action) throw new UserError(`Choose one of: ${tool.actions.map((a) => a.id).join(', ')}`);
  const values = {};
  for (const f of tool.fields) {
    const used = !f.for || f.for.includes(action.id);
    let v = input[f.name] ?? f.value ?? '';
    if (f.type === 'number') {
      v = Number(v);
      if (used && (!Number.isFinite(v) || v < f.min || v > f.max)) throw new UserError(`"${f.label}" must be from ${f.min} to ${f.max}.`);
    } else if (f.type === 'check') v = v === true || v === 'true';
    else v = String(v);
    if (used && f.required && (v === '' || v === false)) throw new UserError(f.type === 'check' ? `Please confirm: ${f.label}` : `Please fill in "${f.label}".`);
    if (f.options && v !== '' && !f.options.some(([id]) => id === v)) throw new UserError(`"${f.label}" must be one of: ${f.options.map(([id]) => id).join(', ')}`);
    values[f.name] = v;
  }
  const secrets = secretsOf(tool, values);
  try {
    const result = await action.run(values, (t) => log(hide(t, secrets)));
    const clean = hide({ findings: result.findings, notes: result.notes || [] }, secrets);
    const report = { tool, ...clean, about: `${tool.name} ${tool.version}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC` };
    report.file = saveFile(`${tool.id}-${action.id}-${stamp()}.html`, reportPage(report));
    return report;
  } catch (e) { e.message = hide(e.message, secrets); throw e; }
}

// ---------------------------------------------------------------- browser page
const field = (f) => {
  const attrs = `id="${f.name}" name="${f.name}" ${f.for ? `data-for="${f.for.join(' ')}"` : ''}`;
  const input = f.options ? `<select ${attrs}>${f.options.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')}</select>`
    : f.type === 'area' ? `<textarea ${attrs} rows="${f.rows || 4}" spellcheck="false" placeholder="${esc(f.example)}">${esc(f.value)}</textarea>`
    : `<input ${attrs} type="${f.secret ? 'password' : f.type || 'text'}"${f.type === 'number' ? ' step="any"' : ''} autocomplete="off" placeholder="${esc(f.example)}" value="${esc(f.value)}">`;
  if (f.type === 'check') return `<label class="row check" data-row="${f.name}"><input ${attrs} type="checkbox"> <span>${esc(f.label)}</span></label>`;
  return `<div class="row" data-row="${f.name}"><label for="${f.name}">${esc(f.label)}${f.required ? '' : ' <small>(optional)</small>'}</label>${f.help ? `<p>${esc(f.help)}</p>` : ''}${input}</div>`;
};

const page = (tool, key, nonce) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(tool.name)}</title><style nonce="${nonce}">${STYLE}
.row{margin:0 0 20px}.row label{font-weight:650}.row small{font-weight:400;color:var(--soft)}.row p{margin:2px 0 6px;color:var(--soft);font-size:15px}
input:not([type=checkbox]),select,textarea{width:100%;font:15px/1.5 ui-monospace,Consolas,monospace;padding:10px 12px;border:1px solid #b9c0c9;border-radius:7px;background:#fff;color:var(--ink)}
.check{display:flex;gap:10px;align-items:flex-start}.check input{width:19px;height:19px;margin-top:3px;flex:none}
button{font:650 16px system-ui,sans-serif;padding:12px 20px;border-radius:7px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;margin:0 10px 10px 0}button.second{background:#fff;color:var(--accent)}button:disabled{opacity:.55;cursor:wait}
:focus-visible{outline:3px solid #f59e5b;outline-offset:2px}.tabs{margin:0 0 22px}.error{color:var(--problem);font-weight:650}#log{color:var(--soft)}.stop{border-left:0;background:#fff4e5;border-radius:10px;padding:14px 18px;margin:0 0 26px}[hidden]{display:none!important}</style></head>
<body><main><p class="brand">Launch Drills</p><h1>${esc(tool.name)}</h1><p class="lead">${esc(tool.tagline)}</p>
<p class="stop"><strong>Use a test copy with made-up data.</strong> ${esc(tool.warning)}</p>
${tool.practice ? '<p><button type="button" class="second" id="practice">Fill in the practice app values</button></p>' : ''}
${tool.actions.length > 1 ? `<div class="tabs" role="group" aria-label="Step">${tool.actions.map((a) => `<button type="button" class="second" data-tab="${a.id}">${esc(a.label)}</button>`).join('')}</div>` : ''}
<form id="form">${tool.fields.map(field).join('\n')}<button id="go">Run</button><p id="log" role="status"></p><p id="error" class="error" role="alert"></p></form>
<div id="out"></div></main>
<script nonce="${nonce}">
const actions=${JSON.stringify(tool.actions.map(({ id, label, button }) => ({ id, label, button }))).replace(/</g, '\\u003c')};let now=actions[0].id;const $=(s)=>document.querySelector(s);
function show(id){now=id;for(const b of document.querySelectorAll('[data-tab]')){const on=b.dataset.tab===id;b.className=on?'':'second';b.setAttribute('aria-pressed',on)}
for(const e of document.querySelectorAll('[data-for]'))document.querySelector('[data-row="'+e.name+'"]').hidden=!e.dataset.for.split(' ').includes(id);$('#go').textContent=actions.find(a=>a.id===id).button}
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>{show(b.dataset.tab);$('#out').innerHTML=''};show(now);
const practice=${JSON.stringify(tool.practice || {}).replace(/</g, '\\u003c')};if($('#practice'))$('#practice').onclick=()=>{for(const [k,v] of Object.entries(practice))$('#'+k).value=v;$('#log').textContent='Filled in. Start the practice app first (see START-HERE), then press the button above.'};
$('#form').onsubmit=async(e)=>{e.preventDefault();const values={};for(const i of $('#form').querySelectorAll('[name]'))values[i.name]=i.type==='checkbox'?i.checked:i.value;
$('#go').disabled=true;$('#error').textContent='';$('#out').innerHTML='';$('#log').textContent='Running. This can take a minute.';
try{const r=await fetch('/run',{method:'POST',headers:{'content-type':'application/json','x-drill-key':${JSON.stringify(key)}},body:JSON.stringify({action:now,values})});const d=await r.json();
if(d.error)$('#error').textContent=d.error;else{$('#out').innerHTML=d.html;const p=document.createElement('p');p.textContent='Report saved: '+d.file;$('#out').append(p);const f=$('#fix');if(f){const b=document.createElement('button');b.type='button';b.textContent='Copy the fix request';b.onclick=async()=>{await navigator.clipboard.writeText(f.textContent);b.textContent='Copied'};f.after(b)}$('#out').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})}}
catch{$('#error').textContent='The drill stopped. Is its window still open?'}$('#log').textContent='';$('#go').disabled=false};
</script></body></html>`;

export function startPage(tool, { port = 0, open = true } = {}) {
  const key = randomBytes(24).toString('base64url');
  const same = (given) => { const a = Buffer.from(String(given)), b = Buffer.from(key); return a.length === b.length && timingSafeEqual(a, b); };
  const server = createServer(async (req, res) => {
    const nonce = randomBytes(16).toString('base64');
    const reply = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` }); res.end(body); };
    // Only this computer's own browser page may use the server: exact host name, plus a one-time key.
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) return reply(403, 'text/plain', 'Forbidden');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/' && same(url.searchParams.get('key'))) return reply(200, 'text/html; charset=utf-8', page(tool, key, nonce));
    if (req.method === 'POST' && url.pathname === '/run' && same(req.headers['x-drill-key'])) {
      let text = '';
      for await (const c of req) { text += c; if (text.length > 6_000_000) return reply(413, 'application/json', '{"error":"That is too much text."}'); }
      try {
        const { action, values } = JSON.parse(text);
        const r = await runTool(tool, action, values, (t) => console.log(t));
        return reply(200, 'application/json', JSON.stringify({ html: reportBody(r), file: r.file }));
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e.message);
        return reply(200, 'application/json', JSON.stringify({ error: e instanceof UserError ? e.message : `Something went wrong inside the drill: ${e.message}` }));
      }
    }
    return reply(404, 'text/plain', 'Not found. Use the full address shown in the drill window.');
  });
  return new Promise((ready, fail) => server.on('error', fail).listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${server.address().port}/?key=${key}`;
    if (open) {
      const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', address]] : process.platform === 'darwin' ? ['open', [address]] : ['xdg-open', [address]];
      spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    }
    ready({ server, address });
  }));
}

// ---------------------------------------------------------------- command line
export async function main(tool, argv = process.argv.slice(2)) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) { console.error('Launch Drills need Node.js 22.13 or newer. Get it from https://nodejs.org'); return 2; }
  if (argv[0] === '--help' || argv[0] === '-h') {
    console.log(`${tool.name} ${tool.version}: ${tool.tagline}\n\nOpen in the browser:   node ${tool.id}.mjs\nRun without a browser: node ${tool.id}.mjs <step> settings.json\n\nSteps:\n${tool.actions.map((a) => `  ${a.id.padEnd(10)} ${a.label}`).join('\n')}\n\nSettings:\n${tool.fields.map((f) => `  ${f.name.padEnd(12)} ${f.label}${f.required ? ' (needed)' : ''}${f.options ? ': ' + f.options.map(([o]) => o).join(', ') : ''}${f.value ? ` [${String(f.value).slice(0, 40)}]` : ''}`).join('\n')}\n\nA value like "env:NAME" is read from an environment variable, so secrets stay out of the file.\nThe exit code is 1 when there is something to fix before launch.`);
    return 0;
  }
  if (!argv.length || argv[0] === '--no-open') {
    const { address } = await startPage(tool, { open: !argv.length });
    console.log(`${tool.name} is open in your browser. If not, open this address:\n\n  ${address}\n\nKeep this window open. Press Ctrl+C to stop.`);
    return undefined;
  }
  try {
    if (!argv[1]) throw new UserError(`Add a settings file. See: node ${tool.id}.mjs --help`);
    let settings;
    try { settings = JSON.parse(readFileSync(argv[1], 'utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new UserError(`Could not read ${argv[1]}: ${e.message}`); }
    for (const [k, v] of Object.entries(settings)) {
      if (!tool.fields.some((f) => f.name === k)) throw new UserError(`There is no setting called "${k}". See --help.`);
      if (Array.isArray(v)) settings[k] = v.join('\n');
      else if (v && typeof v === 'object') settings[k] = JSON.stringify(v);
      settings[k] = typeof settings[k] === 'string' ? settings[k].replace(/^env:(\w+)$/, (_, n) => { if (!process.env[n]) throw new UserError(`The environment variable ${n} is not set.`); return process.env[n]; }) : settings[k];
    }
    const r = await runTool(tool, argv[0], settings, (t) => console.error(t));
    console.log(reportText(r) + `\n\nReport: ${r.file}`);
    return r.findings.some((f) => f.level === 'problem') ? 1 : 0;
  } catch (e) {
    console.error(e instanceof UserError ? e.message : `Something went wrong inside the drill: ${e.message}`);
    return 2;
  }
}
export const start = (tool) => main(tool).then((code) => { if (code !== undefined) process.exitCode = code; });
