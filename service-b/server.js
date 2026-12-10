require('dotenv').config();
const express = require('express');
const app = express();
app.use(express.json());

const SERVICE_A_URL = process.env.SERVICE_A_URL || 'http://localhost:3000';
const JENIS_VALID = ['motor', 'mobil'];

// Data sementara (nanti diganti database lokal)
let tariffs = { motor: 2000, mobil: 4000 }; // per jam
let tickets = [];
let nextId = 1;

// Helper: panggil Service A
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
    if (tickets.some(t => t.plat === plat && t.status === 'aktif')) {
      return res.status(409).json({ error: 'Kendaraan ini masih tercatat parkir' });
    }

    const avail = await callA(`/slots/available?type=${jenis}`);
    if (!avail.data || avail.data.length === 0) {
      return res.status(409).json({ error: `Parkir ${jenis} penuh` });
    }
    const slot = avail.data[0];

    await setSlot(slot.id, 'terisi');

    const ticket = {
      id: nextId++,
      plat,
      jenis,
      slot_id: slot.id,
      slot_kode: slot.kode,
      area: slot.area,
      waktu_masuk: new Date().toISOString(),
      waktu_keluar: null,
      total_bayar: null,
      status: 'aktif',
    };
    tickets.push(ticket);
    res.status(201).json({ data: ticket });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /exit: kendaraan keluar
app.post('/exit', async (req, res) => {
  try {
    const ticket = tickets.find(t => t.id === Number(req.body.ticket_id));
    if (!ticket) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    if (ticket.status !== 'aktif') return res.status(409).json({ error: 'Tiket sudah selesai' });

    const keluar = new Date();
    const durasiJam = Math.max(1, Math.ceil((keluar - new Date(ticket.waktu_masuk)) / 3600000));
    const total = durasiJam * tariffs[ticket.jenis];

    // Bebaskan slot dulu. Kalau gagal, tiket tetap aktif.
    await setSlot(ticket.slot_id, 'kosong');

    ticket.waktu_keluar = keluar.toISOString();
    ticket.durasi_jam = durasiJam;
    ticket.total_bayar = total;
    ticket.status = 'selesai';
    res.json({ data: ticket });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /tickets (filter opsional ?status=aktif&plat=H1234AB)
app.get('/tickets', (req, res) => {
  let r = tickets;
  if (req.query.status) r = r.filter(t => t.status === req.query.status);
  if (req.query.plat) r = r.filter(t => t.plat === req.query.plat.toUpperCase());
  res.json({ data: r });
});

app.get('/tickets/:id', (req, res) => {
  const t = tickets.find(x => x.id === Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
  res.json({ data: t });
});

// DELETE /tickets/:id: batalkan tiket
app.delete('/tickets/:id', async (req, res) => {
  try {
    const index = tickets.findIndex(x => x.id === Number(req.params.id));
    if (index === -1) return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    if (tickets[index].status === 'aktif') await setSlot(tickets[index].slot_id, 'kosong');
    tickets.splice(index, 1);
    res.json({ message: 'Tiket dibatalkan' });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Tarif
app.get('/tariffs', (req, res) => res.json({ data: tariffs }));

app.put('/tariffs/:type', (req, res) => {
  const { type } = req.params;
  const tarif = Number(req.body.tarif_per_jam);
  if (!JENIS_VALID.includes(type)) return res.status(404).json({ error: 'Jenis tidak valid' });
  if (!(tarif > 0)) return res.status(400).json({ error: 'tarif_per_jam harus angka > 0' });
  tariffs[type] = tarif;
  res.json({ data: tariffs });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Service B jalan di port ${PORT}`));