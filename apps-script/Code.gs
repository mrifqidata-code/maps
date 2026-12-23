/**
 * Sebaran Member — penghubung Google Sheet untuk app di GitHub Pages.
 *
 * Fungsi:
 *  - GET  ?action=all        → data member (kolom minimal) + cache geocoding + daftar center + feed kompetitor
 *  - GET  ?action=kompetitor → feed harga & lokasi kompetitor (tambahkan &fresh=1 untuk lewati cache 5 mnt)
 *  - GET  ?action=ping       → cek koneksi
 *  - POST {action:'cache', entries:[[key, json], ...]} → simpan hasil geocoding (update parsial)
 *  - POST {action:'seedLokasi', rows:[...]}            → inisialisasi tab "Lokasi Kompetitor" sekali
 *
 * Keamanan & konfigurasi opsional (Project Settings → Script Properties):
 *  - API_TOKEN           : bila diisi, semua request GET (?token=…) dan POST (body.token / ?token=…) wajib cocok.
 *  - DATA_SHEET          : nama tab data member (kosong = otomatis cari tab pertama dengan kolom "Alamat").
 *  - KOMPETITOR_SHEET_ID : override ID sheet "Sparks Swim - Competitor Analysis".
 *  - KOMPETITOR_FEED_ID  : override ID sheet "Feed Kompetitor" (fallback bila sheet utama tidak bisa dibaca langsung).
 *
 * Cara pasang: lihat README di repo (bagian "Sinkron HP & laptop").
 */

// Nama tab berisi data member. Kosongkan ('') untuk otomatis mencari tab yang punya kolom "Alamat".
const DATA_SHEET = '';
const CACHE_SHEET = 'Geocode Cache';
const CACHE_HEADER = ['Key', 'Data (JSON)', 'Status', 'Lat', 'Lon', 'Kelurahan', 'Kecamatan', 'Kota', 'Server', 'Diperbarui'];

const CENTERS_SHEET = 'Centers';
const CENTERS_HEADER = ['Kode', 'Nama', 'Alamat', 'Lat', 'Lon', 'Warna (opsional)', 'Aktif (TRUE/FALSE)'];
const CENTERS_SEED = [
  ['HIB', 'Harapan Indah Bekasi', 'Mega Office Park, Jl. Harapan Indah Boulevard, Medan Satria, Kota Bekasi 17132', -6.179084581029557, 106.97414478968899, '', true],
  ['KLM', 'Kalimalang', 'Jl. Pahlawan Revolusi No.11, Pd. Bambu, Duren Sawit, Jakarta Timur 13430', -6.239288418633617, 106.8997994939914, '', true],
  ['KWC', 'Karawaci', 'Jl. Palem Semi, Panunggangan Barat, Cibodas, Kota Tangerang 15318', -6.2185146814319925, 106.61665600503935, '', true],
  ['PML', 'Pamulang', 'Jl. Raya Puspitek, Babakan, Setu, Tangerang Selatan 15315', -6.346124651378747, 106.69648245109295, '', true],
  ['BTU', 'Bintaro U-Town', 'Bintaro U-Town Jaya, Jl. Boulevard UPJ No.1, Sawah Baru, Ciputat, Tangerang Selatan 15413', -6.292965677930978, 106.72602235903597, '', true],
  ['TMP', 'Taman Palem', 'Jl. Palem Raja Barat No.10, Pegadungan, Kalideres, Jakarta Barat 11830', -6.124072093581825, 106.70609238967546, '', true],
];

// Fallback ID sheet kompetitor (disarankan memindahkannya ke Script Properties).
const DEFAULT_KOMPETITOR_FEED_ID = '1JCvIrXRF0n9yJnucMUj2hOxuPJjjUY8T8tKi0tjvxyM';
const DEFAULT_KOMPETITOR_SHEET_ID = '1plqm0d-1sBAig0pzL3PG7jdanmrjSqggSCYcW06aEYQ';
const LOKASI_SHEET = 'Lokasi Kompetitor';
const LOKASI_HEADER = ['Brand', 'Cabang', 'Alamat', 'Koordinat (lat, lon)', 'Link Google Maps', 'Aktif (TRUE/FALSE)', 'Catatan'];

