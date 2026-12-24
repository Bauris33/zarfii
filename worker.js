/**
 * ظرف — خادم الدعوات ولوحات التحكم (Cloudflare Worker + D1)
 *
 * الإعدادات المطلوبة في لوحة Cloudflare:
 *   - ربط قاعدة D1 باسم المتغير: DB
 *   - متغير سري (Secret) باسم: MASTER_KEY  ← مفتاح الاستوديو، لك وحدك
 * الجداول تُنشأ تلقائياً عند أول طلب.
 */

const EDITABLE = ['type', 'title', 'family_line', 'names', 'date_text', 'venue', 'map_url', 'audio_url', 'audio_label', 'message', 'shop', 'offer', 'ends_at', 'wa_number', 'event_day', 'expires_at', 'plan', 'seal', 'theme', 'event_time', 'tickets', 'hall_template', 'hall_audio_url'];
const PUBLIC = ['id', ...EDITABLE];
const THEMES = ['rose', 'white', 'emerald']; // '' = الكلاسيكي الذهبي

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, admin_key TEXT NOT NULL, type TEXT DEFAULT 'occasion',
    title TEXT DEFAULT '', family_line TEXT DEFAULT '', names TEXT DEFAULT '', date_text TEXT DEFAULT '',
    venue TEXT DEFAULT '', map_url TEXT DEFAULT '', audio_url TEXT DEFAULT '', audio_label TEXT DEFAULT '',
    message TEXT DEFAULT '', shop TEXT DEFAULT '', offer TEXT DEFAULT '', ends_at TEXT DEFAULT '', wa_number TEXT DEFAULT '',
    opens INTEGER DEFAULT 0, map_clicks INTEGER DEFAULT 0, wa_clicks INTEGER DEFAULT 0, created_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS guests (
    event_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, allowed INTEGER DEFAULT 1,
    status TEXT DEFAULT '', attending INTEGER DEFAULT 0, opened_at TEXT, responded_at TEXT, created_at TEXT,
    PRIMARY KEY (event_id, id))`,
  `CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, created_at TEXT, page TEXT DEFAULT '', pkg TEXT DEFAULT '', phone TEXT DEFAULT '',
    occasion TEXT DEFAULT '', event_date TEXT DEFAULT '', name TEXT DEFAULT '', status TEXT DEFAULT 'new')`,
  `CREATE TABLE IF NOT EXISTS wishes (
    event_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT DEFAULT '', text TEXT DEFAULT '',
    status TEXT DEFAULT 'pending', created_at TEXT, PRIMARY KEY (event_id, id))`,
];

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  for (const s of SCHEMA) await db.prepare(s).run();
  // أعمدة أُضيفت لاحقاً: تُضاف إن لم تكن موجودة
  for (const col of ['event_day', 'expires_at', 'plan', 'seal', 'theme', 'event_time', 'tickets', 'gate_key', 'hall_template', 'hall_audio_url']) {
    try { await db.prepare(`ALTER TABLE events ADD COLUMN ${col} TEXT DEFAULT ''`).run(); } catch { /* موجود */ }
  }
  try { await db.prepare("ALTER TABLE guests ADD COLUMN source TEXT DEFAULT ''").run(); } catch { /* موجود */ }
  try { await db.prepare('ALTER TABLE guests ADD COLUMN checked_in_at TEXT').run(); } catch { /* موجود */ }
  try { await db.prepare('ALTER TABLE guests ADD COLUMN checked_count INTEGER DEFAULT 0').run(); } catch { /* موجود */ }
  try { await db.prepare("ALTER TABLE leads ADD COLUMN theme TEXT DEFAULT ''").run(); } catch { /* موجود */ }
  schemaReady = true;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
}

class Fail extends Error {}

function rand(n) {
  const c = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of b) s += c[x % c.length];
  return s;
}

function same(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const clip = (v, n = 600) => String(v ?? '').trim().slice(0, n);
const now = () => new Date().toISOString();
const pub = (e) => Object.fromEntries(PUBLIC.map((k) => [k, e[k] ?? '']));
const expired = (e) => { const t = Date.parse(e && e.expires_at || ''); return !!t && Date.now() > t; };
const expiredView = (e) => ({ ok: true, expired: true, event: { id: e.id, type: e.type || 'occasion', title: e.title || '', names: e.names || '', shop: e.shop || '', theme: e.theme || '' } });

async function getEvent(db, id) {
  if (!id) return null;
  return db.prepare('SELECT * FROM events WHERE id = ?').bind(String(id)).first();
}

async function eventWithKey(db, id, key) {
  const ev = await getEvent(db, id);
  if (!ev || !same(ev.admin_key, key)) throw new Fail('forbidden');
  return ev;
}

async function liveEventWithKey(db, id, key) {
  const ev = await eventWithKey(db, id, key);
  if (expired(ev)) throw new Fail('expired');
  return ev;
}

function master(env, m) {
  if (!env.MASTER_KEY || !same(env.MASTER_KEY, m)) throw new Fail('forbidden');
}

function cleanFields(f) {
  const o = {};
  for (const k of EDITABLE) if (k in (f || {})) o[k] = clip(f[k]);
  if ('type' in o) o.type = o.type === 'business' ? 'business' : 'occasion';
  if ('wa_number' in o) o.wa_number = o.wa_number.replace(/\D/g, '').slice(0, 20);
  if ('plan' in o) o.plan = ['basic', 'featured', 'vip'].includes(o.plan) ? o.plan : '';
  if ('seal' in o) o.seal = o.seal === 'rings' ? 'rings' : '';
  if ('theme' in o) o.theme = THEMES.includes(o.theme) ? o.theme : '';
  if ('event_time' in o) o.event_time = /^\d{2}:\d{2}$/.test(o.event_time) ? o.event_time : '';
  if ('hall_template' in o) o.hall_template = ['classic_wedding', 'none'].includes(o.hall_template) ? o.hall_template : '';
  if ('tickets' in o) o.tickets = o.tickets === '1' ? '1' : '';
  if ('event_day' in o) o.event_day = /^\d{4}-\d{2}-\d{2}$/.test(o.event_day) ? o.event_day : '';
  if (o.map_url && !/^https:\/\//.test(o.map_url)) o.map_url = '';
  return o;
}

/* ---------- القراءة ---------- */

async function invite(db, p) {
  const ev = await getEvent(db, p.e);
  if (!ev) return { ok: false, error: 'no_event' };
  if (expired(ev)) return expiredView(ev);
  const out = { ok: true, event: pub(ev) };
  if (ev.type !== 'business') {
    const { results } = await db.prepare("SELECT name, text FROM wishes WHERE event_id = ? AND status = 'shown' ORDER BY created_at DESC LIMIT 100").bind(ev.id).all();
    out.wishes = results;
  }
  if (p.g) {
    const g = await db.prepare('SELECT * FROM guests WHERE event_id = ? AND id = ?').bind(ev.id, String(p.g)).first();
    if (!g) return { ok: false, error: 'no_guest', event: out.event };
    if (!g.opened_at && !p.preview) await db.prepare('UPDATE guests SET opened_at = ? WHERE event_id = ? AND id = ?').bind(now(), ev.id, g.id).run();
    out.guest = { id: g.id, name: g.name, allowed: g.allowed || 1, status: g.status || '', attending: g.attending || 0 };
  }
  return out;
}

async function panel(db, p) {
  const ev = await eventWithKey(db, p.e, p.k);
  if (expired(ev)) return { ok: false, error: 'expired', event: expiredView(ev).event };
  const { results } = await db.prepare('SELECT * FROM guests WHERE event_id = ? ORDER BY created_at, rowid').bind(ev.id).all();
  let gate = ev.gate_key || '';
  if (ev.tickets === '1' && !gate) { gate = rand(24); await db.prepare('UPDATE events SET gate_key = ? WHERE id = ?').bind(gate, ev.id).run(); }
  return {
    ok: true,
    event: pub(ev),
    gate: ev.tickets === '1' ? gate : '',
    stats: { opens: ev.opens || 0, map_clicks: ev.map_clicks || 0, wa_clicks: ev.wa_clicks || 0 },
    guests: results.map((g) => ({ id: g.id, name: g.name, allowed: g.allowed || 1, status: g.status || '', attending: g.attending || 0, opened: !!g.opened_at, source: g.source || '', responded_at: g.responded_at || '', checked_in_at: g.checked_in_at || '', checked_count: g.checked_count || 0 })),
    wishes: (await db.prepare('SELECT id, name, text, status, created_at FROM wishes WHERE event_id = ? ORDER BY created_at DESC LIMIT 500').bind(ev.id).all()).results,
  };
}

async function events(db, env, p) {
  master(env, p.m);
  const { results } = await db.prepare(
    `SELECT e.*, (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id) AS guest_count
     FROM events e ORDER BY e.created_at DESC`).all();
  return { ok: true, events: results.map((e) => ({ ...pub(e), key: e.admin_key, created_at: e.created_at, guests: e.guest_count || 0, opens: e.opens || 0, expired: expired(e) })) };
}

/* ---------- الكتابة ---------- */

async function rsvp(db, b) {
  const g = await db.prepare('SELECT * FROM guests WHERE event_id = ? AND id = ?').bind(String(b.e || ''), String(b.g || '')).first();
  if (!g) return { ok: false, error: 'no_guest' };
  if (expired(await getEvent(db, g.event_id))) return { ok: false, error: 'expired' };
  const status = b.status === 'yes' ? 'yes' : 'no';
  const allowed = g.allowed || 1;
  const count = status === 'yes' ? Math.max(1, Math.min(allowed, Number(b.count) || 1)) : 0;
  await db.prepare('UPDATE guests SET status = ?, attending = ?, responded_at = ? WHERE event_id = ? AND id = ?').bind(status, count, now(), g.event_id, g.id).run();
  return { ok: true, status, attending: count };
}

const isVip = (ev) => !ev.plan || ev.plan === 'vip';

async function openRsvp(db, b) {
  const ev = await getEvent(db, b.e);
  if (!ev) return { ok: false, error: 'no_event' };
  if (expired(ev)) return { ok: false, error: 'expired' };
  if (ev.type === 'business' || ev.plan !== 'featured') return { ok: false, error: 'not_allowed' };
  const token = String(b.t || '');
  if (!/^[A-Za-z0-9]{8,32}$/.test(token)) return { ok: false, error: 'bad_token' };
  const name = clip(b.name, 80);
  if (!name) return { ok: false, error: 'no_name' };
  const status = b.status === 'yes' ? 'yes' : 'no';
  const count = status === 'yes' ? Math.max(1, Math.min(20, Number(b.count) || 1)) : 0;
  const t = now();
  await db.prepare(
    `INSERT INTO guests (event_id, id, name, allowed, status, attending, responded_at, created_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')
     ON CONFLICT(event_id, id) DO UPDATE SET name = excluded.name, allowed = excluded.allowed, status = excluded.status, attending = excluded.attending, responded_at = excluded.responded_at`
  ).bind(ev.id, 'o' + token, name, Math.max(1, count), status, count, t, t).run();
  return { ok: true, status, attending: count };
}

async function wish(db, b) {
  const ev = await getEvent(db, b.e);
  if (!ev) return { ok: false, error: 'no_event' };
  if (expired(ev)) return { ok: false, error: 'expired' };
  if (ev.type === 'business') return { ok: false, error: 'not_allowed' };
  const text = clip(b.text, 300);
  if (!text) return { ok: false, error: 'no_text' };
  let id, name;
  if (b.g) {
    const g = await db.prepare('SELECT * FROM guests WHERE event_id = ? AND id = ?').bind(ev.id, String(b.g)).first();
    if (!g) return { ok: false, error: 'no_guest' };
    id = 'g' + g.id; name = g.name;
  } else {
    const token = String(b.t || '');
    if (!/^[A-Za-z0-9]{8,32}$/.test(token)) return { ok: false, error: 'bad_token' };
    id = 'o' + token; name = clip(b.name, 80);
  }
  if (!name) return { ok: false, error: 'no_name' };
  const n = await db.prepare('SELECT COUNT(*) AS n FROM wishes WHERE event_id = ?').bind(ev.id).first();
  const exists = await db.prepare('SELECT 1 FROM wishes WHERE event_id = ? AND id = ?').bind(ev.id, id).first();
  if (!exists && (n && n.n) >= 1000) return { ok: false, error: 'full' };
  await db.prepare(
    `INSERT INTO wishes (event_id, id, name, text, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)
     ON CONFLICT(event_id, id) DO UPDATE SET name = excluded.name, text = excluded.text, status = 'pending', created_at = excluded.created_at`
  ).bind(ev.id, id, name, text, now()).run();
  return { ok: true };
}

async function wishStatus(db, b) {
  const ev = await liveEventWithKey(db, b.e, b.k);
  const id = String(b.id || '');
  if (b.status === 'delete') {
    await db.prepare('DELETE FROM wishes WHERE event_id = ? AND id = ?').bind(ev.id, id).run();
    return { ok: true };
  }
  const st = b.status === 'shown' ? 'shown' : 'hidden';
  await db.prepare('UPDATE wishes SET status = ? WHERE event_id = ? AND id = ?').bind(st, ev.id, id).run();
  return { ok: true };
}

async function addGuests(db, b) {
  const ev = await liveEventWithKey(db, b.e, b.k);
  if (!isVip(ev)) return { ok: false, error: 'not_allowed' };
  const list = (Array.isArray(b.guests) ? b.guests : []).map((x) => ({ name: clip(x && x.name, 80), allowed: Math.max(1, Math.min(50, Number(x && x.allowed) || 1)) })).filter((x) => x.name).slice(0, 500);
  if (!list.length) return { ok: false, error: 'empty' };
  const t = now();
  const stmt = db.prepare('INSERT INTO guests (event_id, id, name, allowed, created_at) VALUES (?, ?, ?, ?, ?)');
  await db.batch(list.map((x) => stmt.bind(ev.id, rand(8), x.name, x.allowed, t)));
  return { ok: true, added: list.length };
}

async function deleteGuest(db, b) {
  const ev = await liveEventWithKey(db, b.e, b.k);
  await db.prepare('DELETE FROM guests WHERE event_id = ? AND id = ?').bind(ev.id, String(b.g || '')).run();
  return { ok: true };
}

async function setStatus(db, b) {
  const ev = await liveEventWithKey(db, b.e, b.k);
  const g = await db.prepare('SELECT * FROM guests WHERE event_id = ? AND id = ?').bind(ev.id, String(b.g || '')).first();
  if (!g) return { ok: false, error: 'no_guest' };
  if (b.status === '') {
    await db.prepare("UPDATE guests SET status = '', attending = 0, responded_at = NULL WHERE event_id = ? AND id = ?").bind(ev.id, g.id).run();
    return { ok: true };
  }
  const status = b.status === 'yes' ? 'yes' : 'no';
  const count = status === 'yes' ? Math.max(1, Math.min(g.allowed || 1, Number(b.count) || g.allowed || 1)) : 0;
  await db.prepare('UPDATE guests SET status = ?, attending = ?, responded_at = ? WHERE event_id = ? AND id = ?').bind(status, count, now(), ev.id, g.id).run();
  return { ok: true };
}

async function hit(db, b) {
  const col = { open: 'opens', map: 'map_clicks', wa: 'wa_clicks' }[b.t];
  if (!col) return { ok: false };
  const ev = await getEvent(db, b.e);
  if (!ev || expired(ev)) return { ok: false };
  await db.prepare(`UPDATE events SET ${col} = ${col} + 1 WHERE id = ?`).bind(ev.id).run();
  return { ok: true };
}

async function createEvent(db, env, b) {
  master(env, b.m);
  const f = cleanFields(b.fields);
  const id = rand(8), key = rand(40);
  const cols = ['id', 'admin_key', 'created_at', ...Object.keys(f)];
  const vals = [id, key, now(), ...Object.values(f)];
  await db.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals).run();
  return { ok: true, id, key };
}

async function updateEvent(db, env, b) {
  master(env, b.m);
  const ev = await getEvent(db, b.e);
  if (!ev) return { ok: false, error: 'no_event' };
  const f = cleanFields(b.fields);
  const keys = Object.keys(f);
  if (!keys.length) return { ok: true };
  await db.prepare(`UPDATE events SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...Object.values(f), ev.id).run();
  return { ok: true };
}

