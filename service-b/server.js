require('dotenv').config();
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');

const app = express();
app.use(express.json());

const SERVICE_A_URL = process.env.SERVICE_A_URL || 'http://localhost:3000';
const JENIS_VALID = ['motor', 'mobil'];

// ---------- Database lokal (SQLite) ----------
const db = new Database(process.env.DB_PATH || path.join(__dirname, 'parking.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS tariffs (
    jenis TEXT PRIMARY KEY CHECK (jenis IN ('motor','mobil')),
    tarif_per_jam INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plat TEXT NOT NULL,
    jenis TEXT NOT NULL CHECK (jenis IN ('motor','mobil')),
    slot_id INTEGER NOT NULL,
    slot_kode TEXT,
    area TEXT,
    waktu_masuk TEXT NOT NULL,
    waktu_keluar TEXT,
    durasi_jam INTEGER,
    total_bayar INTEGER,
    status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif','selesai'))
  );
`);

// Tarif awal (hanya diisi kalau belum ada)
const seedTarif = db.prepare('INSERT OR IGNORE INTO tariffs (jenis, tarif_per_jam) VALUES (?, ?)');
seedTarif.run('motor', 2000);
seedTarif.run('mobil', 4000);

const getTarifMap = () => {
  const map = {};
  for (const r of db.prepare('SELECT jenis, tarif_per_jam FROM tariffs').all()) {
    map[r.jenis] = r.tarif_per_jam;
  }
  return map;
};

// ---------- Helper: panggil Service A ----------
async function callA(path, options = {}) {
  let res;
  try {
    res = await fetch(`${SERVICE_A_URL}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000), // 10 detik, antisipasi cold start Vercel
    });
  } catch (err) {
    const e = new Error('Service A tidak dapat dihubungi');
    e.status = 503;
    throw e;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(body.error || 'Service A mengembalikan error');
    e.status = 502;
    throw e;
  }
  return body;
}

const setSlot = (slotId, status) =>
  callA(`/slots/${slotId}`, { method: 'PUT', body: JSON.stringify({ status }) });

// ---------- Endpoint ----------

// Health check
app.get('/', (req, res) => res.json({ service: 'transaction-tariff-service', status: 'ok' }));

// POST /entry: kendaraan masuk
app.post('/entry', async (req, res) => {
  try {
    const plat = String(req.body.plat || '').trim().toUpperCase();
    const { jenis } = req.body;
    if (!plat || !JENIS_VALID.includes(jenis)) {
      return res.status(400).json({ error: 'plat dan jenis (motor/mobil) wajib diisi' });
    }

    const sudahParkir = db
      .prepare("SELECT id FROM tickets WHERE plat = ? AND status = 'aktif'")
      .get(plat);
    if (sudahParkir) {
      return res.status(409).json({ error: 'Kendaraan ini masih tercatat parkir' });
    }

    const avail = await callA(`/slots/available?type=${jenis}`);
    if (!avail.data || avail.data.length === 0) {
      return res.status(409).json({ error: `Parkir ${jenis} penuh` });
    }
    const slot = avail.data[0];

    await setSlot(slot.id, 'terisi');

    let info;
    try {
      info = db
        .prepare(
          `INSERT INTO tickets (plat, jenis, slot_id, slot_kode, area, waktu_masuk, status)
           VALUES (?, ?, ?, ?, ?, ?, 'aktif')`
        )
        .run(plat, jenis, slot.id, slot.kode, slot.area, new Date().toISOString());
    } catch (dbErr) {
      // Kalau simpan tiket gagal, kembalikan slot supaya tidak "nyangkut" terisi
      await setSlot(slot.id, 'kosong').catch(() => {});
      throw dbErr;
    }

    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ data: ticket });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /exit: kendaraan keluar
app.post('/exit', async (req, res) => {
  try {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(Number(req.body.ticket_id));
    if (!ticket) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    if (ticket.status !== 'aktif') return res.status(409).json({ error: 'Tiket sudah selesai' });

    const keluar = new Date();
    const durasiJam = Math.max(1, Math.ceil((keluar - new Date(ticket.waktu_masuk)) / 3600000));
    const tarif = getTarifMap()[ticket.jenis];
    const total = durasiJam * tarif;

    // Bebaskan slot dulu. Kalau gagal, tiket tetap aktif.
    await setSlot(ticket.slot_id, 'kosong');

    db.prepare(
      `UPDATE tickets
       SET waktu_keluar = ?, durasi_jam = ?, total_bayar = ?, status = 'selesai'
       WHERE id = ?`
    ).run(keluar.toISOString(), durasiJam, total, ticket.id);

    const updated = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id);
    res.json({ data: updated });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /tickets (filter opsional ?status=aktif&plat=H1234AB)
app.get('/tickets', (req, res) => {
  const where = [];
  const params = [];
  if (req.query.status) {
    where.push('status = ?');
    params.push(req.query.status);
  }
  if (req.query.plat) {
    where.push('plat = ?');
    params.push(String(req.query.plat).toUpperCase());
  }
  const sql = `SELECT * FROM tickets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id`;
  res.json({ data: db.prepare(sql).all(...params) });
});

// GET /tickets/:id
app.get('/tickets/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id = ?').get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
  res.json({ data: t });
});

// DELETE /tickets/:id: batalkan tiket
app.delete('/tickets/:id', async (req, res) => {
  try {
    const t = db.prepare('SELECT * FROM tickets WHERE id = ?').get(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    if (t.status === 'aktif') await setSlot(t.slot_id, 'kosong');
    db.prepare('DELETE FROM tickets WHERE id = ?').run(t.id);
    res.json({ message: 'Tiket dibatalkan' });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Tarif
app.get('/tariffs', (req, res) => res.json({ data: getTarifMap() }));

app.put('/tariffs/:type', (req, res) => {
  const { type } = req.params;
  const tarif = Number(req.body.tarif_per_jam);
  if (!JENIS_VALID.includes(type)) return res.status(404).json({ error: 'Jenis tidak valid' });
  if (!(tarif > 0)) return res.status(400).json({ error: 'tarif_per_jam harus angka > 0' });
  db.prepare('UPDATE tariffs SET tarif_per_jam = ? WHERE jenis = ?').run(Math.round(tarif), type);
  res.json({ data: getTarifMap() });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Service B jalan di port ${PORT}`));