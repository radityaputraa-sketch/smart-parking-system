const pool = require('./db');

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS areas (
      id SERIAL PRIMARY KEY,
      nama VARCHAR(100) UNIQUE NOT NULL
    );
    CREATE TABLE IF NOT EXISTS slots (
      id SERIAL PRIMARY KEY,
      area_id INT NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
      kode VARCHAR(20) NOT NULL,
      jenis VARCHAR(10) NOT NULL CHECK (jenis IN ('motor','mobil')),
      status VARCHAR(10) NOT NULL DEFAULT 'kosong' CHECK (status IN ('kosong','terisi')),
      UNIQUE (area_id, kode)
    );
  `);

  const { rows } = await pool.query('SELECT COUNT(*) FROM slots');
  if (Number(rows[0].count) === 0) {
    await pool.query(`
      INSERT INTO areas (nama) VALUES ('Gedung A'), ('Lapangan Timur');
      INSERT INTO slots (area_id, kode, jenis)
      SELECT a.id, v.kode, v.jenis FROM (VALUES
        ('Gedung A','A-01','motor'), ('Gedung A','A-02','motor'),
        ('Gedung A','A-03','motor'), ('Lapangan Timur','B-01','mobil'),
        ('Lapangan Timur','B-02','mobil')
      ) AS v(area, kode, jenis) JOIN areas a ON a.nama = v.area;
    `);
    console.log('Data awal dimasukkan');
  }
  console.log('Database siap');
  await pool.end();
}

init().catch(err => { console.error(err); process.exit(1); });