const KOMP_CACHE_KEY = 'komp_feed_v2';
const KOMP_CACHE_TTL = 300; // 5 menit

function cfg_(key, fallback) {
  try {
    const v = PropertiesService.getScriptProperties().getProperty(key);
    if (v !== null && String(v).trim() !== '') return String(v).trim();
  } catch (err) { /* abaikan */ }
  return fallback;
}

function checkAuth_(e, body) {
  const expected = cfg_('API_TOKEN', '');
  if (!expected) return true;
  const p = (e && e.parameter) || {};
  const got = (body && body.token) || p.token || '';
  return String(got) === expected;
}

function doGet(e) {
  if (!checkAuth_(e, null)) return json_({ ok: false, error: 'Token tidak valid atau tidak disertakan.' });
  const p = (e && e.parameter) || {};
  const action = p.action || 'all';
  const fresh = p.fresh === '1' || p.fresh === 'true';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = { ok: true, app: 'sebaran-member', version: 2 };
  if (action === 'ping') return json_(out);

  if (action === 'all' || action === 'data') {
    const sh = findDataSheet_(ss);
    if (!sh) return json_({ ok: false, error: 'Tab data member tidak ditemukan.' });
    out.sheet = sh.getName();
    out.rows = readMembers_(sh);
  }
  if (action === 'all' || action === 'cache') {
    const since = Number(p.since) || 0;
    out.cache = readCache_(ss, since);
  }
  if (action === 'all' || action === 'centers') out.centers = readCenters_(ss);

  if (action === 'all' || action === 'kompetitor') {
    const komp = readKompetitor_(fresh);
    if (komp.kompetitor) out.kompetitor = komp.kompetitor;
    if (komp.kompetitorError) out.kompetitorError = komp.kompetitorError;

    const kompSheetId = cfg_('KOMPETITOR_SHEET_ID', DEFAULT_KOMPETITOR_SHEET_ID);
    if (kompSheetId) {
      try {
        const sh = SpreadsheetApp.openById(kompSheetId).getSheetByName(LOKASI_SHEET);
        if (!sh) out.lokasiMissing = true;
        else out.lokasi = sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, LOKASI_HEADER.length).getDisplayValues();
      } catch (err) {
        out.lokasiError = 'Tab "' + LOKASI_SHEET + '" tidak bisa dibuka: ' + err.message;
      }
    }
  }
  return json_(out);
}

// Cari tab data member: pakai DATA_SHEET bila diisi, selain itu cari tab pertama yang memuat header "Alamat".
function findDataSheet_(ss) {
  const name = cfg_('DATA_SHEET', DATA_SHEET);
  if (name) return ss.getSheetByName(name);
  const sheets = ss.getSheets();
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    const n = sh.getName();
    if (n === CACHE_SHEET || n === CENTERS_SHEET) continue;
    const maxR = Math.min(20, sh.getLastRow());
    const maxC = sh.getLastColumn();
    if (maxR < 1 || maxC < 1) continue;
    const sample = sh.getRange(1, 1, maxR, maxC).getDisplayValues();
    for (let r = 0; r < sample.length; r++) {
      if (sample[r].some(function (c) {
        const h = normH_(c);
        return h.indexOf('alamat') === 0 || h === 'address';
      })) return sh;
    }
  }
  return sheets[0] || null;
}

function normH_(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
}

