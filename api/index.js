const { neon } = require('@neondatabase/serverless');
const env = process.env;
const dbKey = ['DATABASE_URL', 'POSTGRES_URL'].find(k => env[k]) ||
  Object.keys(env).find(k => /DATABASE_URL$/.test(k) && env[k]) || Object.keys(env).find(k => /POSTGRES_URL$/.test(k) && env[k]);
const dbUrl = dbKey && env[dbKey];
const sql = dbUrl ? neon(dbUrl) : null;
const q = (t, p = []) => {
  if (!sql) throw new Error('No database connected: add Neon under Storage, then redeploy');
  return sql.query(t, p);
};
const ADMIN_USER = process.env.ADMIN_USER || 'admin', ADMIN_PASS = process.env.ADMIN_PASSWORD || 'changeme';

let ready;
async function init() {
  await q(`CREATE TABLE IF NOT EXISTS prizes(id SERIAL PRIMARY KEY, name TEXT NOT NULL, color TEXT DEFAULT '#e63946',
    weight DOUBLE PRECISION DEFAULT 1, stock INTEGER, active BOOLEAN DEFAULT TRUE)`);
  await q(`CREATE TABLE IF NOT EXISTS spins(id SERIAL PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL,
    prize_id INTEGER, prize TEXT, ip TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await q('ALTER TABLE prizes ADD COLUMN IF NOT EXISTS image TEXT');
  await q('CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT)');
  if (!(await q('SELECT COUNT(*)::int c FROM prizes'))[0].c) {
    for (const p of [['Gift Voucher','#e63946',5,10],['Free Mouse','#f4a261',3,5],['10% Discount','#2a9d8f',20,null],
      ['Better luck next time','#6c757d',40,null],['Headset','#457b9d',1,2],['5% Discount','#8e44ad',30,null]])
      await q('INSERT INTO prizes(name,color,weight,stock) VALUES($1,$2,$3,$4)', p);
  }
}
const getSet = async (k, d) => (await q('SELECT v FROM settings WHERE k=$1', [k]))[0]?.v ?? d;
const setSet = (k, v) => q('INSERT INTO settings(k,v) VALUES($1,$2) ON CONFLICT(k) DO UPDATE SET v=EXCLUDED.v', [k, String(v)]);
const normPhone = raw => {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('94') && d.length === 11) d = '0' + d.slice(2);
  if (d.length === 9) d = '0' + d;
  return d.length >= 9 && d.length <= 15 ? d : null;
};
const authed = req => {
  if (!process.env.ADMIN_PASSWORD) return true;   // no password set = admin panel is open to anyone with the link
  const [u, ...p] = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString().split(':');
  return u === ADMIN_USER && p.join(':') === ADMIN_PASS;
};
const imgVal = v => (typeof v === 'string' && v.length < 400000 && /^(data:image\/|https:\/\/)/.test(v) ? v : null);
const stockVal = v => (v === '' || v == null ? null : +v);

module.exports = async (req, res) => {
  const json = (code, obj) => res.status(code).json(obj);
  try {
    const u = new URL(req.url, 'http://x'), r = u.searchParams.get('r');
    const p = (r ? '/api' + r : u.pathname).replace(/\/$/, ''), m = req.method, b = req.body || {};
    if (p === '/api/health') {   // open this in a browser to see what is wrong
      const out = { apiRunning: true, databaseVariableFound: dbKey || false, adminPasswordSet: !!env.ADMIN_PASSWORD };
      try { ready = ready || init().catch(e => { ready = null; throw e; }); await ready;
        out.databaseConnected = true; out.prizesInDatabase = (await q('SELECT COUNT(*)::int c FROM prizes'))[0].c; }
      catch (e) { out.databaseConnected = false; out.error = String(e.message).slice(0, 200); }
      return json(200, out);
    }
    ready = ready || init().catch(e => { ready = null; throw e; });
    await ready;

    if (p.startsWith('/api/admin') && !authed(req)) {
      return res.status(401).send('Login required');
    }
    if (p === '/api/config') return json(200, { title: await getSet('title', 'Spin & Win'), open: (await getSet('open', '1')) === '1',
      prizes: await q('SELECT id,name,color,image FROM prizes WHERE active ORDER BY id') });

    if (p === '/api/spin' && m === 'POST') {
      if ((await getSet('open', '1')) !== '1') return json(403, { error: 'The campaign is closed.' });
      const name = String(b.name || '').trim().slice(0, 80), phone = normPhone(b.phone);
      if (name.length < 2) return json(400, { error: 'Please enter your name.' });
      if (!phone) return json(400, { error: 'Please enter a valid phone number.' });
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0];
      // The UNIQUE phone column is the one-spin-per-person lock.
      const ins = await q('INSERT INTO spins(name,phone,ip) VALUES($1,$2,$3) ON CONFLICT(phone) DO NOTHING RETURNING id', [name, phone, ip]);
      if (!ins.length) return json(409, { error: 'This phone number has already spun.' });
      for (let t = 0; t < 5; t++) {
        const pool = await q('SELECT id,name,weight FROM prizes WHERE active AND weight>0 AND (stock IS NULL OR stock>0)');
        if (!pool.length) break;
        let r = Math.random() * pool.reduce((s, x) => s + x.weight, 0), win = pool[pool.length - 1];
        for (const x of pool) { if ((r -= x.weight) < 0) { win = x; break; } }
        const ok = await q('UPDATE prizes SET stock=CASE WHEN stock IS NULL THEN NULL ELSE stock-1 END WHERE id=$1 AND (stock IS NULL OR stock>0) RETURNING id', [win.id]);
        if (ok.length) {
          await q('UPDATE spins SET prize_id=$1, prize=$2 WHERE id=$3', [win.id, win.name, ins[0].id]);
          return json(200, { prizeId: win.id, prize: win.name });
        }
      }
      await q('DELETE FROM spins WHERE id=$1', [ins[0].id]);
      return json(503, { error: 'No prizes available right now.' });
    }

    if (p === '/api/admin/data') return json(200, {
      prizes: await q('SELECT * FROM prizes ORDER BY id'), spins: await q('SELECT * FROM spins ORDER BY id DESC'),
      settings: { title: await getSet('title', 'Spin & Win'), open: (await getSet('open', '1')) === '1' } });
    if (p === '/api/admin/settings' && m === 'POST') {
      if (b.title !== undefined) await setSet('title', String(b.title).slice(0, 80));
      if (b.open !== undefined) await setSet('open', b.open ? 1 : 0);
      return json(200, { ok: 1 });
    }
    if (p === '/api/admin/prizes' && m === 'POST') {
      if (!b.name) return json(400, { error: 'Name required' });
      await q('INSERT INTO prizes(name,color,weight,stock,active,image) VALUES($1,$2,$3,$4,$5,$6)',
        [String(b.name).slice(0, 60), b.color || '#e63946', +b.weight || 0, stockVal(b.stock), b.active !== false, imgVal(b.image)]);
      return json(200, { ok: 1 });
    }
    let mm = p.match(/^\/api\/admin\/prizes\/(\d+)$/);
    if (mm && m === 'PUT') {
      await q('UPDATE prizes SET name=$1,color=$2,weight=$3,stock=$4,active=$5,image=$6 WHERE id=$7',
        [String(b.name).slice(0, 60), b.color, +b.weight || 0, stockVal(b.stock), !!b.active, imgVal(b.image), +mm[1]]);
      return json(200, { ok: 1 });
    }
    if (mm && m === 'DELETE') { await q('DELETE FROM prizes WHERE id=$1', [+mm[1]]); return json(200, { ok: 1 }); }
    mm = p.match(/^\/api\/admin\/spins\/(\d+)$/);
    if (mm && m === 'DELETE') { await q('DELETE FROM spins WHERE id=$1', [+mm[1]]); return json(200, { ok: 1 }); }
    if (p === '/api/admin/spins.csv') {
      const c = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = await q('SELECT * FROM spins ORDER BY id');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename=spins.csv');
      return res.status(200).send('Name,Phone,Prize,Time\n' + rows.map(r => [r.name, r.phone, r.prize, r.created_at].map(c).join(',')).join('\n'));
    }
    return json(404, { error: 'Not found' });
  } catch (e) { console.error(e); return json(500, { error: 'Server error', detail: (authed(req) && /admin/.test(req.url)) || /^No database/.test(e.message) ? String(e.message).slice(0, 300) : undefined }); }
};
