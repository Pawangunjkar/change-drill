import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { fileURLToPath } from 'node:url';

const folder = process.env.LAUNCH_DRILLS_RESULTS = mkdtempSync(join(tmpdir(), 'drills-'));
const { makeApp } = await import('../practice-app/app.mjs');
const { runTool, startPage, targetUrl, headerLines, send, UserError } = await import('../core.mjs');
const { tool } = await import('../change-drill.mjs');

async function up(t, server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const app = (t, options) => up(t, makeApp(options));
const serve = (t, handler) => up(t, createServer(handler));
const titles = (r, level) => r.findings.filter((f) => f.level === level).map((f) => f.title);
const settings = (base, name) => ({ ...tool.practice, base, name });

test('finds an edit that broke the login check', async (t) => {
  const one = settings(await app(t, { fixed: true }), 'one'); await runTool(tool, 'record', one);
  const r = await runTool(tool, 'compare', { ...one, base: await app(t) }), p = titles(r, 'problem');
  assert.equal(p.length, 4);
  assert.match(p.join('|'), /invoices\/101 now opens without a login/); assert.match(p.join('|'), /cache-control changed/);
  assert.match(p.join('|'), /admin\/customers now opens for a customer who was refused/);
});
test('says nothing when nothing changed', async (t) => {
  const one = settings(await app(t), 'two'); await runTool(tool, 'record', one);
  const r = await runTool(tool, 'compare', { ...one, base: await app(t) });
  assert.deepEqual(r.findings.map((f) => f.level), ['ok', 'ok', 'ok', 'ok']);
});
test('missing, changed, secret and weaker', async (t) => {
  let after = false;
  const base = await serve(t, (q, s) => {
    if (q.url === '/gone' && after) s.statusCode = 500;
    s.setHeader('set-cookie', after ? 'sid=1; Path=/' : 'sid=1; HttpOnly; Secure'); s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify(after ? { total: '5', items: [{ id: 1 }], password_hash: 'zzzz' } : { total: 5, items: [{ id: 1 }, { id: 2 }], name: 'Asha' }));
  });
  await runTool(tool, 'record', { base, requests: '/a\n/gone', name: 'three' }); after = true;
  const r = await runTool(tool, 'compare', { base, name: 'three' });
  assert.deepEqual(titles(r, 'problem'), ['GET /a: cookie sid changed', 'GET /a: "total" has a different type', 'GET /a: "name" is gone', 'GET /a: "password_hash" is new', 'GET /gone stopped working']);
  assert.ok(!JSON.stringify(r).includes('zzzz'));
  await assert.rejects(runTool(tool, 'compare', { base, name: 'never' }), UserError);
  await assert.rejects(runTool(tool, 'compare', { base: 'http://127.0.0.1:9', name: 'three' }), /did not answer/);
});
test('the login is in no saved file, and page text cannot become code', async (t) => {
  let n = 0;
  const base = await serve(t, (q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ note: '<img src=x onerror=alert(1)>', items: Array(++n > 3 ? 1 : 2).fill('<img src=x>') })); });
  const one = { base, name: 'four', requests: '/x', headers: 'Cookie: session=AAAsecretAAA' };
  await runTool(tool, 'record', one);
  const r = await runTool(tool, 'compare', one), html = readFileSync(r.file, 'utf8');
  assert.ok(titles(r, 'warning').length); assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('AAAsecretAAA') && !readFileSync(join(folder, 'change-four.json'), 'utf8').includes('AAAsecretAAA'));
});
test('only this computer, or a host the owner typed', () => {
  for (const ok of ['http://localhost:3000', 'http://127.0.0.1', 'http://[::1]:80', 'http://app.test']) targetUrl(ok);
  for (const bad of ['https://example.com', 'http://localhost.example.com', 'http://169.254.169.254/', 'http://10.0.0.5', 'file:///etc/passwd', 'http://a:b@localhost']) assert.throws(() => targetUrl(bad), UserError, bad);
  targetUrl('https://staging.example.com', 'staging.example.com');
  assert.throws(() => headerLines('just a token'));
});
test('a redirect is never followed, so a login cannot leave', async (t) => {
  let hit = 0;
  const other = await serve(t, (q, s) => { hit++; s.end(); });
  const base = await serve(t, (q, s) => { s.writeHead(302, { location: other }); s.end(); });
  assert.equal((await send(base, { headers: { cookie: 'x=y' } })).status, 302); assert.equal(hit, 0);
});
test('the local page answers only its own browser tab', async (t) => {
  const { server, address } = await startPage(tool, { open: false }); t.after(() => server.close());
  const url = new URL(address);
  assert.equal((await fetch(address)).status, 200); assert.equal((await fetch(url.origin)).status, 404);
  assert.equal((await fetch(url.origin + '/run', { method: 'POST', body: '{}' })).status, 404);
  assert.equal(await new Promise((r) => request({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, headers: { host: 'evil.example' } }, (x) => r(x.statusCode)).end()), 403);
});
for (const file of ['change-drill.mjs', 'bin.mjs']) test(`command line: ${file} records, compares and sets the exit code`, async (t) => {
  const run = (step, s) => { const f = join(folder, 'settings.json'); writeFileSync(f, JSON.stringify(s)); return new Promise((r) => execFile(process.execPath, [fileURLToPath(new URL(`../${file}`, import.meta.url)), step, f], (e, out) => r([e?.code ?? 0, out]))); };
  const one = settings(await app(t, { fixed: true }), file);
  assert.equal((await run('record', one))[0], 0); assert.equal((await run('compare', one))[0], 0);
  const [code, out] = await run('compare', { ...one, base: await app(t) });
  assert.equal(code, 1); assert.match(out, /4 problems to fix before launch/);
});
