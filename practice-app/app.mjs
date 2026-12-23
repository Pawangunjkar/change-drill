// Tiny Invoice: a practice app for the Launch Drills.
//   node app.mjs          has the mistakes that the drills look for. NEVER put it on the internet.
//   node app.mjs --fixed  the same app with those mistakes fixed.
// Everything is in memory and made up. The "AI" is fake and free.
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const SECRET = 'whsec_practice_only_123456';

export function makeApp({ fixed = false, seed = '' } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO customers (id,email,name,plan) VALUES (1,'asha@example.com','Asha Rao','free'),(2,'ben@example.com','Ben Cole','free'),(3,'admin@example.com','Admin','pro');
    INSERT INTO invoices (id,customer_id,client,amount_cents,status,created_at) VALUES (101,1,'Blue Door Bakery',42000,'sent','2026-11-02 09:00:00'),(102,1,'Hill Street Dental',18500,'paid','2026-11-09 10:30:00'),(201,2,'Nova Gym',9900,'draft','2026-11-16 14:15:00');`);
  if (seed) db.exec(seed);
  if (fixed) db.exec('CREATE TABLE seen_events (id TEXT PRIMARY KEY); CREATE INDEX idx_invoices_customer ON invoices (customer_id);');
  const sessions = new Map([['asha-session-token', 1], ['ben-session-token', 2], ['admin-session-token', 3]]);
  const hits = new Map();
  const tooMany = (who) => { const t = Date.now(), list = (hits.get(who) || []).filter((x) => t - x < 60_000); list.push(t); hits.set(who, list); return list.length > 10; };

  return createServer(async (req, res) => {
    const reply = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    try {
      const url = new URL(req.url, 'http://x');
      let raw = ''; for await (const c of req) raw += c;
      const user = sessions.get(/session=([\w-]+)/.exec(req.headers.cookie || '')?.[1]);
      const private_ = { 'cache-control': 'private, no-store' };

      if (url.pathname === '/') return reply(200, '<!doctype html><title>Tiny Invoice</title><h1>Tiny Invoice</h1><script src="/app.js"></script>');
      if (url.pathname === '/app.js') return reply(200, fixed ? 'console.log("Tiny Invoice")' : 'const AI_KEY = "sk-practice-not-a-real-key-000000"; console.log("Tiny Invoice")', { 'content-type': 'text/javascript' });

      if (url.pathname === '/api/me') {
        if (!user) return reply(401, { error: 'Please log in' });
        const c = db.prepare('SELECT id,email,name,plan,credits FROM customers WHERE id=?').get(user);
        return reply(200, fixed ? c : { ...c, checked_at: Date.now() }, private_);
      }
      let m;
      if ((m = /^\/api\/invoices\/(\w+)$/.exec(url.pathname))) {
        if (fixed && !user) return reply(401, { error: 'Please log in' });
        if (req.method === 'PATCH') {
          if (!user) return reply(401, { error: 'Please log in' });
          const { status } = JSON.parse(raw);
          const done = fixed ? db.prepare('UPDATE invoices SET status=? WHERE id=? AND customer_id=?').run(status, m[1], user) : db.prepare('UPDATE invoices SET status=? WHERE id=?').run(status, m[1]);
          return done.changes ? reply(200, { saved: true }) : reply(404, { error: 'Invoice not found' });
        }
        const row = fixed ? db.prepare('SELECT * FROM invoices WHERE id=? AND customer_id=?').get(m[1], user)
          : db.prepare('SELECT i.*, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(m[1]);
        return row ? reply(200, row, fixed ? private_ : { 'cache-control': 'public, max-age=600' }) : reply(404, { error: 'Invoice not found' });
      }
      if (url.pathname === '/api/invoices') {
        if (!user) return reply(401, { error: 'Please log in' });
        if (fixed) return reply(200, db.prepare('SELECT * FROM invoices WHERE customer_id=? ORDER BY id LIMIT 50').all(user), private_);
        return reply(200, db.prepare('SELECT * FROM invoices').all().filter((i) => i.customer_id === user));
      }
      if (url.pathname === '/api/clients') {  // the list an owner sees; the broken version loads everything, one query per customer
        if (!user) return reply(401, { error: 'Please log in' });
        if (fixed) return reply(200, db.prepare('SELECT c.name, count(i.id) AS invoices FROM (SELECT * FROM customers ORDER BY id LIMIT 50) c LEFT JOIN invoices i ON i.customer_id=c.id GROUP BY c.id').all());
        return reply(200, db.prepare('SELECT id,name FROM customers').all().map((c) => ({ name: c.name, invoices: db.prepare('SELECT count(*) AS n FROM invoices WHERE customer_id=?').get(c.id).n })));
      }
      if (url.pathname === '/api/admin/customers') {
        if (!user) return reply(401, { error: 'Please log in' });
        if (fixed && user !== 3) return reply(403, { error: 'Admins only' });
        return reply(200, db.prepare('SELECT id,email,name FROM customers LIMIT 50').all(), private_);
      }
      if (url.pathname === '/api/summary' && req.method === 'POST') {
        if (fixed && !user) return reply(401, { error: 'Please log in' });
        if (fixed && tooMany(user)) return reply(429, { error: 'Too many requests. Try again in a minute.' }, { 'retry-after': '60' });
        const { text } = JSON.parse(raw);
        if (fixed && String(text).length > 5000) return reply(413, { error: 'Please use at most 5,000 characters.' });
        return reply(200, { summary: `Fake AI summary of ${String(text).length} characters.` });
      }
      if (url.pathname === '/webhooks/stripe' && req.method === 'POST') {
        const header = String(req.headers['stripe-signature'] || '');
        if (fixed) {
          const t = /t=(\d+)/.exec(header)?.[1], v1 = /v1=([0-9a-f]{64})/.exec(header)?.[1];
          const want = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
          if (!t || !v1 || Math.abs(Date.now() / 1000 - t) > 300 || !timingSafeEqual(Buffer.from(want), Buffer.from(v1))) return reply(400, { error: 'Bad signature' });
          let event; try { event = JSON.parse(raw); } catch { return reply(400, { error: 'Bad message' }); }
          const o = event.data.object;
          if (event.type === 'checkout.session.completed' && o.payment_status === 'paid' && db.prepare('INSERT OR IGNORE INTO seen_events (id) VALUES (?)').run(event.id).changes) {
            db.prepare("UPDATE customers SET credits=credits+100, plan='pro' WHERE id=?").run(Number(o.client_reference_id));
          }
          return reply(200, { received: true });
        }
        if (!header) return reply(400, { error: 'No signature' });   // looks like a check, but never checks the value
        const event = JSON.parse(raw);
        if (event.type === 'checkout.session.completed') db.prepare("UPDATE customers SET credits=credits+100, plan='pro' WHERE id=?").run(Number(event.data.object.client_reference_id));
        return reply(200, { received: true });
      }
      return reply(404, { error: 'Not found' });
    } catch (e) { return reply(500, fixed ? { error: 'Something went wrong' } : { error: e.message, stack: e.stack }); }
  });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop())) {
  const fixed = process.argv.includes('--fixed');
  const seedAt = process.argv.indexOf('--seed');
  makeApp({ fixed, seed: seedAt > 0 ? readFileSync(process.argv[seedAt + 1], 'utf8') : '' }).listen(4310, '127.0.0.1', () => console.log(`Tiny Invoice ${fixed ? '(fixed)' : '(with mistakes)'}: http://localhost:4310`));
}
