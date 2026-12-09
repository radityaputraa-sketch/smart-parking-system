require('dotenv').config();
const express = require('express');
const pool = require('./db');

const app = express();
app.use(express.json());

const STATUS_VALID = ['kosong', 'terisi'];
const JENIS_VALID = ['motor', 'mobil'];
const BASE = `SELECT s.id, s.kode, a.nama AS area, s.jenis, s.status
              FROM slots s JOIN areas a ON a.id = s.area_id`;

const validId = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const handle = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: 'Terjadi kesalahan pada server' });
  });

// Health check
app.get('/', (req, res) => res.json({ service: 'parking-slot-service', status: 'ok' }));

// GET semua slot (filter: ?type=&area=&status=)
app.get('/slots', handle(async (req, res) => {
  const { type, area, status } = req.query;
  const where = [], params = [];
  if (type) { params.push(type); where.push(`s.jenis = $${params.length}`); }
  if (area) { params.push(area); where.push(`a.nama = $${params.length}`); }
  if (status) { params.push(status); where.push(`s.status = $${params.length}`); }
  const sql = `${BASE} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.id`;
  const { rows } = await pool.query(sql, params);
  res.json({ data: rows });
}));

// GET slot kosong (HARUS di atas /slots/:id)
app.get('/slots/available', handle(async (req, res) => {
  const { type, area } = req.query;
  const where = [`s.status = 'kosong'`], params = [];
  if (type) { params.push(type); where.push(`s.jenis = $${params.length}`); }
  if (area) { params.push(area); where.push(`a.nama = $${params.length}`); }
  const { rows } = await pool.query(`${BASE} WHERE ${where.join(' AND ')} ORDER BY s.id`, params);
  res.json({ data: rows });
}));

// GET detail slot
app.get('/slots/:id', handle(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'id tidak valid' });
  const { rows } = await pool.query(`${BASE} WHERE s.id = $1`, [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Slot tidak ditemukan' });
  res.json({ data: rows[0] });
}));

// POST tambah slot (area dibuat otomatis kalau belum ada)
app.post('/slots', handle(async (req, res) => {
  const { kode, area, jenis } = req.body;
  if (!kode || !area || !JENIS_VALID.includes(jenis)) {
    return res.status(400).json({ error: 'kode, area, dan jenis (motor/mobil) wajib diisi' });
  }
  const a = await pool.query(
    `INSERT INTO areas (nama) VALUES ($1)
     ON CONFLICT (nama) DO UPDATE SET nama = EXCLUDED.nama RETURNING id`, [area]);
  try {
    const ins = await pool.query(
      `INSERT INTO slots (area_id, kode, jenis) VALUES ($1, $2, $3) RETURNING id`,
      [a.rows[0].id, kode, jenis]);
    const { rows } = await pool.query(`${BASE} WHERE s.id = $1`, [ins.rows[0].id]);
    res.status(201).json({ data: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Kode slot sudah ada di area ini' });
    throw err;
  }
}));

// PUT update status slot
app.put('/slots/:id', handle(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'id tidak valid' });
  const { status } = req.body;
  if (!STATUS_VALID.includes(status)) {
    return res.status(400).json({ error: 'status harus kosong atau terisi' });
  }
  const upd = await pool.query('UPDATE slots SET status = $1 WHERE id = $2 RETURNING id', [status, req.params.id]);
  if (!upd.rowCount) return res.status(404).json({ error: 'Slot tidak ditemukan' });
  const { rows } = await pool.query(`${BASE} WHERE s.id = $1`, [req.params.id]);
  res.json({ data: rows[0] });
}));

// DELETE hapus slot
app.delete('/slots/:id', handle(async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'id tidak valid' });
  const del = await pool.query('DELETE FROM slots WHERE id = $1', [req.params.id]);
  if (!del.rowCount) return res.status(404).json({ error: 'Slot tidak ditemukan' });
  res.json({ message: 'Slot dihapus' });
}));

// GET ringkasan per area
app.get('/areas', handle(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT a.id, a.nama,
           COUNT(s.id)::int AS kapasitas,
           COUNT(s.id) FILTER (WHERE s.status = 'kosong')::int AS kosong,
           COUNT(s.id) FILTER (WHERE s.status = 'terisi')::int AS terisi
    FROM areas a LEFT JOIN slots s ON s.area_id = a.id
    GROUP BY a.id ORDER BY a.id`);
  res.json({ data: rows });
}));

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Service A jalan di port ${PORT}`));
}

module.exports = app;