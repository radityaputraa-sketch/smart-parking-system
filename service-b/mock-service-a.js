const express = require('express');
const app = express();
app.use(express.json());

let slots = [
  { id: 1, kode: 'A-01', area: 'Gedung A', jenis: 'motor', status: 'kosong' },
  { id: 2, kode: 'A-02', area: 'Gedung A', jenis: 'motor', status: 'kosong' },
  { id: 3, kode: 'B-01', area: 'Lapangan Timur', jenis: 'mobil', status: 'kosong' },
];

app.get('/slots/available', (req, res) => {
  let r = slots.filter(s => s.status === 'kosong');
  if (req.query.type) r = r.filter(s => s.jenis === req.query.type);
  res.json({ data: r });
});

app.put('/slots/:id', (req, res) => {
  const s = slots.find(x => x.id === Number(req.params.id));
  if (!s) return res.status(404).json({ error: 'Slot tidak ditemukan' });
  s.status = req.body.status;
  res.json({ data: s });
});

app.listen(3000, () => console.log('Mock Service A di port 3000'));