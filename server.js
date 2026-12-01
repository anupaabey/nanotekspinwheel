// Spin Wheel server — zero dependencies. Requires Node 22.5+ (built-in SQLite).
const http = require('http'), fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'changeme';
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'spin.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS prizes(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT DEFAULT '#e63946',
  weight REAL DEFAULT 1, stock INTEGER, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS spins(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  prize_id INTEGER, prize TEXT, ip TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);`);
if (!db.prepare('SELECT COUNT(*) c FROM prizes').get().c) {
  const ins = db.prepare('INSERT INTO prizes(name,color,weight,stock) VALUES(?,?,?,?)');
  [['Gift Voucher','#e63946',5,10],['Free Mouse','#f4a261',3,5],['10% Discount','#2a9d8f',20,null],
   ['Better luck next time','#6c757d',40,null],['Headset','#457b9d',1,2],['5% Discount','#8e44ad',30,null]]
   .forEach(p => ins.run(...p));
}
const getSet = (k, d) => db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v ?? d;
const setSet = (k, v) => db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));

const send = (res, code, obj, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
  res.end(type === 'application/json' ? JSON.stringify(obj) : obj);
};
const readBody = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e5) req.destroy(); });
  req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
const authed = req => {
  const h = req.headers.authorization || '';
  const [u, ...p] = Buffer.from(h.replace(/^Basic /, ''), 'base64').toString().split(':');
  return u === ADMIN_USER && p.join(':') === ADMIN_PASS;
};
const normPhone = raw => {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('94') && d.length === 11) d = '0' + d.slice(2);   // +94 77 123 4567 -> 0771234567
  if (d.length === 9) d = '0' + d;
  return d.length >= 9 && d.length <= 15 ? d : null;
};
function spin(name, phone, ip) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM spins WHERE phone=?').get(phone)) { db.exec('ROLLBACK'); return { code: 409, error: 'This phone number has already spun.' }; }
    const pool = db.prepare('SELECT * FROM prizes WHERE active=1 AND weight>0 AND (stock IS NULL OR stock>0)').all();
    if (!pool.length) { db.exec('ROLLBACK'); return { code: 503, error: 'No prizes available right now.' }; }
    let r = Math.random() * pool.reduce((s, p) => s + p.weight, 0), win = pool[pool.length - 1];
    for (const p of pool) { if ((r -= p.weight) < 0) { win = p; break; } }
    if (win.stock !== null) db.prepare('UPDATE prizes SET stock=stock-1 WHERE id=?').run(win.id);
    db.prepare('INSERT INTO spins(name,phone,prize_id,prize,ip) VALUES(?,?,?,?,?)').run(name, phone, win.id, win.name, ip);
    db.exec('COMMIT');
    return { code: 200, prizeId: win.id, prize: win.name };
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} return { code: e.message.includes('UNIQUE') ? 409 : 500, error: e.message.includes('UNIQUE') ? 'This phone number has already spun.' : 'Server error' }; }
}
const pub = path.join(__dirname, 'public');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
  try {
    if (p.startsWith('/api/admin') || p === '/admin') {
      if (!authed(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Spin Admin"' }); return res.end('Login required'); }
    }
    if (p === '/api/config' && m === 'GET') return send(res, 200, {
      title: getSet('title', 'Spin & Win'), open: getSet('open', '1') === '1',
      prizes: db.prepare('SELECT id,name,color FROM prizes WHERE active=1 ORDER BY id').all() });
    if (p === '/api/spin' && m === 'POST') {
      if (getSet('open', '1') !== '1') return send(res, 403, { error: 'The campaign is closed.' });
      const b = await readBody(req), name = String(b.name || '').trim().slice(0, 80), phone = normPhone(b.phone);
      if (name.length < 2) return send(res, 400, { error: 'Please enter your name.' });
      if (!phone) return send(res, 400, { error: 'Please enter a valid phone number.' });
      const out = spin(name, phone, req.headers['x-forwarded-for'] || req.socket.remoteAddress);
      return send(res, out.code, out);
    }
    if (p === '/api/admin/data' && m === 'GET') return send(res, 200, {
      prizes: db.prepare('SELECT * FROM prizes ORDER BY id').all(),
      spins: db.prepare('SELECT * FROM spins ORDER BY id DESC').all(),
      settings: { title: getSet('title', 'Spin & Win'), open: getSet('open', '1') === '1' } });
    if (p === '/api/admin/settings' && m === 'POST') { const b = await readBody(req);
      if (b.title !== undefined) setSet('title', String(b.title).slice(0, 80));
      if (b.open !== undefined) setSet('open', b.open ? 1 : 0); return send(res, 200, { ok: 1 }); }
    if (p === '/api/admin/prizes' && m === 'POST') { const b = await readBody(req);
      if (!b.name) return send(res, 400, { error: 'Name required' });
      db.prepare('INSERT INTO prizes(name,color,weight,stock,active) VALUES(?,?,?,?,?)')
        .run(String(b.name).slice(0, 60), b.color || '#e63946', +b.weight || 0, b.stock === '' || b.stock == null ? null : +b.stock, b.active === false ? 0 : 1);
      return send(res, 200, { ok: 1 }); }
    let mm = p.match(/^\/api\/admin\/prizes\/(\d+)$/);
    if (mm && m === 'PUT') { const b = await readBody(req);
      db.prepare('UPDATE prizes SET name=?,color=?,weight=?,stock=?,active=? WHERE id=?')
        .run(String(b.name).slice(0, 60), b.color, +b.weight || 0, b.stock === '' || b.stock == null ? null : +b.stock, b.active ? 1 : 0, +mm[1]);
      return send(res, 200, { ok: 1 }); }
    if (mm && m === 'DELETE') { db.prepare('DELETE FROM prizes WHERE id=?').run(+mm[1]); return send(res, 200, { ok: 1 }); }
    mm = p.match(/^\/api\/admin\/spins\/(\d+)$/);   // delete = let that person spin again
    if (mm && m === 'DELETE') { db.prepare('DELETE FROM spins WHERE id=?').run(+mm[1]); return send(res, 200, { ok: 1 }); }
    if (p === '/api/admin/spins.csv') {
      const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = db.prepare('SELECT * FROM spins ORDER BY id').all();
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename=spins.csv' });
      return res.end('Name,Phone,Prize,Time\n' + rows.map(r => [r.name, r.phone, r.prize, r.created_at].map(q).join(',')).join('\n'));
    }
    // static
    const file = p === '/' ? 'index.html' : p === '/admin' ? 'admin.html' : p.slice(1);
    const fp = path.join(pub, path.normalize(file));
    if (!fp.startsWith(pub) || file === 'admin.html' && p !== '/admin' || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': (mime[path.extname(fp)] || 'application/octet-stream') + '; charset=utf-8' });
    fs.createReadStream(fp).pipe(res);
  } catch (e) { console.error(e); send(res, 500, { error: 'Server error' }); }
}).listen(PORT, () => console.log(`Wheel: http://localhost:${PORT}   Admin: http://localhost:${PORT}/admin`));