// Hanya kirim kolom yang dipakai app (melindungi kolom sensitif seperti no HP/pembayaran & mengecilkan payload).
function readMembers_(sh) {
  const all = sh.getDataRange().getDisplayValues();
  let hIdx = -1;
  for (let i = 0; i < Math.min(20, all.length); i++) {
    if (all[i].some(function (c) { const h = normH_(c); return h.indexOf('alamat') === 0 || h === 'address'; })) {
      hIdx = i;
      break;
    }
  }
  if (hIdx < 0) return all;

  const header = all[hIdx];
  const keep = [];
  for (let c = 0; c < header.length; c++) {
    const h = normH_(header[c]);
    const wanted = h === 'center' || h.indexOf('center') === 0
      || (h.indexOf('child') >= 0 && h.indexOf('name') >= 0) || h.indexOf('nama') === 0
      || h.indexOf('sparks id') >= 0 || h.indexOf('sparks_id') >= 0 || h === 'id sparks'
      || h.indexOf('alamat') === 0 || h === 'address'
      || h.indexOf('tgl regis') === 0 || h.indexOf('tanggal regis') === 0 || h.indexOf('tgl. regis') === 0
      || h.indexOf('regist year') === 0 || h.indexOf('regis year') === 0
      || h.indexOf('regist month') === 0 || h.indexOf('regis month') === 0;
    if (wanted) keep.push(c);
  }
  if (!keep.length) return all;

  const out = [keep.map(function (c) { return header[c]; })];
  for (let i = hIdx + 1; i < all.length; i++) {
    const r = all[i];
    const row = keep.map(function (c) { return r[c]; });
    if (row.some(function (v) { return String(v || '').trim() !== ''; })) out.push(row);
  }
  return out;
}

// Baca data kompetitor langsung dari sheet Competitor Analysis (tanpa batas IMPORTRANGE);
// bila akun tidak punya akses langsung, otomatis fallback ke sheet Feed Kompetitor.
function readKompetitor_(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    try {
      const hit = cache.get(KOMP_CACHE_KEY);
      if (hit) return { kompetitor: JSON.parse(hit) };
    } catch (err) { /* abaikan */ }
  }

  let payload = null;
  let directErr = '';
  const mainId = cfg_('KOMPETITOR_SHEET_ID', DEFAULT_KOMPETITOR_SHEET_ID);
  if (mainId) {
    try {
      payload = readKompetitorDirect_(mainId);
    } catch (err) {
      directErr = err.message;
    }
  }

  if (!payload) {
    const feedId = cfg_('KOMPETITOR_FEED_ID', DEFAULT_KOMPETITOR_FEED_ID);
    if (!feedId) {
      return directErr ? { kompetitorError: 'Competitor Analysis tidak bisa dibuka: ' + directErr } : {};
    }
    try {
      const feed = SpreadsheetApp.openById(feedId).getSheets()[0];
      const raw = feed.getDataRange().getDisplayValues();
      const compact = raw.filter(function (r, idx) {
        return idx === 0 || r.some(function (v) { return String(v || '').trim() !== ''; });
      });
      payload = { rows: compact, at: new Date().toISOString(), via: 'feed' };
    } catch (err) {
      return { kompetitorError: 'Feed Kompetitor tidak bisa dibuka: ' + err.message };
    }
  }

  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length < 95000) cache.put(KOMP_CACHE_KEY, serialized, KOMP_CACHE_TTL);
  } catch (err) { /* abaikan bila melebihi batas CacheService */ }
  return { kompetitor: payload };
}

function readKompetitorDirect_(sheetId) {
  const ss = SpreadsheetApp.openById(sheetId);
  const shLog = ss.getSheetByName('Log Harga');
  const shSp = ss.getSheetByName('Harga Sparks');
  const shRg = ss.getSheetByName('Ringkasan');
  const shPt = ss.getSheetByName('Peta Kompetitor');
  if (!shLog || !shSp) throw new Error('Tab Log Harga / Harga Sparks tidak ditemukan.');

  const sliceNonEmpty = function (sh, startRow, numCols, reqCols) {
    if (!sh || sh.getLastRow() < startRow) return [];
    const vals = sh.getRange(startRow, 1, sh.getLastRow() - startRow + 1, numCols).getDisplayValues();
    return vals.filter(function (r) {
      return reqCols.every(function (idx) { return String(r[idx] || '').trim() !== ''; });
    });
  };

  const logRows = sliceNonEmpty(shLog, 5, 5, [0, 1]);       // tanggal, kompetitor, durasi, sesi, harga
  const spRows = sliceNonEmpty(shSp, 5, 13, [0, 1]);       // berlaku, center, paket, durasi, sesi, dp, wknd, pitch, ..., bottom, ..., crosspol
  const rgRows = sliceNonEmpty(shRg, 6, 4, [0, 3]);        // center, nama, kode, kompetitor
  const ptRows = sliceNonEmpty(shPt, 6, 10, [0, 4]);       // kode, center, brand, cabang, kompetitor, ..., status

  const header = [
    'log_tanggal', 'log_kompetitor', 'log_durasi', 'log_sesi', 'log_harga',
    'sp_berlaku', 'sp_center', 'sp_paket', 'sp_durasi', 'sp_sesi', 'sp_pitch', 'sp_bottom', 'sp_crosspol',
    'rg_center', 'rg_kompetitor',
    'pt_center', 'pt_kompetitor', 'pt_status',
  ];
  const maxLen = Math.max(logRows.length, spRows.length, rgRows.length, ptRows.length);
  const rows = [header];
  for (let i = 0; i < maxLen; i++) {
    const l = logRows[i] || [];
    const s = spRows[i] || [];
    const r = rgRows[i] || [];
    const p = ptRows[i] || [];
    rows.push([
      l[0] || '', l[1] || '', l[2] || '', l[3] || '', l[4] || '',
      s[0] || '', s[1] || '', s[2] || '', s[3] || '', s[4] || '', s[7] || '', s[9] || '', s[11] || '',
      r[0] || '', r[3] || '',
      p[1] || '', p[4] || '', p[9] || '',
    ]);
  }
  return { rows: rows, at: new Date().toISOString(), via: 'direct' };
}