/* ---------- طلبات الموقع ---------- */

async function lead(db, b) {
  const phone = String(b.phone || '').replace(/\D/g, '');
  if (phone.length < 8 || phone.length > 15) return { ok: false, error: 'bad_phone' };
  const id = rand(10);
  await db.prepare('INSERT INTO leads (id, created_at, page, pkg, phone, occasion, event_date, name, theme) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, now(), clip(b.page, 20), clip(b.pkg, 40), phone, clip(b.occasion, 80), clip(b.event_date, 20), clip(b.name, 80), THEMES.includes(b.theme) || b.theme === 'classic' ? b.theme : '').run();
  return { ok: true, id };
}

async function leads(db, env, p) {
  master(env, p.m);
  const { results } = await db.prepare('SELECT * FROM leads ORDER BY created_at DESC LIMIT 300').all();
  return { ok: true, leads: results };
}

async function leadStatus(db, env, b) {
  master(env, b.m);
  const st = ['new', 'contacted', 'paid', 'lost'].includes(b.status) ? b.status : 'new';
  await db.prepare('UPDATE leads SET status = ? WHERE id = ?').bind(st, String(b.id || '')).run();
  return { ok: true };
}

/* ---------- بوابة الدخول (الباركود) ---------- */

async function eventWithGate(db, id, k) {
  const ev = await getEvent(db, id);
  if (!ev || ev.tickets !== '1' || !ev.gate_key || !same(ev.gate_key, k)) throw new Fail('forbidden');
  return ev;
}

const gateGuest = (g) => ({ id: g.id, name: g.name, allowed: g.allowed || 1, status: g.status || '', attending: g.attending || 0, checked_in_at: g.checked_in_at || '', checked_count: g.checked_count || 0 });

async function gate(db, p) {
  const ev = await eventWithGate(db, p.e, p.k);
  const { results } = await db.prepare("SELECT * FROM guests WHERE event_id = ? AND source != 'open' ORDER BY name").bind(ev.id).all();
  return { ok: true, event: { names: ev.names || '', title: ev.title || '', date_text: ev.date_text || '' }, guests: results.map(gateGuest) };
}

async function checkin(db, b) {
  const ev = await eventWithGate(db, b.e, b.k);
  const g = await db.prepare('SELECT * FROM guests WHERE event_id = ? AND id = ?').bind(ev.id, String(b.g || '')).first();
  if (!g) return { ok: false, error: 'no_guest' };
  if (b.undo) {
    await db.prepare('UPDATE guests SET checked_in_at = NULL, checked_count = 0 WHERE event_id = ? AND id = ?').bind(ev.id, g.id).run();
    return { ok: true, guest: gateGuest({ ...g, checked_in_at: '', checked_count: 0 }) };
  }
  if (!b.confirm) return { ok: true, guest: gateGuest(g), already: !!g.checked_in_at };
  if (g.checked_in_at && !b.force) return { ok: true, guest: gateGuest(g), already: true };
  const allowed = g.allowed || 1;
  const count = Math.max(1, Math.min(allowed, Number(b.count) || allowed));
  const t = now();
  await db.prepare('UPDATE guests SET checked_in_at = ?, checked_count = ? WHERE event_id = ? AND id = ?').bind(t, count, ev.id, g.id).run();
  return { ok: true, guest: gateGuest({ ...g, checked_in_at: t, checked_count: count }), checked: true };
}

/* ---------- الموجّه ---------- */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (!env.DB) return json({ ok: false, error: 'no_db_binding' }, 500);
    const db = env.DB;
    try {
      await ensureSchema(db);
      if (request.method === 'GET') {
        const p = Object.fromEntries(new URL(request.url).searchParams);
        if (p.a === 'invite') return json(await invite(db, p));
        if (p.a === 'panel') return json(await panel(db, p));
        if (p.a === 'events') return json(await events(db, env, p));
        if (p.a === 'leads') return json(await leads(db, env, p));
        if (p.a === 'gate') return json(await gate(db, p));
        return json({ ok: true, service: 'zarf' });
      }
      if (request.method === 'POST') {
        const text = await request.text();
        if (text.length > 200000) return json({ ok: false, error: 'too_large' }, 413);
        let b;
        try { b = JSON.parse(text || '{}'); } catch { return json({ ok: false, error: 'bad_json' }, 400); }
        switch (b.a) {
          case 'rsvp': return json(await rsvp(db, b));
          case 'openRsvp': return json(await openRsvp(db, b));
          case 'wish': return json(await wish(db, b));
          case 'wishStatus': return json(await wishStatus(db, b));
          case 'lead': return json(await lead(db, b));
          case 'leadStatus': return json(await leadStatus(db, env, b));
          case 'hit': return json(await hit(db, b));
          case 'addGuests': return json(await addGuests(db, b));
          case 'deleteGuest': return json(await deleteGuest(db, b));
          case 'setStatus': return json(await setStatus(db, b));
          case 'createEvent': return json(await createEvent(db, env, b));
          case 'updateEvent': return json(await updateEvent(db, env, b));
          case 'checkin': return json(await checkin(db, b));
        }
        return json({ ok: false, error: 'unknown' }, 400);
      }
      return json({ ok: false, error: 'method' }, 405);
    } catch (err) {
      if (err instanceof Fail) return json({ ok: false, error: err.message }, 403);
      return json({ ok: false, error: 'server' }, 500);
    }
  },
};