// Membuat tab "Lokasi Kompetitor" sekali, diisi daftar cabang yang dikirim app (hanya bila tab belum ada).
function seedLokasi_(rows) {
  const kompSheetId = cfg_('KOMPETITOR_SHEET_ID', DEFAULT_KOMPETITOR_SHEET_ID);
  if (!kompSheetId) return json_({ ok: false, error: 'KOMPETITOR_SHEET_ID belum diatur.' });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.openById(kompSheetId);
    if (ss.getSheetByName(LOKASI_SHEET)) return json_({ ok: true, created: false });
    const clean = rows.filter(function (r) { return Array.isArray(r) && r.length >= 4; }).slice(0, 2000)
      .map(function (r) {
        return LOKASI_HEADER.map(function (_, i) {
          if (i === 5) return r[i] !== false;
          if (i === 3) return String(r[i] == null ? '' : r[i]).replace(/^=+/, ''); // kolom teks; jangan diberi awalan '
          return safe_(r[i]);
        });
      });
    const sh = ss.insertSheet(LOKASI_SHEET, ss.getNumSheets());
    sh.getRange(1, 1, 1, LOKASI_HEADER.length).setValues([LOKASI_HEADER]).setFontWeight('bold');
    sh.getRange('D:D').setNumberFormat('@'); // koordinat sebagai teks, mis. "-6.2345, 106.8765"
    if (clean.length) sh.getRange(2, 1, clean.length, LOKASI_HEADER.length).setValues(clean);
    sh.getRange(2, 6, Math.max(clean.length + 50, 100), 1).insertCheckboxes();
    sh.setFrozenRows(1);
    return json_({ ok: true, created: true, rows: clean.length });
  } finally {
    lock.releaseLock();
  }
}

function readCenters_(ss) {
  let sh = ss.getSheetByName(CENTERS_SHEET);
  if (!sh) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      sh = ss.getSheetByName(CENTERS_SHEET);
      if (!sh) {
        sh = ss.insertSheet(CENTERS_SHEET, ss.getNumSheets());
        sh.getRange(1, 1, 1, CENTERS_HEADER.length).setValues([CENTERS_HEADER]).setFontWeight('bold');
        sh.getRange(2, 1, CENTERS_SEED.length, CENTERS_HEADER.length).setValues(CENTERS_SEED);
        sh.getRange(2, 7, Math.max(CENTERS_SEED.length + 20, 30), 1).insertCheckboxes();
        sh.setFrozenRows(1);
      }
    } finally {
      lock.releaseLock();
    }
  }
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, CENTERS_HEADER.length).getValues()
    .filter(function (r) { return String(r[0]).trim() && r[3] !== '' && r[4] !== ''; })
    .map(function (r) {
      return {
        code: String(r[0]).trim().toUpperCase(), name: String(r[1]).trim(), addr: String(r[2]).trim(),
        lat: Number(String(r[3]).replace(',', '.')), lon: Number(String(r[4]).replace(',', '.')),
        color: String(r[5]).trim(), active: !(r[6] === false || /^(false|tidak|no|0)$/i.test(String(r[6]).trim())),
      };
    });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Body bukan JSON.' });
  }
  if (!checkAuth_(e, body)) return json_({ ok: false, error: 'Token tidak valid atau tidak disertakan.' });
  if (body.action === 'seedLokasi' && Array.isArray(body.rows)) return seedLokasi_(body.rows);
  if (body.action !== 'cache' || !Array.isArray(body.entries)) return json_({ ok: false, error: 'Request tidak dikenal.' });

  // Deduplikasi batch lebih dulu agar key duplikat tidak memicu out-of-bounds.
  const dedup = new Map();
  body.entries.forEach(function (pair) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') return;
    const key = pair[0];
    const raw = pair[1];
    if (key.length > 600 || raw.length > 8000) return;
    let v;
    try { v = JSON.parse(raw); } catch (err) { return; }
    dedup.set(key, toRow_(key, raw, v));
  });
  if (!dedup.size) return json_({ ok: true, added: 0, updated: 0 });

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = cacheSheet_(ss);
    const last = sh.getLastRow();
    const width = CACHE_HEADER.length;
    const existingKeys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
    const index = new Map();
    existingKeys.forEach(function (r, i) { index.set(String(r[0]), i); });

    const updates = [];
    const append = [];
    dedup.forEach(function (row, key) {
      if (index.has(key)) updates.push({ idx: index.get(key), row: row });
      else append.push(row);
    });

    // Tulis ulang hanya baris yang berubah (dikelompokkan per rentang kontigu).
    if (updates.length) {
      updates.sort(function (a, b) { return a.idx - b.idx; });
      let start = 0;
      while (start < updates.length) {
        let end = start + 1;
        while (end < updates.length && updates[end].idx === updates[end - 1].idx + 1) end++;
        const startRow = 2 + updates[start].idx;
        const chunk = updates.slice(start, end).map(function (u) { return u.row; });
        sh.getRange(startRow, 1, chunk.length, 2).setNumberFormat('@');
        sh.getRange(startRow, 1, chunk.length, width).setValues(chunk);
        start = end;
      }
    }

    if (append.length) {
      const startRow = sh.getLastRow() + 1;
      sh.getRange(startRow, 1, append.length, 2).setNumberFormat('@');
      sh.getRange(startRow, 1, append.length, width).setValues(append);
    }
    return json_({ ok: true, added: append.length, updated: updates.length });
  } finally {
    lock.releaseLock();
  }
}

function readCache_(ss, sinceMs) {
  const sh = ss.getSheetByName(CACHE_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const k = rows[i][0];
    const raw = rows[i][1];
    if (!k || !raw) continue;
    const rawStr = String(raw);
    if (sinceMs > 0) {
      try {
        const parsed = JSON.parse(rawStr);
        if (!parsed || !(Number(parsed.t) > sinceMs)) continue;
      } catch (err) { continue; }
    }
    out.push([String(k), rawStr]);
  }
  return out;
}

function cacheSheet_(ss) {
  let sh = ss.getSheetByName(CACHE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CACHE_SHEET, ss.getNumSheets()); // di paling belakang, supaya tab data tetap tab pertama
    sh.getRange(1, 1, 1, CACHE_HEADER.length).setValues([CACHE_HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1);
    // Kolom teks agar alamat/JSON tidak dibaca sebagai angka atau rumus.
    sh.getRange('A:B').setNumberFormat('@');
  }
  return sh;
}

function toRow_(key, raw, v) {
  const t = Number(v.t);
  return [
    key, raw, v.status === 'ok' ? 'berhasil' : 'gagal',
    v.status === 'ok' ? Number(v.lat) : '', v.status === 'ok' ? Number(v.lon) : '',
    safe_(v.kel), safe_(v.kec), safe_(v.city), safe_(v.src),
    isFinite(t) && t > 0 ? new Date(t) : '',
  ];
}

// Cegah teks yang diawali = + - @ dibaca sebagai rumus.
function safe_(s) {
  s = s == null ? '' : String(s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
