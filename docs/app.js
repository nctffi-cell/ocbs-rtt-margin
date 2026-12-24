// ╔════════════════════════════════════════════════════════════╗
// ║  OCBS Margin Calculator – Frontend logic                  ║
// ║  (cache-bust ?v= trong index.html tu cap nhat khi sua file) ║
// ╚════════════════════════════════════════════════════════════╝

const STATE = {
  master: {},        // {SYM: {name, exch, r, ts}}
  caps:   {},        // {SYM: {high, low}}
  overrides: {},     // {SYM: {r, limit}} — admin chỉnh tỷ lệ cho vay & room 1 mã
  prices: {},        // {SYM: {price, change, changePct}}
  holdings: [],      // 10 rows: {sym, qty, price, capUsed, r}
};

// Hạn mức mặc định (OCBS): toàn tài khoản 90 tỷ, trần 1 mã 300 tỷ.
const DEF_MAX_LOAN  =  90e9;
const DEF_MAX_STOCK = 300e9;

const fmtVND = n => (n==null || isNaN(n)) ? '—' : Math.round(n).toLocaleString('vi-VN');
const getFb       = () => (+$('pFb').value       || 0.15) / 100;
const getFs       = () => getFb() + 0.001;
const getLoanRate = () => (+($('pLoanRate')?.value) || 14) / 100;   // lãi vay %/năm → tỷ lệ
const getAdvRate  = () => (+($('pAdvRate')?.value)  || 14) / 100;   // lãi ứng trước %/năm → tỷ lệ
// Hai ô hạn mức nhập theo kiểu có dấu phân cách nghìn (data-num) → dùng parseNum.
const getMaxLoan  = () => parseNum($('pMaxLoan')?.value)  || DEF_MAX_LOAN;
// Trần dư nợ tối đa cho 1 mã — kẹp lên trên room từng mã (PL1 / admin chỉnh).
const getMaxStock = () => parseNum($('pMaxStock')?.value) || DEF_MAX_STOCK;
const fmtTy = n => (n==null || isNaN(n)) ? '—' : (n/1e9).toLocaleString('vi-VN', {maximumFractionDigits:1}) + ' tỷ';
const fmtPct = n => (n==null || isNaN(n)) ? '—' : (n*100).toFixed(2) + '%';
const fmtNum = n => (n==null || isNaN(n)) ? '—' : Math.round(n).toLocaleString('vi-VN');
const $  = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);

// ── Numeric input with thousand separators ─────────────────
const parseNum = v => {
  if (v == null) return 0;
  const s = String(v).replace(/[^\d-]/g, '');
  return s ? +s : 0;
};
const fmtNumInput = n => {
  if (n == null || isNaN(n)) return '';
  return Math.round(n).toLocaleString('vi-VN');
};
const setNumVal = (el, n) => { if (el) el.value = fmtNumInput(n); };
const getNumVal = id => parseNum($(id)?.value);

// Live format [data-num] inputs while preserving caret position
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.matches || !t.matches('input[data-num]')) return;
  const before = t.value;
  const caret = t.selectionStart || 0;
  const digitsBefore = (before.slice(0, caret).match(/\d/g) || []).length;
  const num = parseNum(before);
  const formatted = num === 0 && before.trim() === '' ? '' : num.toLocaleString('vi-VN');
  if (formatted !== before) {
    t.value = formatted;
    let pos = 0, seen = 0;
    while (pos < formatted.length && seen < digitsBefore) {
      if (/\d/.test(formatted[pos])) seen++;
      pos++;
    }
    try { t.setSelectionRange(pos, pos); } catch(_) {}
  }
}, true);

// Format initial values for any [data-num] inputs currently in DOM
function formatNumInputs(root = document) {
  root.querySelectorAll('input[data-num]').forEach(el => {
    const raw = el.value.trim();
    if (!raw) return;
    const n = parseNum(raw);
    el.value = isNaN(n) ? raw : n.toLocaleString('vi-VN');
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => formatNumInputs());
} else {
  formatNumInputs();
}

// ── Tabs ───────────────────────────────────────────────────
$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x => x.classList.remove('active'));
  $$('.panel').forEach(x => x.classList.remove('active'));
  t.classList.add('active');
  document.querySelector(`.panel[data-panel="${t.dataset.tab}"]`).classList.add('active');
  if (t.dataset.tab === 'caps') renderCaps();
  if (t.dataset.tab === 'muonhang') recalcMuon();
  if (t.dataset.tab === 'viphm') renderSellTable();
  if (t.dataset.tab === 'chuyen') recalcTransfer();
  if (t.dataset.tab === 'sanpham') renderProdCalc();
});

// ── Load master + caps ─────────────────────────────────────
async function loadMaster() {
  let d = null;
  for (const url of ['/api/stocks', 'stocks.json']) {
    try { const r = await fetch(url); if (r.ok) { d = await r.json(); break; } } catch(_) {}
  }
  if (!d) { $('hdrInfo').textContent = '⚠️ Không tải được master list'; return; }
  STATE.master = d.stocks || {};
  // Danh mục admin nhập trên web (lưu ở server) đè lên bản gốc trong repo
  if (SERVER_DATA && SERVER_DATA.master && SERVER_DATA.master.stocks) {
    STATE.master = Object.assign({}, STATE.master, SERVER_DATA.master.stocks);
    d.updated = SERVER_DATA.master.updated || d.updated;
    d.count   = Object.keys(STATE.master).length;
  }
  if ($('listDate')) $('listDate').textContent = `Danh mục áp dụng: ${d.updated || '—'}  (${d.count||0} mã)`;
  if ($('listCount')) $('listCount').textContent = d.count || Object.keys(STATE.master).length;
  $('hdrInfo').textContent = `${d.count || 0} mã CK · cập nhật ${d.updated || '—'}`;
}
const LS_ADMIN = 'ocbs_admin_session';
const LS_TOKEN = 'ocbs_server_token';

// ╔════════════════ LƯU LÊN SERVER ════════════════════════════╗
// Web chạy trên GitHub Pages (tĩnh) nên phần lưu nằm ở Cloudflare Worker
// (thư mục worker/ trong repo): admin sửa → tự lưu vào Worker → MỌI người
// vào web thấy ngay, không phải chờ build lại web.
// Thứ tự ưu tiên: Worker → server.py (khi chạy local) → GitHub API (dự phòng).
// KHÔNG dùng localStorage làm nơi lưu dữ liệu danh mục.
//
// Địa chỉ server (Cloudflare Worker) — xem cách dựng ở worker/README.md
const API_BASE = 'https://ocbs-admin.webchungkhoan68.workers.dev';

const LS_API = 'ocbs_api_url';
const getApi = () => {
  let u = API_BASE;
  if (!u) { try { u = localStorage.getItem(LS_API) || ''; } catch(_) {} }
  return u.replace(/\/+$/, '');
};
const setApi = u => { try { u ? localStorage.setItem(LS_API, u) : localStorage.removeItem(LS_API); } catch(_) {} };

// Dữ liệu đọc 1 lần từ Worker lúc khởi động: {overrides, caps, settings, master}
let SERVER_DATA = null;
async function loadServerData() {
  const api = getApi(); if (!api) return;
  try {
    const r = await fetch(`${api}/data`, {cache:'no-store'});
    if (r.ok) SERVER_DATA = await r.json();
  } catch(_) { SERVER_DATA = null; }
}
// Lưu 1 nhóm dữ liệu qua Worker (cần đăng nhập admin)
async function apiSave(key, data) {
  const api = getApi(); if (!api) return { ok: false, msg: 'chưa cấu hình server' };
  const cred = adminCred();
  if (!cred) return { ok: false, msg: 'chưa đăng nhập admin' };
  try {
    const r = await fetch(`${api}/save`, {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({ user: cred.u, pass: cred.p, key, data }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) return { ok: true, msg: 'đã lưu lên server' };
    return { ok: false, msg: j.error || `HTTP ${r.status}` };
  } catch(_) { return { ok: false, msg: 'không kết nối được server' }; }
}

const GH_REPO   = 'nctffi-cell/ocbs-rtt-margin';
const GH_BRANCH = 'main';
const GH_FILES  = { caps: 'docs/caps.json', overrides: 'docs/overrides.json',
                    settings: 'docs/settings.json', master: 'docs/stocks.json' };

const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ''; } catch(_) { return ''; } };
const setToken = t => { try { t ? localStorage.setItem(LS_TOKEN, t) : localStorage.removeItem(LS_TOKEN); } catch(_) {} };

// Base64 an toàn với tiếng Việt (btoa không nuốt được ký tự > 255)
function b64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => bin += String.fromCharCode(b));
  return btoa(bin);
}
async function ghApi(path, opts = {}) {
  const tok = getToken();
  return fetch(`https://api.github.com/repos/${GH_REPO}/contents/${path}`, Object.assign({}, opts, {
    headers: Object.assign({
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${tok}`,
      'X-GitHub-Api-Version': '2022-11-28',
    }, opts.headers || {}),
  }));
}
// Ghi 1 file JSON lên repo. Trả {ok, msg}.
async function ghSaveJson(path, obj, message) {
  if (!getToken()) return { ok: false, msg: 'chưa kết nối server (thiếu token)' };
  let sha = null;
  try {
    const r = await ghApi(`${path}?ref=${GH_BRANCH}`);
    if (r.ok) sha = (await r.json()).sha;
    else if (r.status === 401) return { ok: false, msg: 'token sai hoặc hết hạn' };
    else if (r.status !== 404)  return { ok: false, msg: `không đọc được file (HTTP ${r.status})` };
  } catch(e) { return { ok: false, msg: 'không kết nối được GitHub' }; }
  try {
    const r = await ghApi(path, {
      method: 'PUT',
      body: JSON.stringify({
        message, branch: GH_BRANCH, sha: sha || undefined,
        content: b64(JSON.stringify(obj, null, 2) + '\n'),
      }),
    });
    if (r.ok) return { ok: true, msg: 'đã ghi lên server' };
    const err = await r.json().catch(() => ({}));
    return { ok: false, msg: `HTTP ${r.status} ${err.message || ''}`.trim() };
  } catch(e) { return { ok: false, msg: 'không kết nối được GitHub' }; }
}
// Lưu chung: Worker → server.py (local) → GitHub API (dự phòng).
async function saveToServer(kind, obj, message) {
  if (getApi()) {
    const res = await apiSave(kind, obj);
    if (res.ok) return res;
    if (res.msg !== 'chưa cấu hình server') return res;   // lỗi thật → báo luôn, đừng im lặng
  }
  try {
    const r = await fetch(`/api/${kind}`, {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify(obj)});
    if (r.ok) return { ok: true, msg: 'đã lưu vào server local (server.py)' };
  } catch(_) {}
  return ghSaveJson(GH_FILES[kind], obj, message);
}
function showSaveResult(res, what, n) {
  const el = $('capInfo');
  if (res.ok) {
    el.textContent = `✅ Đã lưu ${n} mã ${what} lên server — mọi người vào web đều thấy số mới`;
    el.style.color = '#2e7d32';
  } else {
    el.textContent = `❌ CHƯA lưu được ${what}: ${res.msg}. Bấm "🔗 Kết nối server" hoặc "⬇️ Xuất JSON" gửi IT.`;
    el.style.color = '#c0392b';
  }
  setTimeout(() => { el.textContent = ''; el.style.color = ''; }, 12000);
}

// ── Tự động lưu: admin sửa xong ~1,5 giây là ghi lên server, khỏi bấm nút ──
const AUTOSAVE = {};
function autoSave(kind) {
  if (!isAdmin()) return;
  clearTimeout(AUTOSAVE[kind]);
  const el = $('capInfo');
  if (el) { el.textContent = '✍️ Đang sửa…'; el.style.color = '#7d6608'; }
  AUTOSAVE[kind] = setTimeout(async () => {
    const map = { overrides: [STATE.overrides, 'tỷ lệ & room'], caps: [STATE.caps, 'giá chặn'] };
    const [obj, what] = map[kind];
    if (el) { el.textContent = '⏳ Đang lưu lên server…'; el.style.color = '#7d6608'; }
    const res = await saveToServer(kind, obj, `data: cap nhat ${kind} - tu web admin`);
    showSaveResult(res, what, Object.keys(obj).length);
  }, 1500);
}

// ── Đọc dữ liệu: Worker → server.py → file tĩnh trong repo ──
const noCache = url => fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), {cache:'no-store'});
async function loadJson(key, file) {
  if (SERVER_DATA && SERVER_DATA[key]) return SERVER_DATA[key];      // bản admin lưu trên Worker
  for (const url of [`/api/${key}`, file]) {
    try { const r = await noCache(url); if (r.ok) return await r.json(); } catch(_) {}
  }
  return null;
}

async function loadCaps() {
  STATE.caps = (await loadJson('caps', 'caps.json')) || {};
}
// Một nút lưu duy nhất: ghi cả tỷ lệ/ts/room lẫn giá chặn lên server.
// (Bình thường app đã tự lưu; nút này để lưu lại ngay khi cần cho chắc.)
async function saveAllNow() {
  const el = $('capInfo');
  el.textContent = '⏳ Đang lưu lên server…'; el.style.color = '#7d6608';
  const nOv = Object.keys(STATE.overrides).length, nCap = Object.keys(STATE.caps).length;
  const r1 = await saveToServer('overrides', STATE.overrides, `data: cap nhat ty le & room (${nOv} ma) - tu web admin`);
  const r2 = await saveToServer('caps',      STATE.caps,      `data: cap nhat gia chan (${nCap} ma) - tu web admin`);
  const bad = [r1, r2].find(r => !r.ok);
  if (bad) {
    el.textContent = `❌ CHƯA lưu được: ${bad.msg}`;
    el.style.color = '#c0392b';
  } else {
    el.textContent = `✅ Đã lưu ${nOv} mã tỷ lệ/ts/room · ${nCap} mã giá chặn lên server`;
    el.style.color = '#2e7d32';
  }
  setTimeout(() => { el.textContent = ''; el.style.color = ''; }, 12000);
}

// ── Overrides: tỷ lệ cho vay (r) & room (HM 1 mã) do ADMIN chỉnh ──
// Thứ tự ưu tiên khi tính: overrides (admin) → master list (Phụ lục 1).
async function loadOverrides() {
  STATE.overrides = (await loadJson('overrides', 'overrides.json')) || {};
}
async function saveOverrides() {
  const n = Object.keys(STATE.overrides).length;
  $('capInfo').textContent = '⏳ Đang lưu lên server…';
  const res = await saveToServer('overrides', STATE.overrides, `data: cap nhat ty le & room (${n} ma) - tu web admin`);
  showSaveResult(res, 'tỷ lệ & room', n);
}
// Kết nối server: dán địa chỉ Worker (chỉ cần làm 1 lần, xem worker/README)
async function connectServer() {
  const cur = getApi();
  const u = prompt(
    (cur ? `Đang dùng server:\n${cur}\n\nDán địa chỉ mới để đổi, để TRỐNG rồi OK để ngắt:`
         : 'Dán địa chỉ server (Cloudflare Worker), ví dụ:\nhttps://ocbs-admin.tenban.workers.dev'),
    cur);
  if (u === null) return;
  setApi(u.trim());
  await loadServerData();
  await loadOverrides(); await loadCaps(); await loadLimits();
  refreshLimitLabels(); renderCaps(); recalcAll();
  updateServerStatus();
}
async function updateServerStatus() {
  const el = $('srvStatus'); if (!el) return;
  const api = getApi();
  if (!api) {
    el.textContent = getToken() ? '🟡 Đang dùng token GitHub (dự phòng)' : '🔴 Chưa kết nối server';
    el.style.color = getToken() ? '#7d6608' : '#c0392b';
  } else {
    el.textContent = SERVER_DATA ? '🟢 Đã kết nối server' : '🟠 Server không phản hồi';
    el.style.color = SERVER_DATA ? '#2e7d32' : '#c0392b';
  }
  if ($('ovConnect')) $('ovConnect').textContent = api ? '🔗 Đổi server' : '🔗 Kết nối server';
}
// ╔═══════ NHẬP DANH MỤC HÀNG LOẠT (dán từ Excel / file CSV) ═══════╗
// Đọc bảng có dòng tiêu đề, tự nhận cột theo tên: Mã / Tên / Sàn /
// Tỷ lệ / ts / Giá chặn / Room. Chấp nhận 50, 50%, 0.5 cho tỷ lệ;
// 100, "100 tỷ", 100000000000 cho room.
const COLS = [
  { f: 'sym',   kw: ['mã','ma ck','ma','symbol','stock','ck'] },
  { f: 'name',  kw: ['tên','ten','name','công ty','cong ty'] },
  { f: 'exch',  kw: ['sàn','san','exch','floor'] },
  { f: 'r',     kw: ['tỷ lệ cho vay','ty le cho vay','tỷ lệ vay','ty le vay','tỷ lệ','ty le','margin','cho vay'] },
  { f: 'ts',    kw: ['ts','tài sản','tai san','định giá','dinh gia','evalratio'] },
  { f: 'cap',   kw: ['giá chặn','gia chan','chặn','chan','cap'] },
  { f: 'limit', kw: ['room','hạn mức','han muc','hm','limit'] },
];
const norm = s => (s||'').toString().trim().toLowerCase();
function splitRows(text) {
  return text.replace(/\r/g,'').split('\n').filter(l => l.trim())
    .map(l => l.includes('\t') ? l.split('\t') : l.split(/[;,](?=(?:[^"]*"[^"]*")*[^"]*$)/))
    .map(cells => cells.map(c => c.replace(/^"|"$/g,'').trim()));
}
function detectCols(header) {
  const map = {};
  header.forEach((h, i) => {
    const t = norm(h);
    if (!t) return;
    for (const c of COLS) {
      if (map[c.f] != null) continue;
      if (c.kw.some(k => t.includes(k))) { map[c.f] = i; break; }
    }
  });
  return map;
}
const numOf = v => {
  const s = (v||'').toString().replace(/[^\d.,-]/g,'').replace(/\.(?=\d{3}\b)/g,'').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
};
function parseRate(v) {                       // 50 | 50% | 0.5 → 0.5
  const n = numOf(v); if (n == null) return null;
  return n > 1 ? n / 100 : n;
}
function parseMoney(v) {                      // 100 | "100 tỷ" | 1e11 → 100000000000
  const n = numOf(v); if (n == null) return null;
  return n < 1e6 ? Math.round(n * 1e9) : Math.round(n);
}
function parseImport(text) {
  const rows = splitRows(text);
  if (rows.length < 2) return { error: 'Cần ít nhất 1 dòng tiêu đề + 1 dòng dữ liệu' };
  const cols = detectCols(rows[0]);
  if (cols.sym == null) return { error: 'Không tìm thấy cột "Mã CK" ở dòng tiêu đề' };
  const items = [], unknown = [];
  for (const cells of rows.slice(1)) {
    const sym = (cells[cols.sym] || '').toUpperCase().replace(/[^A-Z0-9]/g,'');
    if (!sym || sym.length > 10) continue;
    const it = { sym };
    if (cols.r     != null) it.r     = parseRate(cells[cols.r]);
    if (cols.limit != null) it.limit = parseMoney(cells[cols.limit]);
    if (cols.cap   != null) it.cap   = numOf(cells[cols.cap]);
    if (cols.ts    != null) it.ts    = parseRate(cells[cols.ts]);
    if (cols.name  != null) it.name  = (cells[cols.name] || '').trim();
    if (cols.exch  != null) it.exch  = (cells[cols.exch] || '').trim().toUpperCase();
    items.push(it);
    if (!STATE.master[sym]) unknown.push(sym);
  }
  return { cols, items, unknown };
}
// Áp danh mục vừa nhập: mã mới → thêm vào master; tỷ lệ/room → overrides; giá chặn → caps
function applyImport(items) {
  let nNew = 0, nR = 0, nLim = 0, nCap = 0;
  for (const it of items) {
    const s = it.sym;
    if (!STATE.master[s]) {
      STATE.master[s] = { name: it.name || s, exch: it.exch || '', r: it.r ?? 0.5,
                          ts: it.ts ?? 1, cap: it.cap ?? null, limit: it.limit ?? null };
      nNew++;
      continue;                                  // số của mã mới nằm luôn trong master
    }
    if (it.name) STATE.master[s].name = it.name;
    if (it.exch) STATE.master[s].exch = it.exch;
    if (it.ts != null) STATE.master[s].ts = it.ts;
    if (it.r != null && it.r !== STATE.master[s].r) {
      STATE.overrides[s] = Object.assign({}, STATE.overrides[s], { r: it.r }); nR++;
    }
    if (it.limit != null && it.limit !== STATE.master[s].limit) {
      STATE.overrides[s] = Object.assign({}, STATE.overrides[s], { limit: it.limit }); nLim++;
    }
    if (it.cap != null && it.cap !== STATE.master[s].cap) {
      STATE.caps[s] = Object.assign({}, STATE.caps[s], { high: it.cap }); nCap++;
    }
  }
  return { nNew, nR, nLim, nCap };
}
async function saveMaster() {
  const data = { updated: new Date().toISOString().slice(0,19).replace('T',' '), stocks: STATE.master };
  return saveToServer('master', data, 'data: cap nhat danh muc ky quy - tu web admin');
}
// Tra tên công ty / sàn / giá của 1 mã qua server (server gọi hộ SSI).
async function lookupStock(sym) {
  const api = getApi(); if (!api) return null;
  try {
    const r = await fetch(`${api}/stock/${sym}`, {cache:'no-store'});
    const j = await r.json().catch(() => null);
    return (j && j.ok) ? j : null;
  } catch(_) { return null; }
}

// ── Thêm 1 mã mới vào danh mục ký quỹ (admin) ──────────────
function wireAddStock() {
  const box = $('addModal'); if (!box) return;
  const close = () => box.classList.remove('open');

  // Gõ xong mã → tự điền tên, sàn và gợi ý giá tham chiếu
  let lookupTimer = null, lastLooked = '';
  const autoFill = async () => {
    const sym = ($('addSym').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const info = $('addInfo');
    if (sym.length < 3 || sym === lastLooked) return;
    lastLooked = sym;
    if (STATE.master[sym]) {
      info.style.color = '#c0392b';
      info.textContent = `❌ ${sym} đã có trong danh mục — đóng cửa sổ này rồi sửa thẳng trên bảng`;
      return;
    }
    info.style.color = '#7d6608';
    info.textContent = `⏳ Đang tra ${sym}…`;
    const d = await lookupStock(sym);
    if (($('addSym').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '') !== sym) return;  // đã gõ tiếp
    if (!d) {
      info.style.color = '#7d6608';
      info.textContent = `⚠️ Không tra được ${sym} — nhập tay tên và sàn`;
      return;
    }
    if (d.name) $('addName').value = d.name;
    if (d.exch && [...$('addExch').options].some(o => o.value === d.exch)) $('addExch').value = d.exch;
    STATE.prices[sym] = { price: d.ref, ref: d.ref };     // để mã mới có giá dùng ngay
    info.style.color = '#2e7d32';
    info.textContent = `✅ ${d.name || sym} · ${d.exch || '—'} · giá TC ${fmtVND(d.ref)}đ`
      + ` (trần ${fmtVND(d.ceiling)} / sàn ${fmtVND(d.floor)})`;
  };
  $('addSym').addEventListener('input', () => {
    clearTimeout(lookupTimer);
    lookupTimer = setTimeout(autoFill, 500);
  });
  $('addSym').addEventListener('change', autoFill);
  if ($('ovAdd')) $('ovAdd').onclick = () => {
    ['addSym','addName','addCap','addLimit'].forEach(id => $(id).value = '');
    $('addR').value = 0.5; $('addTs').value = 1; $('addExch').value = 'HOSE';
    $('addInfo').textContent = ''; lastLooked = '';
    box.classList.add('open');
    setTimeout(() => $('addSym').focus(), 50);
  };
  $('addCancel').onclick = close;
  box.onclick = e => { if (e.target.id === 'addModal') close(); };

  $('addSave').onclick = async () => {
    if (!isAdmin()) return;
    const sym = ($('addSym').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const info = $('addInfo');
    if (!sym) { info.textContent = '❌ Chưa nhập mã CK'; return; }
    if (STATE.master[sym]) {
      info.textContent = `❌ ${sym} đã có trong danh mục — đóng cửa sổ này rồi sửa thẳng trên bảng`;
      $('capSearch').value = sym; renderCaps();
      return;
    }
    const num = id => { const v = $(id).value.trim(); return v === '' ? null : +v; };
    const r  = num('addR'), ts = num('addTs');
    if (r == null || r < 0 || r > 1)   { info.textContent = '❌ Tỷ lệ cho vay phải trong khoảng 0–1'; return; }
    if (ts == null || ts < 0 || ts > 1){ info.textContent = '❌ ts TSĐB phải trong khoảng 0–1'; return; }
    const lim = num('addLimit');
    STATE.master[sym] = {
      name: ($('addName').value || '').trim() || sym,
      exch: $('addExch').value,
      r, ts, evalRatio: ts,
      cap:   num('addCap'),
      limit: lim != null ? lim * 1e9 : null,
    };
    info.style.color = '#7d6608';
    info.textContent = '⏳ Đang lưu lên server…';
    const res = await saveMaster();
    if (!res.ok) {
      info.style.color = '#c0392b';
      info.textContent = `❌ Đã thêm trên màn hình nhưng CHƯA lưu được: ${res.msg}`;
    } else {
      info.style.color = '#2e7d32';
      info.textContent = `✅ Đã thêm ${sym} và lưu lên server`;
      setTimeout(close, 1200);
    }
    // Hiện mã vừa thêm để kiểm tra ngay
    $('capSearch').value = sym;
    $('hdrInfo').textContent = `${Object.keys(STATE.master).length} mã CK · vừa thêm ${sym}`;
    renderCaps(); recalcAll();
  };
  ['addSym','addName','addCap','addLimit','addR','addTs'].forEach(id =>
    $(id).addEventListener('keydown', e => { if (e.key === 'Enter') $('addSave').click(); }));
}

function wireImport() {
  const box = $('impModal'); if (!box) return;
  const open = () => { box.classList.add('open'); $('impText').value = ''; $('impInfo').textContent = ''; };
  const close = () => box.classList.remove('open');
  if ($('ovImport')) $('ovImport').onclick = open;
  $('impCancel').onclick = close;
  box.onclick = e => { if (e.target.id === 'impModal') close(); };
  $('impFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) {
      $('impInfo').innerHTML = '⚠️ File Excel (.xlsx) chưa đọc trực tiếp được — mở file rồi <b>bôi đen bảng, Ctrl+C và dán vào ô trên</b>, hoặc lưu thành .csv.';
      return;
    }
    $('impText').value = await f.text();
    $('impInfo').textContent = `Đã đọc file ${f.name}`;
  };
  $('impPreview').onclick = () => {
    const res = parseImport($('impText').value);
    if (res.error) { $('impInfo').innerHTML = `❌ ${res.error}`; return; }
    const got = Object.keys(res.cols).filter(k => k !== 'sym').join(', ') || '(chỉ có mã)';
    $('impInfo').innerHTML = `✅ Đọc được <b>${res.items.length}</b> mã · cột nhận diện: ${got}`
      + (res.unknown.length ? `<br>🆕 ${res.unknown.length} mã chưa có trong danh mục cũ: ${res.unknown.slice(0,15).join(', ')}${res.unknown.length>15?'…':''}` : '');
  };
  $('impApply').onclick = async () => {
    if (!isAdmin()) return;
    const res = parseImport($('impText').value);
    if (res.error) { $('impInfo').innerHTML = `❌ ${res.error}`; return; }
    if (!confirm(`Áp dụng ${res.items.length} mã vào danh mục?`)) return;
    const n = applyImport(res.items);
    $('impInfo').innerHTML = '⏳ Đang lưu lên server…';
    const r1 = n.nNew ? await saveMaster() : { ok: true };
    const r2 = (n.nR || n.nLim) ? await saveToServer('overrides', STATE.overrides, 'data: cap nhat ty le & room') : { ok: true };
    const r3 = n.nCap ? await saveToServer('caps', STATE.caps, 'data: cap nhat gia chan') : { ok: true };
    const bad = [r1, r2, r3].find(r => !r.ok);
    $('impInfo').innerHTML = bad
      ? `❌ Đã áp lên màn hình nhưng CHƯA lưu được: ${bad.msg}`
      : `✅ Xong: ${n.nNew} mã mới · ${n.nR} đổi tỷ lệ · ${n.nLim} đổi room · ${n.nCap} giá chặn — đã lưu lên server`;
    renderCaps(); recalcAll();
  };
}

function exportOverrides() {
  const blob = new Blob([JSON.stringify(STATE.overrides, null, 2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'overrides.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
// Hạn mức tối đa (TK & 1 mã) — cũng nằm trên server (docs/settings.json)
async function loadLimits() {
  const d = await loadJson('settings', 'settings.json');
  if (!d) return;
  if (d.maxLoan)  setNumVal($('pMaxLoan'),  d.maxLoan);
  if (d.maxStock) setNumVal($('pMaxStock'), d.maxStock);
}
async function saveLimits() {
  $('limitInfo').textContent = '⏳ Đang lưu…';
  const data = { maxLoan: getMaxLoan(), maxStock: getMaxStock() };
  const res  = await saveToServer('settings', data,
    `data: han muc TK ${(data.maxLoan/1e9)} ty / 1 ma ${(data.maxStock/1e9)} ty - tu web admin`);
  const el = $('limitInfo');
  el.textContent  = res.ok ? '✅ Đã lưu hạn mức lên server' : `❌ Chưa lưu được: ${res.msg}`;
  el.style.color  = res.ok ? '#2e7d32' : '#c0392b';
  setTimeout(() => { el.textContent = ''; }, 10000);
}
// Cập nhật các nhãn "90 tỷ" / "300 tỷ" trong ghi chú theo giá trị đang đặt
function refreshLimitLabels() {
  $$('.hm-acct').forEach(el  => el.textContent = fmtTy(getMaxLoan()));
  $$('.hm-stock').forEach(el => el.textContent = fmtTy(getMaxStock()));
}

// ╔════════════════ QUYỀN ADMIN ═══════════════════════════════╗
// Đăng nhập vừa mở khoá giao diện, vừa là chìa để ghi lên server:
// mật khẩu được gửi kèm mỗi lần lưu và Worker mới là nơi kiểm tra thật.
// (Phần hash dưới đây chỉ để khoá giao diện, không phải bảo mật.)
const ADMIN_HASH = '8c1ff3a8706fa117cd3c7f863895ea8e14849a0e317b6d634ac9420f1c08ca91';
const ADMIN_TTL  = 8 * 3600 * 1000;   // phiên đăng nhập 8 giờ

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function adminSession() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_ADMIN) || 'null');
    return (s && s.exp > Date.now()) ? s : null;
  } catch(_) { return null; }
}
function isAdmin() { return !!adminSession(); }
// Tài khoản gửi kèm khi ghi lên server (Worker kiểm tra lại)
function adminCred() {
  const s = adminSession();
  return s ? { u: s.u, p: s.p || '' } : null;
}
function applyAdminUI() {
  const on = isAdmin();
  $('adminBadge').style.display = on ? '' : 'none';
  $('btnAdmin').textContent = on ? '🚪 Thoát admin' : '🔒 Admin';
  $$('[data-admin]').forEach(el => { el.disabled = !on; });
  $$('.admin-only').forEach(el => { el.style.display = on ? '' : 'none'; });
  updateServerStatus();
  if (typeof renderCaps === 'function' && document.querySelector('.panel[data-panel="caps"]')?.classList.contains('active')) renderCaps();
}
async function doLogin() {
  const u = ($('admUser').value || '').trim();
  const p = $('admPass').value || '';
  const h = await sha256(`${u}:${p}`);
  if (h !== ADMIN_HASH) { $('admErr').textContent = '❌ Sai tên đăng nhập hoặc mật khẩu'; return; }
  // Giữ mật khẩu trong phiên để gửi kèm khi ghi lên server (Worker xác thực).
  localStorage.setItem(LS_ADMIN, JSON.stringify({u, p, exp: Date.now() + ADMIN_TTL}));
  $('admErr').textContent = '';
  $('admPass').value = '';
  $('loginModal').classList.remove('open');
  applyAdminUI();
}
function wireAdmin() {
  $('btnAdmin').onclick = () => {
    if (isAdmin()) { localStorage.removeItem(LS_ADMIN); applyAdminUI(); return; }
    $('admErr').textContent = '';
    $('loginModal').classList.add('open');
    setTimeout(() => $('admUser').focus(), 50);
  };
  $('admLogin').onclick  = doLogin;
  $('admCancel').onclick = () => $('loginModal').classList.remove('open');
  $('loginModal').onclick = e => { if (e.target.id === 'loginModal') $('loginModal').classList.remove('open'); };
  ['admUser','admPass'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); }));
  applyAdminUI();
}

// ── Giá tham chiếu hôm nay (đọc từ prices.json, cập nhật 1 lần/ngày) ─
async function loadPrices() {
  try {
    // Thử backend (server.py) trước, fallback file tĩnh trong cùng folder
    let d = null;
    try { const r = await fetch('/prices.json'); if (r.ok) d = await r.json(); } catch(_) {}
    if (!d) { const r = await fetch('prices.json'); if (r.ok) d = await r.json(); }
    if (!d) throw new Error('prices.json không tải được');
    for (const [sym, price] of Object.entries(d.prices || {})) {
      STATE.prices[sym] = { price, ref: price };
    }
    if ($('hdrInfo')) {
      const cur = $('hdrInfo').textContent;
      $('hdrInfo').textContent = `${cur} · Giá TC ${d.tradingDate || d.updated || '?'}`;
    }
  } catch(e) { console.warn('loadPrices', e); }
}

async function fetchPrice(sym) {
  if (!sym) return null;
  sym = sym.toUpperCase().trim();
  return STATE.prices[sym] || null;
}

// Tỷ lệ cho vay margin. Mã NGOÀI danh mục ký quỹ (không có trong master) → r = 0
// (không được vay, phải mua 100% bằng tiền/vốn tự có).
function getR(sym) {
  const s = (sym||'').toUpperCase();
  const o = STATE.overrides[s];                       // admin chỉnh tỷ lệ → ưu tiên
  if (o && o.r != null) return o.r;
  const m = STATE.master[s];
  return m ? m.r : 0;
}
// Tỷ lệ tài sản (ts) = TL tài sản SM của Excel — dùng để CHIẾT KHẤU giá trị CK khi
// định giá tài sản tính Rtt (PV). Khác với r (tỷ lệ cho vay).
// Mã NGOÀI danh mục ký quỹ → ts = 0 (không được tính làm tài sản đảm bảo).
function getTs(sym) {
  const s = (sym||'').toUpperCase();
  const o = STATE.overrides[s];                  // admin chỉnh ts (đổi nhóm CP) → ưu tiên
  if (o && o.ts != null) return o.ts;
  const m = STATE.master[s];
  if (!m) return 0;
  const t = (m.ts != null) ? m.ts : m.evalRatio;
  return (t != null) ? t : 0;
}
// Nhóm chất lượng CP (A/B/C/D/E) — chỉ để hiển thị, không vào công thức
function getClass(sym) {
  const s = (sym||'').toUpperCase();
  const o = STATE.overrides[s];
  if (o && o.class) return o.class;
  return STATE.master[s]?.class || '';
}
function getCapHigh(sym) {
  const s = (sym||'').toUpperCase();
  // Ưu tiên user override (caps.json/localStorage), fallback giá chặn từ PL1 (master.cap)
  const u = STATE.caps[s];
  if (u && u.high) return u.high;
  const m = STATE.master[s];
  return (m && m.cap) ? m.cap : null;
}
// Room (HM dư nợ tối đa) của 1 mã = min(room riêng của mã, trần 1 mã).
// Room riêng: admin chỉnh (overrides) → Phụ lục 1 (master.limit) → không có thì lấy luôn trần.
function getStockRoomRaw(sym) {
  const s = (sym||'').toUpperCase();
  const o = STATE.overrides[s];
  if (o && o.limit != null) return o.limit;
  const m = STATE.master[s];
  return (m && m.limit) ? m.limit : null;
}
function getStockLimit(sym) {
  const raw = getStockRoomRaw(sym);
  const ceil = getMaxStock();
  return (raw != null) ? Math.min(raw, ceil) : ceil;
}
// Hiện/ẩn dòng cảnh báo chạm Hạn mức tối đa 1 mã (limit).
// rowId/warnId: id dòng + ô text. capped: true nếu dư nợ đã bị kẹp. lim: trần. raw: dư nợ trước kẹp.
function showLimitWarn(rowId, warnId, capped, lim, raw, label) {
  const row = $(rowId), warn = $(warnId);
  if (!row || !warn) return;
  if (capped) {
    row.style.display = '';
    warn.textContent = `Trần ${fmtVND(lim)}${label ? ' – ' + label : ''} (lý thuyết ${fmtVND(raw)})`;
  } else {
    row.style.display = 'none';
    warn.textContent = '';
  }
}
// Giá đánh giá = MIN(giá TT, giá chặn trên). Nếu chặn null → dùng giá TT
function evalPrice(sym, marketPrice) {
  const cap = getCapHigh(sym);
  return cap ? Math.min(marketPrice, cap) : marketPrice;
}

// ╔════════════════ TAB 1: Rtt & Danh mục ════════════════════╗
function initHoldingsTable() {
  const tb = $('tblHoldings').querySelector('tbody');
  tb.innerHTML = '';
  for (let i = 0; i < 10; i++) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${i+1}</td>
      <td><input type="text" data-i="${i}" data-f="sym" placeholder=""></td>
      <td><input type="text" inputmode="numeric" data-num data-i="${i}" data-f="qty" value="0"></td>
      <td><input type="text" inputmode="numeric" data-num data-i="${i}" data-f="price" value="0"></td>
      <td class="calc" data-i="${i}" data-f="evalPrice">0</td>
      <td><input type="number" data-i="${i}" data-f="r" value="0.5" min="0" max="1" step="0.05"
          style="width:70px;text-align:right;background:#FFF9C4;color:#0d47a1;font-weight:600;
                 padding:4px 6px;border:1px solid #dbe3ec;border-radius:3px"
          title="T.lệ CTCK cho vay – tự gợi ý từ master list, có thể sửa"></td>
      <td class="calc" data-i="${i}" data-f="ts" style="text-align:center">—</td>
      <td class="calc" data-i="${i}" data-f="eff" style="text-align:center;font-weight:700">—</td>
      <td class="calc" data-i="${i}" data-f="mv">0</td>
      <td class="calc" data-i="${i}" data-f="dmax">0</td>
      <td class="calc" data-i="${i}" data-f="mr">0</td>
    `;
    tb.appendChild(tr);
  }
  STATE.holdings = Array.from({length:10}, () => ({sym:'', qty:0, price:0, r:0.5}));
  tb.addEventListener('input', onHoldingChange);
  tb.addEventListener('change', onHoldingBlur);
}
function onHoldingChange(e) {
  const t = e.target; if (!t.dataset) return;
  const i = +t.dataset.i, f = t.dataset.f;
  if (f === 'sym') {
    const sym = t.value.toUpperCase().trim();
    STATE.holdings[i].sym = sym;
    const rEl = document.querySelector(`input[data-i="${i}"][data-f="r"]`);
    if (rEl) { delete rEl.dataset.manualEdit; rEl.style.background = '#FFF9C4'; }
    // Auto-fill T.lệ Margin ngay khi mã khớp — lấy qua getR() để ăn theo
    // tỷ lệ admin đã chỉnh (overrides), không đọc thẳng master list.
    if (rEl && STATE.master[sym]) {
      const rNow = getR(sym);
      rEl.value = rNow;
      STATE.holdings[i].r = rNow;
    }
    // Auto-fill giá tham chiếu nếu đã có sẵn trong cache (prices.json)
    const cachedPx = STATE.prices[sym]?.price;
    if (cachedPx) {
      const priceEl = document.querySelector(`input[data-i="${i}"][data-f="price"]`);
      setNumVal(priceEl, cachedPx);
      STATE.holdings[i].price = cachedPx;
    }
  } else if (f === 'r') {
    STATE.holdings[i].r = +t.value || 0;
    // Đánh dấu đã sửa tay → đổi màu cam nhạt
    t.dataset.manualEdit = '1';
    t.style.background = '#FFE0B2';
  } else if (f === 'qty' || f === 'price') {
    STATE.holdings[i][f] = parseNum(t.value);
  } else {
    STATE.holdings[i][f] = +t.value || 0;
  }
  recalcAll();
}
async function onHoldingBlur(e) {
  const t = e.target; if (!t.dataset) return;
  if (t.dataset.f !== 'sym') return;
  const sym = t.value.toUpperCase().trim();
  if (!sym) return;
  const i = +t.dataset.i;
  // Fill giá tham chiếu (luôn ghi đè khi user vừa gõ mã, kể cả khi prices đã prefetch)
  const p = await fetchPrice(sym);
  if (p) {
    const inputPrice = document.querySelector(`input[data-i="${i}"][data-f="price"]`);
    setNumVal(inputPrice, p.price);
    STATE.holdings[i].price = p.price;
  }
  // Gợi ý T.lệ margin (qua getR → ưu tiên tỷ lệ admin chỉnh).
  // Mã NGOÀI danh mục ký quỹ → gợi ý 0% (không vay).
  const rEl = document.querySelector(`input[data-i="${i}"][data-f="r"]`);
  if (rEl && !rEl.dataset.manualEdit) {
    const suggested = getR(sym);   // mã lạ → 0
    rEl.value = suggested;
    STATE.holdings[i].r = suggested;
  }
  recalcAll();
}

// Admin đổi tỷ lệ 1 mã → cập nhật luôn các dòng danh mục đang giữ mã đó
// (trừ dòng người dùng đã tự sửa tay tỷ lệ).
function syncHoldingRates(sym) {
  const s = (sym || '').toUpperCase();
  const rNow = getR(s);
  for (let i = 0; i < STATE.holdings.length; i++) {
    if ((STATE.holdings[i].sym || '').toUpperCase() !== s) continue;
    const el = document.querySelector(`input[data-i="${i}"][data-f="r"]`);
    if (el && el.dataset.manualEdit) continue;
    if (el) el.value = rNow;
    STATE.holdings[i].r = rNow;
  }
}

function recalcHoldings() {
  let totMV = 0, totPV = 0, totDmax = 0, totMR = 0, totMRpv = 0;
  for (let i = 0; i < 10; i++) {
    const h = STATE.holdings[i];
    const r = h.r ?? getR(h.sym);
    const ts = getTs(h.sym);                       // tỷ lệ tài sản (chiết khấu định giá)
    const pEval = evalPrice(h.sym, h.price);
    const mv = h.qty * pEval;                       // giá trị thị trường (100%)
    const pv = mv * ts;                             // giá trị tài sản đã chiết khấu (PV — Excel)
    const lim = getStockLimit(h.sym);
    // QUY TẮC CHO VAY (chốt 2026-09-17): tỷ lệ cho vay r áp lên giá trị TSĐB ĐÃ chiết khấu
    //   theo ts, KHÔNG áp lên giá thị trường. Dư nợ max = GT × ts × r (NVL 80%×40% = 32% GT).
    const dmaxRaw = pv * r;
    const dmax = (lim != null) ? Math.min(dmaxRaw, lim) : dmaxRaw;
    // MR theo cơ sở chiết khấu (khớp Excel V42): ký quỹ yêu cầu = pv × (1 − r) per-stock.
    const mr = pv * (1 - r);
    totMRpv += mr;
    totMV += mv; totPV += pv; totDmax += dmax; totMR += mr;
    // Update cells
    // Hiện rõ ts và tỷ lệ vay THỰC trên GT thị trường (= ts × r) để không nhầm với T.lệ margin gốc.
    const hasSym = !!(h.sym || '').trim();
    document.querySelector(`td[data-i="${i}"][data-f="ts"]`).textContent  = hasSym ? (ts*100).toFixed(0) + '%' : '—';
    document.querySelector(`td[data-i="${i}"][data-f="eff"]`).textContent = hasSym ? (ts*r*100).toFixed(0) + '%' : '—';
    document.querySelector(`[data-i="${i}"][data-f="evalPrice"]`).textContent = fmtVND(pEval);
    document.querySelector(`[data-i="${i}"][data-f="mv"]`).textContent = fmtVND(mv);
    document.querySelector(`[data-i="${i}"][data-f="dmax"]`).textContent = fmtVND(dmax);
    document.querySelector(`[data-i="${i}"][data-f="mr"]`).textContent = fmtVND(mr);
  }
  $('totMV').textContent = fmtVND(totMV);
  $('totDmax').textContent = fmtVND(totDmax);
  $('totMR').textContent = fmtVND(totMR);
  return { totMV, totPV, totDmax, totMR, totMRpv };
}

function recalcAll() {
  // Cập nhật display phí + thuế bán
  if ($('pFsDisplay')) $('pFsDisplay').textContent = (getFs() * 100).toFixed(3) + '%';

  const { totMV, totPV, totDmax, totMRpv } = recalcHoldings();
  const cash = getNumVal('aCash');
  const debt = getNumVal('aDebt');
  const intt = getNumVal('aInt');
  const D = debt + intt;
  $('aTotalDebt').textContent = fmtVND(D);

  // ── MÔ HÌNH CMRp (khớp Excel "File tính sức mua - OCBS 1", ô D24) ──────────
  //   PV  = Σ KL × giá đánh giá × ts   (giá trị tài sản đã CHIẾT KHẤU theo tỷ lệ tài sản)
  //   Vasset (Excel EB) = PV + tiền    → đây là "Tổng tài sản V" hiển thị & cơ sở tính Rtt
  //   AB (Excel)        = PV + tiền − D  (vốn chủ trên cơ sở chiết khấu)
  //   CMRp (Rtt)        = (PV + tiền − D) / (PV + max(tiền − D, 0))
  // Tiền KHÔNG bị chiết khấu; khi tiền < nợ, phần tiền bị trừ khỏi mẫu số → khớp ô D24.
  const PV     = totPV;                       // tổng giá trị tài sản tạm tính (Excel D9)
  const Vasset = PV + cash;                   // tổng tài sản trên cơ sở chiết khấu (Excel EB)
  const AB     = PV + cash - D;               // vốn chủ chiết khấu (Excel AB / EE gốc)
  const cmrpDen = PV + Math.max(cash - D, 0); // mẫu số CMRp đặc biệt
  const rtt    = cmrpDen > 0 ? (PV + cash - D) / cmrpDen : 0;

  // V (giá trị THỊ TRƯỜNG) — giữ cho các phép bán/nộp tiền (tài sản bán theo giá TT).
  const Vmkt = totMV + cash;
  const V = Vasset;                           // "Tổng tài sản V" hiển thị theo cơ sở chiết khấu
  const E = AB;                               // "Vốn chủ E" = AB
  STATE.account = { V, Vmkt, PV, D, E, AB, rtt, cash, totMV, totPV, totDmax, totMRpv };
  const room = totDmax - D;

  // Tab 1 outputs
  $('rVcp').textContent = fmtVND(PV);         // Giá trị danh mục CP = PV (đã chiết khấu)
  $('rM').textContent = fmtVND(cash);
  $('rV').textContent = fmtVND(V);
  $('rD').textContent = fmtVND(D);
  $('rE').textContent = fmtVND(E);
  $('rRtt').textContent = fmtPct(rtt);
  // Dư ký quỹ (EE) = AB − MR, với MR = Σ pv×(1−r) (ký quỹ yêu cầu từng mã — Excel V42/D15).
  //   Cùng cơ sở với sức mua Tab 3: hết EE là hết vay thêm. Mã r=50% → trùng mốc Rtt 50%.
  if ($('rEE')) $('rEE').textContent = fmtVND(Math.max(0, AB - totMRpv));

  const loanRoom = getMaxLoan() - D;
  if ($('rLoanRoom')) {
    const el = $('rLoanRoom');
    el.textContent = fmtVND(loanRoom);
    el.style.color = loanRoom < 0 ? '#c0392b' : '';
    el.style.fontWeight = loanRoom < 0 ? '700' : '';
  }

  const cm = +$('pCall').value || 0.35;
  const fs = +$('pForce').value || 0.30;
  const stEl = $('rStatus');
  let needAlert = false, alertClass = '';
  if (V === 0) { stEl.textContent = '— (nhập danh mục để bắt đầu)'; stEl.className = 'status'; }
  else if (rtt >= 0.5)     { stEl.textContent = '✅ AN TOÀN (Rtt ≥ 50%)';                                stEl.className = 'status safe'; }
  else if (rtt >= cm)      { stEl.textContent = `⚠️ CẢNH BÁO (${(cm*100)|0}% ≤ Rtt < 50%)`;             stEl.className = 'status watch'; }
  else if (rtt >= fs)      { stEl.textContent = `🔴 CALL MARGIN (${(fs*100)|0}% ≤ Rtt < ${(cm*100)|0}%)`; stEl.className = 'status call'; needAlert = true; alertClass = 'call'; }
  else                     { stEl.textContent = `🚨 FORCE SELL (Rtt < ${(fs*100)|0}%)`;                  stEl.className = 'status force'; needAlert = true; alertClass = 'force'; }

  // Nộp tiền / bán CP để đạt Rtt mục tiêu (theo CMRp + chiết khấu ts).
  //   Nộp C: Rtt mới = (PV+cash+C−D)/(PV+max(cash+C−D,0)). Còn vay (cash+C<D) → mẫu=PV.
  //          C = D − PV×(1−t) − cash.
  //   Bán S (giá thị trường): PV↓ S×tsAvg, nợ↓ S×(1−fsSell), phí mất S×fsSell.
  //          Rtt = (PV−S·ts + 0 − (D−S(1−φ))) / (PV−S·ts)  → S = (D−PV(1−t))/(1−φ−ts+t·ts).
  const tsAvg  = totMV > 0 ? PV / totMV : 1;     // tỷ lệ tài sản bình quân danh mục CP
  const fsSell = getFs();                        // phí + thuế khi bán
  const depFor = t => Math.max(0, D - PV * (1 - t) - cash);
  const sellFor = t => {
    const den = 1 - fsSell - tsAvg + t * tsAvg;
    return den > 1e-9 ? Math.max(0, (D - PV * (1 - t)) / den) : 0;
  };

  // Alert panel
  const panel = $('alertPanel');
  if (needAlert && V > 0 && D > 0) {
    const c50 = depFor(0.5);
    const c35 = depFor(cm);                      // về ngưỡng Call hiện hành (mặc định 35%)
    const s50 = sellFor(0.5);
    const s35 = sellFor(cm);
    $('alertTitle').textContent = alertClass === 'force'
      ? `🚨 FORCE SELL – Rtt hiện tại ${fmtPct(rtt)} – Cần xử lý NGAY`
      : `🔴 CALL MARGIN – Rtt hiện tại ${fmtPct(rtt)} – Cần bổ sung tài sản`;
    $('alertBox').className = `alert-box ${alertClass}`;
    $('aC50').textContent = fmtVND(c50) + ' đ';
    $('aC35').textContent = fmtVND(c35) + ' đ';
    $('aS50').textContent = fmtVND(s50) + ' đ';
    $('aS35').textContent = fmtVND(s35) + ' đ';
    panel.style.display = 'block';
  } else {
    panel.style.display = 'none';
  }

  // Tab 2 propagate — nộp tiền & bán CP theo CMRp (dùng depFor/sellFor ở trên).
  $('vV').textContent = fmtVND(V); $('vD').textContent = fmtVND(D);
  $('vE').textContent = fmtVND(E); $('vRtt').textContent = fmtPct(rtt);
  // Rtt sau nộp C (CMRp): cash'=cash+C; còn vay → mẫu=PV.
  const rttAfterDep  = C => { const den = PV + Math.max(cash + C - D, 0); return den>0 ? (PV+cash+C-D)/den : 0; };
  // Rtt sau bán S (CMRp): PV↓S·tsAvg, nợ↓S·(1−fsSell), tiền dư nếu trả hết nợ.
  const rttAfterSell = S => {
    const PVa = Math.max(0, PV - S*tsAvg), recv = S*(1-fsSell);
    const Da = Math.max(0, D - recv), ca = Math.max(0, cash + recv - (D - Da));
    const den = PVa + Math.max(ca - Da, 0); return den>0 ? (PVa+ca-Da)/den : 0;
  };
  const d50 = depFor(0.5), d35 = depFor(0.35);
  $('d50').textContent = fmtVND(d50);
  $('d35').textContent = fmtVND(d35);
  $('d50r').textContent = fmtPct(d50>0 ? rttAfterDep(d50) : rtt);
  $('d35r').textContent = fmtPct(d35>0 ? rttAfterDep(d35) : rtt);
  const s35 = sellFor(0.35), s50 = sellFor(0.5);
  $('s35').textContent = fmtVND(s35);
  $('s50').textContent = fmtVND(s50);
  $('s35r').textContent = fmtPct(s35>0 ? rttAfterSell(s35) : rtt);
  $('s50r').textContent = fmtPct(s50>0 ? rttAfterSell(s50) : rtt);

  // Tab 3 propagate
  $('bV').textContent = fmtVND(V); $('bD').textContent = fmtVND(D);
  $('bRtt').textContent = fmtPct(rtt); $('bDmax').textContent = fmtVND(E);
  // EE (dư ký quỹ) = vốn chủ còn lại trên ký quỹ yêu cầu = AB − Σ pv×(1−r) (≥0).
  if ($('bEE')) $('bEE').textContent = fmtVND(Math.max(0, AB - totMRpv));
  $('bRoom').textContent = fmtVND(getMaxLoan() - D); $('bM').textContent = fmtVND(cash);

  recalcBuy(V, D, room, cash);
  recalcDeals();
  renderSellTable();
  // Tab Chuyển DM A→B cũng dùng ts/tỷ lệ → tính lại luôn cho đồng bộ
  try { recalcTransfer(); } catch(_) {}
}

// ── Tab 3 buy section ──────────────────────────────────────
async function onBuySymBlur() {
  const sym = $('bSym').value.toUpperCase().trim();
  if (sym) {
    const p = await fetchPrice(sym);
    if (p) { setNumVal($('bPrice'), p.price); $('bPriceNote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`; }
  }
  recalcAll();
}
function recalcBuy(V, D, room, cash) {
  const sym   = $('bSym').value.toUpperCase().trim();
  const price = getNumVal('bPrice');
  const r     = getR(sym);
  const fb    = getFb();

  { const tsB = getTs(sym);   // hiện cả tỷ lệ vay thực = ts × r khi mã có ts < 100%
    $('bR').textContent = (r*100).toFixed(0) + '%'
      + (r > 0 && tsB < 1 ? ` × ts ${(tsB*100).toFixed(0)}% = vay thực ${(tsB*r*100).toFixed(0)}% GT` : ''); }

  // ── CÔNG THỨC SỨC MUA OCBS (File tính sức mua - OCBS 1) ───────────────────
  //   Mua bằng tài sản đảm bảo: chi tiền = GT lệnh + phí (GT×fb); nợ tăng = chi − tiền mặt.
  //   Phí giao dịch trả bằng tiền/vốn, KHÔNG thành tài sản → giảm vốn chủ.
  //   Sức mua = GT lệnh tối đa giữ Rtt (CMRp) ≥ mức ký quỹ duy trì MMR (50%).
  //   Giải Rtt = MMR với PV' = PV + GT×ts, D' = D + GT(1+fb) − cash:
  //     GT_max = (D − cash − PV×(1−MMR)) / (ts×(1−MMR) − (1+fb))
  //   (mẫu số luôn âm → GT dương). Đây là ràng buộc X (Rtt ≥ 50%).
  //   RÀNG BUỘC B (dư ký quỹ, chốt 2026-09-17): mã mua chỉ vay được GT×ts×r (NVL = 32% GT),
  //     nên ký quỹ YC tăng GT×ts×(1−r). Giải EE' = 0:
  //     GT_max = (PV + cash − D − MR) / (1 + fb − ts×r)
  //   Sức mua = min(X, B) — khớp Excel A = min(X, B). Mã ts=100%, r=50% → X = B, Rtt về đúng 50%;
  //   mã ts<100% hoặc r<50% → B chặt hơn, Rtt sau mua > 50%.
  //   Tách hiển thị: phần từ dư ký quỹ (cash=0) và phần tăng thêm nhờ tiền mặt.
  const lim       = getStockLimit(sym);                 // HM 1 mã (null nếu không có)
  const acctRoom  = Math.max(0, getMaxLoan() - D);      // hạn mức nợ còn lại toàn TK
  const acc       = STATE.account || {};
  const PV        = (acc.PV != null) ? acc.PV : (V - cash);  // tài sản chiết khấu (Excel D9)
  const MR        = (acc.totMRpv != null) ? acc.totMRpv : PV * 0.5;  // ký quỹ YC danh mục (Excel V42)
  const AB        = V - D;                              // vốn chủ chiết khấu = Vasset − D
  const CCR       = r;                                  // tỷ lệ cho vay = tỷ lệ margin của mã mua
  const MMR       = 0.5;                                // ký quỹ duy trì
  const tsBuyR    = getTs(sym);                         // tỷ lệ tài sản của mã mua (chiết khấu PV)
  const EE        = AB - MR;                            // dư ký quỹ (Excel D15 = AB − MR)

  // Mã NGOÀI danh mục ký quỹ (r=0): KHÔNG vay được → mua 100% bằng tiền mặt.
  //   Sức mua từ vốn chủ/ký quỹ = 0; chỉ mua được = cash/(1+phí). Nợ không tăng.
  let bpEquity, bpBeforeLimit, bpCashAdd, bpByLoan, bpStock, bpAcct, loanCap;
  if (r <= 0) {
    bpEquity = 0;                                       // không đòn bẩy
    bpBeforeLimit = cash / (1 + fb);                    // mua hết bằng tiền (trừ phí)
    bpCashAdd = bpBeforeLimit;
    loanCap = 0;
    bpByLoan = Infinity;                                // không phát sinh nợ → không bị HM nợ chặn
    bpStock = Infinity; bpAcct = Infinity;
  } else {
    // GT lệnh tối đa giữ Rtt ≥ MMR, ĐÃ TÍNH phí giao dịch. denom < 0 → GT ≥ 0.
    const denomGT = tsBuyR * (1 - MMR) - (1 + fb);
    const bpX = c => denomGT < -1e-12 ? Math.max(0, (D - c - PV * (1 - MMR)) / denomGT) : 0;
    // Ràng buộc dư ký quỹ: vay tối đa của mã mua = GT × ts × r → vốn tự có cần = GT×(1+fb−ts×r).
    const denomEE = 1 + fb - tsBuyR * r;
    const bpB = c => denomEE > 1e-12 ? Math.max(0, (PV + c - D - MR) / denomEE) : 0;
    const bpFor = c => Math.min(bpX(c), bpB(c));
    bpEquity = bpFor(0);                                // sức mua khi chỉ dùng dư ký quỹ (cash=0)
    bpBeforeLimit = bpFor(cash);                        // sức mua có tính tiền mặt
    bpCashAdd = Math.max(0, bpBeforeLimit - bpEquity);  // phần tăng thêm nhờ tiền mặt
    // Kẹp hạn mức dư nợ: nợ phát sinh = GT − cash ≤ min(HM 1 mã, HM tài khoản).
    loanCap  = (lim != null) ? Math.min(acctRoom, lim) : acctRoom;
    bpByLoan = loanCap + cash;                          // GT tối đa để nợ ≤ loanCap
    bpStock  = (lim != null) ? lim + cash : Infinity;
    bpAcct   = acctRoom + cash;
  }

  const bpTotal = Math.max(0, Math.min(bpBeforeLimit, bpByLoan));
  const bpLoan  = bpEquity;                             // alias hiển thị "sức mua từ dư ký quỹ"

  const qtyMax = price > 0 ? Math.floor(bpTotal / price / 100) * 100 : 0;
  const gtMax  = qtyMax * price;                        // giá trị lệnh mua tối đa
  const fee    = gtMax * fb;                            // phí giao dịch mua
  // Chi tiền = GT lệnh + phí. Nợ tăng = chi − tiền mặt khách bỏ ra (tiền mặt=0 → vay cả GT+phí).
  const spendMax    = gtMax + fee;
  const cashUsedMax = Math.min(cash, spendMax);
  const loan        = spendMax - cashUsedMax;           // dư nợ phát sinh thực tế (gồm phí nếu phải vay)

  // Yếu tố đang chặn KL = ràng buộc có GT lệnh nhỏ nhất.
  const constraints = [
    { v: bpBeforeLimit, name: 'Dư ký quỹ (EE) + tiền mặt' },
    { v: bpStock,       name: 'HM 1 mã (Phụ lục 1)' },
    { v: bpAcct,        name: `HM tài khoản (${fmtTy(getMaxLoan())})` },
  ].sort((a, b) => a.v - b.v);
  const boundBy = isFinite(constraints[0].v) ? constraints[0].name : '—';

  // Cảnh báo khi HM 1 mã là ràng buộc chặt hơn HM tài khoản
  showLimitWarn('bLimitRow', 'bLimitWarn', lim != null && lim < acctRoom, lim, acctRoom);
  $('bBpRoom').textContent  = isFinite(bpLoan) ? fmtVND(bpLoan) : '—';
  $('bBpCash').textContent  = isFinite(bpCashAdd) ? fmtVND(bpCashAdd) : '—';
  $('bBpTotal').textContent = fmtVND(bpTotal);
  $('bQtyMax').textContent  = fmtNum(qtyMax);
  $('bFee').textContent     = fmtVND(fee);
  $('bLoan').textContent    = fmtVND(loan);
  // Rtt sau khi mua (theo CMRp): PV tăng giá trị CK mới đã chiết khấu (gtMax×ts);
  // tiền mặt giảm phần đã dùng; nợ tăng loan. Mua hết sức mua → Rtt chạm 50% (mức ký quỹ tối thiểu).
  const PVafter   = PV + gtMax * tsBuyR;
  const cashAfter = cash - cashUsedMax;
  const Dafter    = D + loan;
  const denAfter  = PVafter + Math.max(cashAfter - Dafter, 0);
  $('bRttAfter').textContent = denAfter > 0
    ? fmtPct((PVafter + cashAfter - Dafter) / denAfter)
    : '—';
  if ($('bBoundBy')) $('bBoundBy').textContent = qtyMax > 0 ? boundBy : '—';

  // Ghi chú ngưỡng Rtt: mua bằng tài sản đảm bảo (vay phần thiếu) → Rtt giảm dần về
  // mức ký quỹ duy trì 50% (MMR). Mã r=0 không vay được → mua bằng tiền, Rtt không tụt.
  if ($('bRttFloorNote')) {
    const loanPct = tsBuyR * r;                    // tỷ lệ vay thực trên GT mua = ts × r
    $('bRttFloorNote').textContent = r <= 0
      ? `mã ngoài danh mục ký quỹ (T.lệ 0%) → mua 100% bằng tiền, không vay`
      : (loanPct < tsBuyR * MMR - 1e-9
          ? `mã này chỉ vay ${(loanPct*100).toFixed(0)}% GT (ts ${(tsBuyR*100).toFixed(0)}% × T.lệ ${(r*100).toFixed(0)}%) → mua hết sức mua Rtt vẫn trên 50%`
          : `mua hết sức mua → Rtt về mức ký quỹ tối thiểu 50%`);
  }

  // ── Mục II mở rộng: KL người dùng tự chọn ──────────────────
  const qC = getNumVal('bQtyChoose');
  const qChosen = qC > 0 ? qC : qtyMax;          // 0 = dùng KL tối đa
  const valC  = qChosen * price;
  const feeC  = valC * fb;
  // Chi tiền = GT + phí; nợ thực tăng = chi − tiền mặt bỏ ra (tiền mặt=0 → vay cả GT+phí).
  const spendC = valC + feeC;
  const cashUsedC = Math.min(cash, spendC);
  const loanC = spendC - cashUsedC;              // dư nợ phát sinh thực tế (gồm phí nếu phải vay)
  const eqC   = valC * (1 - tsBuyR * r) + feeC;  // vốn tự có CẦN: vay tối đa GT×ts×r, còn lại + phí tự bỏ
  const eqAvail = Math.max(0, EE);               // vốn chủ KHẢ DỤNG = dư ký quỹ EE (AB đã gồm tiền mặt)
  $('bcVal').textContent    = fmtVND(valC);
  $('bcFee').textContent    = fmtVND(feeC);
  $('bcLoan').textContent   = fmtVND(loanC);
  $('bcEquity').textContent = fmtVND(eqC);
  $('bcEquityAvail').textContent = fmtVND(eqAvail);

  // (1) KIỂM TRA SỨC MUA: vốn tự có cần ≤ vốn chủ khả dụng (EE + tiền)?
  //     Đây là lý do thật khiến "mua 14.798 tỷ" là SAI khi chỉ còn 4.525 tỷ vốn chủ.
  const bpEl    = $('bcBpChk');
  const shortBp = eqC - eqAvail;                 // thiếu bao nhiêu vốn chủ
  if (qChosen > 0 && shortBp > 1) {
    bpEl.textContent = `❌ Vượt sức mua — thiếu ${fmtVND(shortBp)} đ vốn chủ/tiền`;
    bpEl.style.color = '#c0392b';
  } else if (qChosen > 0) {
    bpEl.textContent = `✅ Đủ vốn chủ (dư ${fmtVND(eqAvail - eqC)} đ)`;
    bpEl.style.color = '#2e7d32';
  } else {
    bpEl.textContent = '—';
    bpEl.style.color = '';
  }

  // (2) Kiểm tra hạn mức NỢ: HM 1 mã hoặc HM tài khoản.
  const overStock = lim != null && loanC > lim + 1;
  const overAcct  = (D + loanC) > getMaxLoan() + 1;
  const rcEl = $('bcRoomChk');
  if (overStock && overAcct) {
    rcEl.textContent = `❌ Vượt cả HM 1 mã & HM tài khoản (${fmtTy(getMaxLoan())})`;
  } else if (overStock) {
    rcEl.textContent = `❌ Vượt HM 1 mã ${fmtVND(loanC - lim)} đ`;
  } else if (overAcct) {
    rcEl.textContent = `❌ Vượt HM tài khoản (${fmtTy(getMaxLoan())}) ${fmtVND((D + loanC) - getMaxLoan())} đ`;
  } else {
    rcEl.textContent = '✅ Trong hạn mức nợ';
  }
  rcEl.style.color = (overStock || overAcct) ? '#c0392b' : '#2e7d32';

  // Rtt sau khi mua KL tự chọn (theo CMRp): nợ tăng = loanC (GT lệnh − tiền mặt dùng);
  // PV tăng giá trị CK mới đã chiết khấu (valC×ts).
  const PVc   = PV + valC * tsBuyR;
  const cashC = cash - cashUsedC;
  const Dc    = D + loanC;
  const denC  = PVc + Math.max(cashC - Dc, 0);
  $('bcRtt').textContent = (qChosen > 0 && denC > 0)
    ? fmtPct((PVc + cashC - Dc) / denC) : '—';
  if ($('bcRttFloorNote')) {
    $('bcRttFloorNote').textContent = (qChosen > 0 && r > 0)
      ? (tsBuyR * r < tsBuyR * MMR - 1e-9
          ? `mã vay tối đa ${(tsBuyR*r*100).toFixed(0)}% GT → mua đúng sức mua Rtt vẫn trên 50%`
          : `mua đúng sức mua → Rtt về 50% (mức ký quỹ tối thiểu)`)
      : '';
  }

  // Section III: KL mong muốn
  const qtyWant = +$('bQtyWant').value || 0;
  const valWant = qtyWant * price * (1 + fb);      // chi tiền = GT + phí
  const loanWant= qtyWant * price * tsBuyR * r;    // CTCK cho vay tối đa = GT × ts × r
  const eqWant  = valWant - loanWant;              // phần còn lại (gồm phí) khách tự có
  const deposit = Math.max(0, eqWant - cash);
  $('bValWant').textContent  = fmtVND(valWant);
  $('bEqWant').textContent   = fmtVND(eqWant);
  $('bLoanWant').textContent = fmtVND(loanWant);
  const wantOverStock = lim != null && loanWant > lim + 1;
  const wantOverAcct  = (D + loanWant) > getMaxLoan() + 1;
  $('bRoomCheck').textContent = (!wantOverStock && !wantOverAcct)
    ? '✅ Trong hạn mức'
    : (wantOverStock ? '❌ Vượt HM 1 mã' : `❌ Vượt HM tài khoản (${fmtTy(getMaxLoan())})`);
  $('bDeposit').textContent  = fmtVND(deposit);

  // Section IV: CẢ DANH MỤC giảm bao nhiêu % thì Call/Force?
  //   Cơ sở = danh mục Tab 1 (PV, cash, D). Nếu Tab 3 có mã mua thêm (qChosen>0) → ghép vào:
  //     PV' = PV + valC·ts (tài sản mới chiết khấu); D' = D + loanC (vay nếu hết tiền);
  //     cash' = cash − cashUsedC (tiền tự bỏ ra mua).
  //   Toàn bộ giá CP nhân hệ số x (PV tuyến tính theo giá). Rtt = (x·PV' + cash' − D')/(x·PV' + max(cash'−D',0)).
  //   Giải Rtt = T (cash' < D' mới có nợ ròng): x = (D' − cash') / (PV'·(1 − T)). % giảm = 1 − x.
  const note = $('bThreshNote');
  const hasBuy = qChosen > 0 && price > 0;
  const PVt   = PV   + (hasBuy ? valC * tsBuyR : 0);   // PV danh mục (ghép mã mua thêm nếu có)
  const casht = cash - (hasBuy ? cashUsedC : 0);       // tiền mặt còn lại
  const Dt    = D    + (hasBuy ? loanC : 0);           // dư nợ tổng
  const cmCall = +$('pCall').value || 0.35;            // ngưỡng Call (mặc định 35%)
  const fsForce= +$('pForce').value || 0.30;           // ngưỡng Force (mặc định 30%)
  // x = tỷ lệ giá CP còn lại để Rtt chạm ngưỡng T (≤1 mới có nghĩa: cần giá GIẢM).
  const dropFor = T => {
    if (PVt <= 0) return null;                 // không có CP để giảm
    if (casht >= Dt) return Infinity;          // không vay ròng → không bao giờ Call
    const x = (Dt - casht) / (PVt * (1 - T));
    if (x >= 1) return Infinity;               // đã cần giá tăng mới tới ngưỡng → an toàn
    return 1 - Math.max(0, x);                 // % giảm danh mục CP
  };
  const dCall = dropFor(cmCall), dForce = dropFor(fsForce);
  const SAFE = '✅ Không bao giờ Call';
  const fmtDrop = d => d == null ? '—' : (d === Infinity ? SAFE : fmtPct(d));
  $('bPCall').textContent  = fmtDrop(dCall);
  $('bPForce').textContent = fmtDrop(dForce);
  // Giá CỤ THỂ từng mã ở mức Call/Force: mỗi mã giảm cùng tỷ lệ → giá = giá hiện tại × (1 − % giảm).
  //   Danh sách mã = các dòng danh mục Tab 1 (có giá) + mã ghép mua thêm (nếu có), gộp trùng theo mã.
  const pxStocks = new Map();
  for (const h of STATE.holdings) {
    const s = (h.sym || '').toUpperCase();
    if (s && h.qty > 0 && h.price > 0) pxStocks.set(s, h.price);
  }
  if (hasBuy && sym && price > 0) pxStocks.set(sym.toUpperCase(), price);   // mã mua thêm
  // Khi % giảm = Infinity (không bao giờ Call) hoặc không có CP → không có giá để hiển thị.
  const fmtPxList = d => {
    if (d == null || d === Infinity || pxStocks.size === 0) return '—';
    const x = 1 - d;                                                       // tỷ lệ giá còn lại
    return Array.from(pxStocks, ([s, p]) => `${s} ${fmtVND(p * x)}`).join(' · ');
  };
  $('bPxCall').textContent  = fmtPxList(dCall);
  $('bPxForce').textContent = fmtPxList(dForce);
  // 2 dòng "% giảm" cũ dùng để hiển thị Rtt hiện tại của danh mục (đã ghép) cho dễ đối chiếu.
  const denNow = PVt + Math.max(casht - Dt, 0);
  const rttNow = denNow > 0 ? (PVt + casht - Dt) / denNow : null;
  $('bDCall').textContent  = rttNow != null ? fmtPct(rttNow) : '—';
  $('bDForce').textContent = hasBuy ? 'có ghép mã mua thêm' : 'danh mục hiện tại';
  if (note) {
    note.style.display = '';
    note.innerHTML = hasBuy
      ? `Đã ghép <b>${sym || 'mã mua thêm'}</b> (KL ${fmtNum(qChosen)}) vào danh mục. Toàn bộ cổ phiếu giảm tới mức trên thì Rtt chạm Call/Force. Tiền vay thêm ${fmtVND(loanC)} đã tính vào nợ.`
      : `Xét <b>danh mục hiện tại</b> (Tab 1). Toàn bộ cổ phiếu cùng giảm bao nhiêu % thì Rtt chạm Call/Force. Nhập mã ở mục II để mô phỏng ghép mã mua thêm.`;
  }
}

// ── Tab 4: 3 Deals ─────────────────────────────────────────
async function onDealSymBlur(e) {
  const id = e.target.id;
  const sym = e.target.value.toUpperCase().trim();
  if (!sym) return;
  const p = await fetchPrice(sym);
  if (!p) return;
  // Mã B (mã giao dịch của Deal 1/2): chỉ fill giá B, không đụng r của mã A lưu ký.
  if (id === 'd1SymB' || id === 'd2SymB') {
    const pbId = id === 'd1SymB' ? 'd1PB' : 'd2PB';
    const noteId = id === 'd1SymB' ? 'd1PBnote' : 'd2PBnote';
    setNumVal($(pbId), p.price);
    $(noteId).textContent = `Giá tham chiếu: ${fmtVND(p.price)}`;
    recalcDeals();
    return;
  }
  if (id === 'd1Sym') { setNumVal($('d1P'), p.price); $('d1Pnote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`; }
  if (id === 'd2Sym') { setNumVal($('d2P'), p.price); $('d2Pnote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`; }
  if (id === 'd3Sym') { setNumVal($('d3P'), p.price); $('d3Pnote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`; }
  if (id === 'd4Sym') {
    setNumVal($('d4P'), p.price);
    setNumVal($('d4Pbuy'), p.price);
    $('d4Pnote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`;
  }
  // Auto-fill r from master
  const r = getR(sym);
  $('dR').value = r;
  recalcDeals();
}

function recalcDeals() {
  const r    = +$('dR').value   || 0.5;
  const Rtt  = +$('dRtt').value || 0.5;
  const fb   = getFb();
  const fs   = getFs();
  const rp   = Math.min(r, 1 - Rtt);

  // Tỷ lệ cho vay HIỆU DỤNG theo mã (trên GT thị trường): rp_eff = ts × min(r, 1−Rtt).
  //   Chốt 2026-09-17: r áp lên giá trị ĐÃ chiết khấu PV = V×ts → dư nợ tối đa = PV×r = V×ts×r
  //   (NVL: 80%×40% = 32%). Đồng thời giữ Rtt mục tiêu: dư nợ ≤ PV×(1−Rtt).
  const rpEff = sym => {
    const rr = (sym && STATE.master[sym.toUpperCase()]) ? getR(sym) : r;
    const ts = (sym && STATE.master[sym.toUpperCase()]) ? getTs(sym) : 1;
    return ts * Math.min(rr, 1 - Rtt);
  };
  // Hiển thị r' CHUNG kèm r' THỰC TẾ của từng mã đang dùng trong 4 deal —
  // vì mã có ts < 1 sẽ bị chặn thấp hơn r' chung, nhìn nhầm rất dễ tính sai.
  const dealSyms = [...new Set(['d1Sym','d2Sym','d3Sym','d4Sym']
    .map(id => ($(id)?.value || '').toUpperCase().trim()).filter(x => x && STATE.master[x]))];
  $('dRp').textContent = (rp*100).toFixed(2) + '%'
    + (dealSyms.length ? ' · ' + dealSyms.map(x => `${x} ${(rpEff(x)*100).toFixed(0)}%`).join(' · ') : '');

  // Phí ứng tiền (lãi ứng trước %/năm × số ngày T+ / 360) — lãi ứng lấy từ THAM SỐ OCBS
  const adv     = getAdvRate();                            // lãi ứng trước (tỷ lệ/năm)
  const advDays = (+$('dAdvDays')?.value || 0);            // số ngày chờ tiền bán về
  const pctAdv  = adv * advDays / 360;                     // tỷ lệ phí ứng theo kỳ

  // Hạn mức áp cho mỗi deal = min(room 1 mã, hạn mức dư nợ toàn tài khoản).
  // Trước đây chỉ kẹp room 1 mã nên deal có thể vượt HM tài khoản mà không báo.
  const dealLimit = sym => Math.min(getStockLimit(sym), getMaxLoan());
  const limLabel  = sym => (getStockLimit(sym) <= getMaxLoan()
    ? `HM 1 mã ${fmtTy(getStockLimit(sym))}` : `HM tài khoản ${fmtTy(getMaxLoan())}`);

  // Deal 1 — chuỗi 4 bước: lưu ký A → mua B → bán B → ứng tiền bán B chờ về để rút.
  //   ① Sức mua sinh từ A = dư nợ tối đa debt1 = V_A·rp1 (kẹp theo hạn mức mã A).
  //   ② Mua cp B: KL_B tự tính = floor(sức mua / giá_B / 100)·100 (mua tối đa bằng sức mua).
  //                GT mua B = KL_B·giá_B → phí mua = GT·fb.
  //   ③ B về bán hết (hòa giá mua): GT bán B = GT mua B → phí+thuế bán = GT·fs.
  //   ④ Ứng tiền bán B chờ về (T+advDays): phí ứng = GT·pctAdv.
  //   NET rút = GT bán B − phí mua − phí bán − phí ứng. Dư nợ = GT mua B (CTCK ghi nợ, A vẫn lưu ký).
  const sym1 = $('d1Sym').value, ts1 = (sym1 && STATE.master[sym1.toUpperCase()]) ? getTs(sym1) : 1;
  const rp1 = rpEff(sym1);
  const N1 = getNumVal('d1N'), P1 = getNumVal('d1P');
  const V1 = N1 * P1;                  // giá trị danh nghĩa (N×P)
  const PV1 = V1 * ts1;                // giá trị tài sản đã chiết khấu
  let buyPower1 = V1 * rp1;            // ① sức mua = dư nợ tối đa từ A
  // Kẹp theo Hạn mức tối đa 1 mã: dư nợ phát sinh không vượt limit của mã d1Sym
  const lim1 = dealLimit($('d1Sym').value);
  const cap1 = lim1 != null && buyPower1 > lim1;
  if (cap1) buyPower1 = lim1;
  // ② Mua cp B: có giá B → tự tính KL tối đa mua được bằng sức mua (làm tròn lô 100).
  const PB1 = getNumVal('d1PB');                             // giá giao dịch B
  const NB1 = PB1 > 0 ? Math.floor(buyPower1 / PB1 / 100) * 100 : 0;
  const Vbuy1 = NB1 * PB1;                                   // GT mua B = KL × giá (≤ sức mua)
  const Vsell1 = Vbuy1;               // ③ GT bán B (hòa giá mua)
  const feeBuy1  = Vbuy1  * fb;        // phí mua B
  const feeSell1 = Vsell1 * fs;        // phí + thuế bán B (fs đã gồm thuế)
  const feeAdv1  = Vsell1 * pctAdv;    // ④ phí ứng tiền bán B chờ về
  const cash1 = Vsell1 - feeBuy1 - feeSell1 - feeAdv1;   // NET rút được
  const debt1 = Vbuy1;                // dư nợ phát sinh = GT mua B
  showLimitWarn('d1LimitRow', 'd1LimitWarn', cap1, lim1, V1 * rp1, limLabel($('d1Sym').value));
  $('d1V').textContent      = fmtVND(V1);
  $('d1X').textContent      = fmtVND(buyPower1);
  $('d1NB').textContent     = fmtNum(NB1);
  $('d1VB').textContent     = fmtVND(Vbuy1);
  $('d1FeeBuy').textContent = fmtVND(feeBuy1);
  $('d1FeeSell').textContent= fmtVND(feeSell1);
  $('d1FeeAdv').textContent = fmtVND(feeAdv1);
  $('d1Cash').textContent   = fmtVND(cash1);
  $('d1Debt').textContent   = fmtVND(debt1);
  // Rtt cô lập theo CMRp: tài sản chiết khấu PV1, nợ = debt1.
  $('d1Rtt').textContent = PV1>0 ? fmtPct((PV1-debt1)/PV1) : '—';

  // Deal 2 — bài toán NGƯỢC của Deal 1: muốn rút NET = Y → lưu ký bao nhiêu cp A?
  //   NET = sức_mua · (1 − fb − fs − pctAdv) → sức_mua cần = Y / (1 − fb − fs − pctAdv).
  //   V_A cần = sức_mua / r' → N_A = ceil(V_A / P_A / 100)·100 (tròn LÊN để đủ Y).
  //   Mã B + giá B → KL B mua được = floor(sức_mua_thực / giá_B / 100)·100; chuỗi phí như Deal 1.
  const rp2 = rpEff($('d2Sym').value);
  const Y = getNumVal('d2Y'), P2 = getNumVal('d2P');
  const kNet = 1 - fb - fs - pctAdv;                          // hệ số NET / sức mua
  let buyPower2 = kNet > 0 ? Y / kNet : 0;                    // sức mua cần để rút đủ Y
  // Kẹp theo Hạn mức tối đa 1 mã: sức mua (= dư nợ) không vượt limit của mã A
  const lim2 = dealLimit($('d2Sym').value);
  const cap2 = lim2 != null && buyPower2 > lim2;
  if (cap2) buyPower2 = lim2;          // không rút đủ Y bằng 1 mã
  const Vneed2 = rp2 > 0 ? buyPower2 / rp2 : 0;               // GT lưu ký A cần
  const N2 = P2 > 0 ? Math.ceil(Vneed2 / P2 / 100) * 100 : 0; // số cp A (tròn lên)
  const Vreal2 = N2 * P2;                                     // GT lưu ký A thực tế
  let bpReal2 = Vreal2 * rp2;                                 // sức mua thực sau làm tròn N_A
  if (lim2 != null && bpReal2 > lim2) bpReal2 = lim2;         // N_A tròn lên không vượt trần
  // ② Mua cp B từ sức mua thực; KL tự tính (lô 100). ③ bán hòa giá. ④ ứng tiền.
  const PB2 = getNumVal('d2PB');
  const NB2 = PB2 > 0 ? Math.floor(bpReal2 / PB2 / 100) * 100 : 0;
  const Vbuy2 = NB2 * PB2, Vsell2 = Vbuy2;
  const feeBuy2  = Vbuy2  * fb;
  const feeSell2 = Vsell2 * fs;
  const feeAdv2  = Vsell2 * pctAdv;
  const cash2 = Vsell2 - feeBuy2 - feeSell2 - feeAdv2;        // NET rút thực tế (≳ Y)
  const debt2 = Vbuy2;                                        // dư nợ phát sinh = GT mua B
  showLimitWarn('d2LimitRow', 'd2LimitWarn', cap2, lim2, (kNet>0 ? Y/kNet : 0), limLabel($('d2Sym').value));
  $('d2BP').textContent     = fmtVND(buyPower2);
  $('d2V').textContent      = fmtVND(Vneed2);
  $('d2N').textContent      = fmtNum(N2);
  $('d2Vreal').textContent  = fmtVND(Vreal2);
  $('d2NB').textContent     = fmtNum(NB2);
  $('d2VB').textContent     = fmtVND(Vbuy2);
  $('d2FeeBuy').textContent = fmtVND(feeBuy2);
  $('d2FeeSell').textContent= fmtVND(feeSell2);
  $('d2FeeAdv').textContent = fmtVND(feeAdv2);
  $('d2Cash').textContent   = fmtVND(cash2);
  $('d2Debt').textContent   = fmtVND(debt2);

  // Deal 3
  const rp3 = rpEff($('d3Sym').value);
  const Z = getNumVal('d3Z'), P3 = getNumVal('d3P');
  // Kẹp theo Hạn mức tối đa 1 mã: dư nợ mong muốn Z không thể vượt limit bằng 1 mã.
  const lim3 = dealLimit($('d3Sym').value);
  const cap3 = lim3 != null && Z > lim3;
  const Zeff = cap3 ? lim3 : Z;        // dư nợ thực tế đạt được
  const Vneed3 = rp3 > 0 ? Zeff / rp3 : 0;
  const N3 = P3>0 ? Math.ceil(Vneed3 / P3 / 100) * 100 : 0;
  const Vreal3 = N3 * P3;
  let debt3 = Vreal3 * rp3;
  if (lim3 != null && debt3 > lim3) debt3 = lim3;   // N3 tròn lên không vượt trần
  const X3 = debt3 / (1 + fb);
  showLimitWarn('d3LimitRow', 'd3LimitWarn', cap3, lim3, Z, limLabel($('d3Sym').value));
  $('d3V').textContent    = fmtVND(Vneed3);
  $('d3N').textContent    = fmtNum(N3);
  $('d3Cash').textContent = fmtVND(X3 * (1 - fs));
  $('d3Debt').textContent = fmtVND(debt3);

  // Deal 4: Nộp X tiền mặt → mua tối đa N cp mã Y
  // OCBS cho vay theo giá tham chiếu (Pref), còn user trả tiền theo giá mua (Pbuy).
  //   Loan       = N · Pref · r'
  //   Cash chi   = N · Pbuy · (1+fb) − N · Pref · r'  = N · [Pbuy·(1+fb) − Pref·r']
  //   Đặt = X → N = floor( X / [Pbuy·(1+fb) − Pref·r'] / 100 ) × 100
  const rp4 = rpEff($('d4Sym').value);   // tỷ lệ cho vay hiệu dụng của mã d4 (theo ts & Rtt)
  const X4 = getNumVal('d4X');
  const P4ref = getNumVal('d4P');
  const P4buy = getNumVal('d4Pbuy') || P4ref;
  const perShareCash = P4buy * (1 + fb) - P4ref * rp4;  // tiền mặt cần cho 1 cp
  const Nmax4 = (perShareCash > 0) ? X4 / perShareCash : 0;
  let N4 = Math.max(0, Math.floor(Nmax4 / 100) * 100);
  // Dư nợ THỰC TẾ: OCBS trừ tiền mặt có sẵn trước, chỉ ghi nợ phần còn thiếu.
  //   debt(N) = min( N·Pref·r'          — trần theo TSĐB (giữ Rtt mục tiêu),
  //                  N·Pbuy·(1+fb) − X  — phần thiếu sau khi dùng hết tiền nộp )
  //   Sửa 24/12/2026: trước đây luôn lấy vế đầu → dư nợ cao hơn màn hình OCBS đúng bằng tiền dư.
  const debtOf4 = n => Math.max(0, Math.min(n * P4ref * rp4, n * P4buy * (1 + fb) - X4));
  // Kẹp theo hạn mức (HM 1 mã / HM tài khoản): dư nợ THỰC TẾ không được vượt.
  const lim4 = dealLimit($('d4Sym').value);
  const debtFree4 = debtOf4(N4);          // dư nợ khi chưa kẹp hạn mức
  const cap4 = lim4 != null && debtFree4 > lim4;
  if (cap4) {
    const nByTsdb = (rp4 > 0 && P4ref > 0) ? lim4 / (P4ref * rp4) : 0;    // N để TSĐB·r' = lim
    const nByCash = (P4buy > 0) ? (lim4 + X4) / (P4buy * (1 + fb)) : 0;   // N để phần thiếu = lim
    const nByLimit = Math.floor(Math.max(nByTsdb, nByCash) / 100) * 100;
    N4 = Math.max(0, Math.min(N4, nByLimit));
  }
  showLimitWarn('d4LimitRow', 'd4LimitWarn', cap4, lim4, debtFree4, limLabel($('d4Sym').value));
  const Vcost4   = N4 * P4buy;            // chi phí mua (giá đặt)
  const VrefVal4 = N4 * P4ref;            // giá trị stock để tính Rtt (giá TC)
  const total4   = Vcost4 * (1 + fb);     // tổng chi = GT mua + phí mua
  const debt4    = debtOf4(N4);           // dư nợ margin thực tế
  const cash4    = total4 - debt4;        // tiền mặt thực dùng
  $('d4V').textContent    = fmtVND(Vcost4);
  $('d4N').textContent    = fmtNum(N4);
  $('d4Vreal').textContent= fmtVND(VrefVal4);
  $('d4Cash').textContent = fmtVND(cash4);
  $('d4Debt').textContent = fmtVND(debt4);
  $('d4Rem').textContent  = fmtVND(Math.max(0, X4 - cash4));
  // Rtt sau (CMRp) — TÍNH ĐỘC LẬP, chỉ trên giao dịch này (KHÔNG cộng danh mục Tab 1).
  //   PV = giá trị CK mới đã chiết khấu (VrefVal4 × ts); tiền = tiền nộp dư; nợ = debt4.
  const ts4 = getTs($('d4Sym').value);
  const PVafter4   = VrefVal4 * ts4;
  const cashAfter4 = Math.max(0, X4 - cash4);
  const Dafter4    = debt4;
  const den4 = PVafter4 + Math.max(cashAfter4 - Dafter4, 0);
  $('d4Rtt').textContent = (den4 > 0 && N4 > 0)
    ? fmtPct((PVafter4 + cashAfter4 - Dafter4) / den4)
    : '—';
}

// ╔════════ TAB 2: Phân bổ bán theo từng mã (mô phỏng) ════════╗
// Lưu lựa chọn bán theo mã: {SYM: {checked, qty, price}}. Giữ qua các lần render.
STATE.sellPlan = STATE.sellPlan || {};

// Danh sách holding hợp lệ (có mã + KL > 0) từ tab 1, gộp KL theo mã.
function getSellableHoldings() {
  const map = {};
  for (const h of STATE.holdings) {
    const sym = (h.sym || '').toUpperCase().trim();
    if (!sym || !h.qty || h.qty <= 0) continue;
    const pEval = evalPrice(sym, h.price);
    if (!pEval || pEval <= 0) continue;
    if (!map[sym]) map[sym] = { sym, qty: 0, price: pEval, r: h.r ?? getR(sym) };
    map[sym].qty += h.qty;       // gộp nếu cùng mã ở nhiều dòng
  }
  return Object.values(map);
}

function renderSellTable() {
  const tb = $('tblSell')?.querySelector('tbody');
  if (!tb) return;
  const holds = getSellableHoldings();
  const fs = getFs();                       // phí + thuế bán
  $('spFee').textContent = (fs * 100).toFixed(2).replace('.', ',') + '%';

  // Dọn sellPlan: bỏ mã không còn trong danh mục
  const validSyms = new Set(holds.map(h => h.sym));
  for (const s of Object.keys(STATE.sellPlan)) if (!validSyms.has(s)) delete STATE.sellPlan[s];

  $('sellNoHoldings').style.display = holds.length ? 'none' : '';

  tb.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const h of holds) {
    const plan = STATE.sellPlan[h.sym] || { checked: false, qty: 0, price: h.price };
    // Giá bán mặc định = giá đánh giá; KL bán kẹp trong KL đang giữ
    const sellPrice = plan.price || h.price;
    const sellQty   = Math.min(plan.qty || 0, h.qty);
    const gt        = plan.checked ? sellQty * sellPrice : 0;
    const cash      = gt * (1 - fs);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="text-align:center"><input type="checkbox" data-sym="${h.sym}" data-f="checked" ${plan.checked ? 'checked' : ''}></td>
      <td style="font-weight:700;color:#1F3864;text-align:center">${h.sym}</td>
      <td style="text-align:center">${(getTs(h.sym)*h.r*100).toFixed(0)}%</td>
      <td style="text-align:right">${fmtNum(h.qty)}</td>
      <td><input type="text" inputmode="numeric" data-num data-sym="${h.sym}" data-f="price" value="${fmtNumInput(sellPrice)}" style="width:120px"></td>
      <td><input type="text" inputmode="numeric" data-num data-sym="${h.sym}" data-f="qty" value="${fmtNumInput(sellQty)}" style="width:110px"></td>
      <td class="calc" style="text-align:right">${gt ? fmtVND(gt) : '0'}</td>
      <td class="calc" style="text-align:right">${cash ? fmtVND(cash) : '0'}</td>
    `;
    frag.appendChild(tr);
  }
  tb.appendChild(frag);

  recalcSell();
}

// Tổng GT bán (giá thị trường) cần để Rtt đạt target, theo CMRp + chiết khấu ts.
//   Bán S: PV↓ S·tsAvg, nợ↓ S·(1−fs). Giải (PV−S·ts − (D−S(1−fs)))/(PV−S·ts) = t
//   → S = (D − PV·(1−t)) / (1 − fs − ts + t·ts). tsAvg = PV/totMV (bình quân danh mục CP).
function sellNeededForTarget(acc, fs, target) {
  const PV = acc.PV || 0, D = acc.D || 0, totMV = acc.totMV || 0;
  const tsAvg = totMV > 0 ? PV / totMV : 1;
  const den = 1 - fs - tsAvg + target * tsAvg;
  return den > 1e-9 ? Math.max(0, (D - PV * (1 - target)) / den) : 0;
}

function recalcSell() {
  const acc = STATE.account || { V:0, Vmkt:0, PV:0, D:0, E:0, cash:0, totDmax:0 };
  const { D } = acc;
  const PV = acc.PV || 0, cashNow = acc.cash || 0;
  const fs = getFs();
  const holds = getSellableHoldings();

  // Tổng GT bán (giá thị trường) + sụt PV (đã chiết khấu theo ts) + Dmax giảm.
  let S = 0, pvDrop = 0, dmaxDrop = 0;
  for (const h of holds) {
    const plan = STATE.sellPlan[h.sym];
    if (!plan || !plan.checked) continue;
    const q  = Math.min(plan.qty || 0, h.qty);
    const px = plan.price || h.price;
    const gt = q * px;
    S += gt;
    pvDrop   += gt * getTs(h.sym);      // PV sụt theo giá trị tài sản đã chiết khấu
    // Bán q cp mã này → giảm Dmax = (q·px)·ts·r (kẹp theo limit không xét ở mức mã đơn lẻ)
    dmaxDrop += gt * getTs(h.sym) * h.r;
  }
  const cash = S * (1 - fs);            // tiền thực trả nợ (giá thị trường)
  const fee  = S * fs;                  // phí + thuế mất đi
  // Sau bán: PV↓ pvDrop, tiền nhận về cash dùng trả nợ → D↓; tiền dư (nếu cash>D) ở lại.
  const PVafter   = Math.max(0, PV - pvDrop);
  const Dafter    = Math.max(0, D - cash);
  const cashAfter = Math.max(0, cashNow + cash - (D - Dafter)); // phần tiền chưa dùng trả nợ
  const Vafter    = PVafter + cashAfter;                        // tổng tài sản (chiết khấu) sau bán
  const denAfter  = PVafter + Math.max(cashAfter - Dafter, 0);  // mẫu số CMRp
  const rttAfter  = denAfter > 0 ? (PVafter + cashAfter - Dafter) / denAfter : 0;
  const dmaxAfter = Math.max(0, (acc.totDmax || 0) - dmaxDrop);
  const roomAfter = dmaxAfter - Dafter;

  $('sellTotGT').textContent   = fmtVND(S);
  $('sellTotCash').textContent = fmtVND(cash);
  $('rsS').textContent    = fmtVND(S);
  $('rsCash').textContent = fmtVND(cash);
  $('rsFee').textContent  = fmtVND(fee);
  $('rsV').textContent    = fmtVND(Vafter);
  $('rsD').textContent    = fmtVND(Dafter);
  $('rsDmax').textContent = fmtVND(dmaxAfter);
  $('rsRoom').textContent = fmtVND(roomAfter);
  $('rsRtt').textContent  = S > 0 ? fmtPct(rttAfter) : '—';

  // Trạng thái so mục tiêu
  const target = +$('sellTarget').value || 0.35;
  const stEl = $('rsStatus');
  if (S <= 0) {
    stEl.textContent = '— (chọn mã & nhập KL bán để mô phỏng)';
    stEl.className = 'status';
  } else if (rttAfter >= target) {
    stEl.textContent = `✅ Đạt mục tiêu Rtt ≥ ${(target*100)|0}% (sau bán: ${fmtPct(rttAfter)})`;
    stEl.className = 'status safe';
  } else {
    // còn thiếu bao nhiêu GT bán nữa để đạt target (CMRp + chiết khấu ts)
    const needS = sellNeededForTarget(acc, fs, target);
    const more  = Math.max(0, needS - S);
    stEl.textContent = `⚠️ Chưa đủ — Rtt sau bán ${fmtPct(rttAfter)} < ${(target*100)|0}%. Cần bán thêm ~${fmtVND(more)} đ GT nữa.`;
    stEl.className = 'status watch';
  }
}

// Tự chia KL bán theo thứ tự mã đang được tick, đủ để đạt mục tiêu Rtt.
// Tổng GT bán cần (CMRp + chiết khấu ts): xem sellNeededForTarget.
function autoFillSell() {
  const acc = STATE.account || { V:0, D:0, E:0, PV:0, totMV:0 };
  const fs = getFs();
  const target = +$('sellTarget').value || 0.35;
  let needS = sellNeededForTarget(acc, fs, target);

  const holds = getSellableHoldings();
  // Chỉ chia cho các mã đang tick; nếu chưa tick mã nào → tick tất cả theo thứ tự bảng
  let checkedSyms = holds.filter(h => STATE.sellPlan[h.sym]?.checked).map(h => h.sym);
  if (!checkedSyms.length) {
    holds.forEach(h => { STATE.sellPlan[h.sym] = { ...(STATE.sellPlan[h.sym]||{}), checked: true, price: h.price }; });
    checkedSyms = holds.map(h => h.sym);
  }

  let remain = needS;
  for (const h of holds) {
    if (!checkedSyms.includes(h.sym)) continue;
    const plan = STATE.sellPlan[h.sym] || { checked: true, price: h.price };
    const px = plan.price || h.price;
    if (remain <= 0 || px <= 0) { plan.qty = 0; STATE.sellPlan[h.sym] = plan; continue; }
    const maxGT = h.qty * px;                 // bán hết mã này
    const takeGT = Math.min(remain, maxGT);
    // làm tròn KL lên bội số 100 cho đủ (không bán lẻ dưới lô)
    let q = Math.ceil(takeGT / px / 100) * 100;
    q = Math.min(q, h.qty);                    // không vượt KL đang giữ
    plan.qty = q;
    plan.checked = true;
    STATE.sellPlan[h.sym] = plan;
    remain -= q * px;
  }
  renderSellTable();
}

// Wiring cho bảng bán (event delegation)
function wireSellTable() {
  const tbl = $('tblSell');
  if (!tbl) return;
  tbl.addEventListener('input', e => {
    const t = e.target; const sym = t.dataset.sym; if (!sym) return;
    const f = t.dataset.f;
    STATE.sellPlan[sym] = STATE.sellPlan[sym] || { checked:false, qty:0, price:0 };
    if (f === 'checked')      STATE.sellPlan[sym].checked = t.checked;
    else if (f === 'qty')     STATE.sellPlan[sym].qty   = parseNum(t.value);
    else if (f === 'price')   STATE.sellPlan[sym].price = parseNum(t.value);
    recalcSell();
    // cập nhật riêng 2 ô GT/tiền của dòng đó để không reset caret khi đang gõ
    if (f === 'qty' || f === 'price') {
      const row = t.closest('tr');
      const p = STATE.sellPlan[sym];
      const holds = getSellableHoldings().find(h => h.sym === sym);
      const q = Math.min(p.qty||0, holds?.qty||0);
      const gt = p.checked ? q * (p.price||holds?.price||0) : 0;
      const cells = row.querySelectorAll('td.calc');
      if (cells[0]) cells[0].textContent = gt ? fmtVND(gt) : '0';
      if (cells[1]) cells[1].textContent = gt ? fmtVND(gt*(1-getFs())) : '0';
    }
  });
  // checkbox dùng change để chắc ăn
  tbl.addEventListener('change', e => {
    if (e.target.dataset.f === 'checked') renderSellTable();
  });
  $('btnAutoFill').onclick  = autoFillSell;
  $('btnClearSell').onclick = () => { STATE.sellPlan = {}; renderSellTable(); };
  $('sellTarget').addEventListener('change', recalcSell);
}

// ╔════════════════ TAB 5: Mượn hàng ═════════════════════════╗
// Ngày nghỉ lễ VN (CK đóng cửa) — định dạng 'YYYY-MM-DD'.
// 2026: Tết DL 1/1; Tết Âm 17–21/2 (mùng 1 = 17/2); Giỗ tổ 26/4(CN)→nghỉ bù 27/4;
//        30/4, 1/5; Quốc khánh 2/9 + nghỉ 1/9. (Có thể cập nhật khi nhà nước công bố.)
const VN_HOLIDAYS = new Set([
  '2026-01-01',
  '2026-02-16','2026-02-17','2026-02-18','2026-02-19','2026-02-20',
  '2026-04-27',
  '2026-04-30','2026-05-01',
  '2026-09-01','2026-09-02',
]);
// true nếu ngày là phiên nghỉ (T7, CN, hoặc lễ)
function isHoliday(d) {
  const wd = d.getDay();              // 0 = CN, 6 = T7
  if (wd === 0 || wd === 6) return true;
  return VN_HOLIDAYS.has(toISODate(d));
}
function toISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function parseISODate(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}
// Ngày trả = ngày mượn + 2 phiên giao dịch. Đếm 2 phiên giao dịch (bỏ qua T7/CN/lễ),
// nếu kết quả rơi vào ngày nghỉ thì dời tiếp sang phiên kế. Trả về Date.
function computeReturnDate(borrow) {
  if (!borrow) return null;
  let d = new Date(borrow.getTime());
  let sessions = 0;
  // bước qua từng ngày, mỗi phiên giao dịch hợp lệ tính 1, cần đủ 2 phiên (T+2)
  while (sessions < 2) {
    d.setDate(d.getDate() + 1);
    if (!isHoliday(d)) sessions++;
  }
  return d;
}
// Số ngày lịch giữa 2 mốc
function daysBetween(a, b) {
  if (!a || !b) return 0;
  const ms = b.getTime() - a.getTime();
  return Math.round(ms / 86400000);
}

let mReturnAutoFilled = true;  // true khi ngày trả do app tự điền (chưa bị user sửa tay)

async function onMuonSymBlur() {
  const sym = $('mSym').value.toUpperCase().trim();
  if (!sym) return;
  const p = await fetchPrice(sym);
  if (p) { setNumVal($('mPrice'), p.price); $('mPriceNote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`; }
  recalcMuon();
}

// Khi đổi ngày mượn → tự tính lại ngày trả (nếu user chưa override)
function onBorrowDateChange() {
  const borrow = parseISODate($('mDateBorrow').value);
  if (borrow && mReturnAutoFilled) {
    const ret = computeReturnDate(borrow);
    if (ret) $('mDateReturn').value = toISODate(ret);
  }
  recalcMuon();
}

function recalcMuon() {
  const qty   = getNumVal('mQty');
  const price = getNumVal('mPrice');
  const value = qty * price;                 // Giá trị mượn
  $('mValue').textContent = fmtVND(value);

  const borrow = parseISODate($('mDateBorrow').value);
  const ret    = parseISODate($('mDateReturn').value);
  const days   = daysBetween(borrow, ret);
  $('mDays').textContent = days > 0 ? `${days} ngày` : '—';

  // Tham số % (nhập theo %, chia 100 khi nhân giá trị)
  const fee    = (+$('mFee').value        || 0);   // phí GD mua/bán %
  const tax    = (+$('mTax').value        || 0);   // thuế bán %
  const brw    = (+$('mFeeBorrow').value  || 0);   // phí mượn hàng %
  const adv    = (+$('mFeeAdvance').value || 0);   // phí ứng %/năm

  // Tổng flow phí (%)
  const pctSell    = fee + tax;                    // bán = phí + thuế
  const pctBuy     = fee;                          // mua = phí
  const pctAdvance = adv * days / 360;             // ứng theo kỳ
  const pctBorrow  = brw;                          // phí mượn hàng
  $('mPctSell').textContent    = pctSell.toFixed(3) + '%';
  $('mPctBuy').textContent     = pctBuy.toFixed(3) + '%';
  $('mPctAdvance').textContent = pctAdvance.toFixed(4) + '%';
  $('mPctBorrow').textContent  = pctBorrow.toFixed(3) + '%';

  // Các khoản phí (đồng)
  const feeSell = value * pctSell    / 100;
  const feeBuy  = value * pctBuy     / 100;
  const feeAdv  = value * pctAdvance / 100;
  const feeBrw  = value * pctBorrow  / 100;
  const totalFee = feeSell + feeBuy + feeAdv + feeBrw;
  $('mFeeSell').textContent = fmtVND(feeSell);
  $('mFeeBuy').textContent  = fmtVND(feeBuy);
  $('mFeeAdv').textContent  = fmtVND(feeAdv);
  $('mFeeBrw').textContent  = fmtVND(feeBrw);
  $('mTotalFee').textContent = fmtVND(totalFee);

  // Giá trả hàng = (giá trị mượn − tổng phí) / khối lượng
  const returnPrice = qty > 0 ? (value - totalFee) / qty : 0;
  $('mReturnPrice').textContent = qty > 0 ? fmtVND(returnPrice) : '—';
}

// ── Tab 5: Caps editor ─────────────────────────────────────
// ── Sort state for caps table ─────────────────────────────────
let capSort = { field: 'sym', asc: true };

function renderCaps() {
  const tb    = $('tblCaps').querySelector('tbody');
  const search = ($('capSearch').value || '').toUpperCase().trim();
  const filter = $('capFilter')?.value || 'all';
  const exch   = $('capExch')?.value  || '';

  // Build rows from full master list (tỷ lệ & room lấy theo overrides của admin nếu có)
  let rows = Object.entries(STATE.master).map(([sym, m]) => ({
    sym, name: m.name || '', exch: m.exch || '',
    r: getR(sym),
    ts: getTs(sym),
    cls: getClass(sym),
    rEdited:   STATE.overrides[sym]?.r     != null,
    tsEdited:  STATE.overrides[sym]?.ts    != null,
    limEdited: STATE.overrides[sym]?.limit != null,
    high: STATE.caps[sym]?.high || null,
    low:  STATE.caps[sym]?.low  || null,
    pl1Cap: m.cap || null,
    limit:  getStockRoomRaw(sym),
  }));

  // Filter
  if (search) rows = rows.filter(r => r.sym.includes(search) || r.name.toUpperCase().includes(search));
  if (filter === 'capped') rows = rows.filter(r => r.high || r.low || r.pl1Cap);
  if (filter === 'nocap')  rows = rows.filter(r => !r.high && !r.low && !r.pl1Cap);
  if (filter === 'edited') rows = rows.filter(r => r.rEdited || r.limEdited);
  if (exch) rows = rows.filter(r => r.exch === exch);

  // Sort
  rows.sort((a, b) => {
    let va = a[capSort.field], vb = b[capSort.field];
    if (typeof va === 'string') va = va.toLowerCase(), vb = (vb||'').toLowerCase();
    if (va < vb) return capSort.asc ? -1 :  1;
    if (va > vb) return capSort.asc ?  1 : -1;
    return 0;
  });

  // Render (limit 200 rows at a time for perf)
  const total = rows.length;
  const show  = rows.slice(0, 200);

  const adm     = isAdmin();
  const ceiling = getMaxStock();

  tb.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const row of show) {
    const tr = document.createElement('tr');
    const refPx = STATE.prices[row.sym]?.price;
    const placeholderHigh = row.pl1Cap
      ? row.pl1Cap.toLocaleString('vi-VN')
      : (refPx ? refPx.toLocaleString('vi-VN') : 'giá TC');
    const pl1Tag = row.pl1Cap ? `<span style="font-size:10px;color:#2e7d32" title="PL1: ${row.pl1Cap.toLocaleString('vi-VN')}đ">PL1</span>` : '';
    const clsTag = row.cls ? `<span class="chip" style="font-size:10px;padding:1px 5px" title="Nhóm chất lượng CP">${row.cls}</span>` : '';
    // Room hiển thị theo tỷ đồng; nếu vượt trần 1 mã thì báo đã bị kẹp
    const roomTy   = row.limit != null ? (row.limit/1e9) : null;
    const capped   = row.limit != null && row.limit > ceiling;
    const roomTxt  = roomTy != null ? `${roomTy.toLocaleString('vi-VN',{maximumFractionDigits:1})} tỷ` : `${fmtTy(ceiling)} (trần)`;
    const editMark = 'background:#FFF2CC;color:#7d6608;font-weight:600';
    // ts (tỷ lệ tài sản đảm bảo) — vào công thức Rtt: PV = KL × giá × ts
    const tsCell = adm
      ? `<input type="number" step="0.1" min="0" max="1" data-sym="${row.sym}" data-f="ts"
            value="${row.ts}" title="Tỷ lệ TSĐB (0–1). A/E=1 · B=0,8 · C/D=0,6" style="${row.tsEdited ? editMark : ''}">`
      : `<span style="font-weight:600;color:${row.ts>=1?'#1a5276':'#c0392b'}">${(row.ts*100).toFixed(0)}%${row.tsEdited?' ✏️':''}</span>`;
    // Admin: ô nhập. Người dùng thường: chỉ xem.
    const rCell = adm
      ? `<input type="number" step="0.05" min="0" max="1" data-sym="${row.sym}" data-f="r"
            value="${row.r}" title="Tỷ lệ cho vay (0–1)" style="${row.rEdited ? editMark : ''}">`
      : `<span style="font-weight:600;color:${row.r>=0.5?'#1a5276':'#7d6608'}">${(row.r*100).toFixed(0)}%${row.rEdited?' ✏️':''}</span>`;
    const limCell = adm
      ? `<input type="number" step="1" min="0" data-sym="${row.sym}" data-f="limit"
            value="${roomTy != null ? roomTy : ''}" placeholder="${(ceiling/1e9).toFixed(0)}"
            title="Room 1 mã, đơn vị TỶ đồng (trần ${fmtTy(ceiling)}). Nhập SỐ CP (≥10.000) sẽ tự quy đổi × min(giá chặn, giá TC) ra dư nợ room" style="${row.limEdited ? editMark : ''}">`
      : `<span style="font-size:12px;color:${capped?'#c0392b':'#666'}">${roomTxt}${row.limEdited?' ✏️':''}</span>`;
    // Giá chặn cũng chỉ admin sửa (vì lưu lên server cần quyền admin)
    const capCell = (f, val, ph) => adm
      ? `<input type="number" data-sym="${row.sym}" data-f="${f}" value="${val||''}"
            placeholder="${ph}" style="${val ? editMark : ''}">`
      : `<span style="font-size:12px;color:${val?'#7d6608':'#999'}">${val ? val.toLocaleString('vi-VN') : ph}</span>`;
    tr.innerHTML = `
      <td style="font-weight:700;color:#1F3864">${row.sym} ${clsTag} ${pl1Tag}</td>
      <td style="text-align:left;font-size:12px;color:#444">${row.name}</td>
      <td style="text-align:center;font-size:12px">${row.exch}</td>
      <td style="text-align:center">${rCell}</td>
      <td style="text-align:center">${tsCell}</td>
      <td>${capCell('high', row.high, placeholderHigh)}</td>
      <td>${capCell('low',  row.low,  '—')}</td>
      <td style="text-align:center"${capped ? ' title="Room khai báo vượt trần 1 mã → tính theo trần"' : ''}>${limCell}${capped ? ' <span style="font-size:10px;color:#c0392b">▲trần</span>' : ''}</td>
    `;
    frag.appendChild(tr);
  }
  tb.appendChild(frag);

  const cappedCount = Object.keys(STATE.caps).length;
  const ovCount     = Object.keys(STATE.overrides).length;
  $('capInfo').textContent = `${cappedCount} mã có giá chặn` + (ovCount ? ` · ${ovCount} mã admin đã chỉnh` : '');
  if ($('listCount')) $('listCount').textContent = Object.keys(STATE.master).length;
  if ($('capPageInfo')) {
    $('capPageInfo').textContent = total > 200
      ? `Hiển thị 200/${total} kết quả – hãy tìm kiếm để thu hẹp`
      : `${total} mã`;
  }
}

// Sort by column header click
$('tblCaps').querySelector('thead').addEventListener('click', e => {
  const s = e.target.dataset.sort; if (!s) return;
  capSort.asc = capSort.field === s ? !capSort.asc : true;
  capSort.field = s;
  // Update arrow indicators
  $('tblCaps').querySelectorAll('th[data-sort]').forEach(th => {
    const base = th.textContent.replace(/ [↑↓↕]$/,'');
    th.textContent = base + (th.dataset.sort === s ? (capSort.asc ? ' ↑' : ' ↓') : ' ↕');
  });
  renderCaps();
});

$('tblCaps').addEventListener('input', e => {
  const t = e.target; if (!t.dataset.sym) return;
  const sym = t.dataset.sym, f = t.dataset.f;

  // ── Admin: tỷ lệ cho vay (r), ts (TSĐB), room 1 mã (limit, nhập theo TỶ đồng) ──
  if (f === 'r' || f === 'ts' || f === 'limit') {
    if (!isAdmin()) return;                       // chỉ admin mới ghi được
    const raw = t.value.trim();
    const num = raw === '' ? null : +raw;         // để trống = trả về mặc định PL1
    let val = (num == null || isNaN(num)) ? null : (f === 'limit' ? num * 1e9 : num);
    // Room nhập theo SỐ CP (≥ 10.000): OCBS hiển thị room còn lại bằng số cp —
    // quy tiền = số cp × min(giá chặn, giá TC) ra THẲNG dư nợ còn cho vay (không nhân r).
    if (f === 'limit' && num != null && num >= 10000) {
      const px = Math.min(getCapHigh(sym) || Infinity, STATE.prices[sym]?.price || Infinity);
      if (isFinite(px) && px > 0) {
        val = Math.round(num * px);
        t.title = `${num.toLocaleString('vi-VN')} cp × ${px.toLocaleString('vi-VN')}đ = ` +
                  `${(val/1e9).toLocaleString('vi-VN', {maximumFractionDigits:2})} tỷ`;
      }
    }
    if (val == null) {
      if (STATE.overrides[sym]) {
        delete STATE.overrides[sym][f];
        const o = STATE.overrides[sym];
        if (o.r == null && o.ts == null && o.limit == null) delete STATE.overrides[sym];
      }
      t.style.background = ''; t.style.color = ''; t.style.fontWeight = '';
    } else {
      STATE.overrides[sym] = STATE.overrides[sym] || {};
      STATE.overrides[sym][f] = val;
      t.style.background = '#FFF2CC'; t.style.color = '#7d6608'; t.style.fontWeight = '600';
    }
    if (f === 'r') syncHoldingRates(sym);        // đồng bộ ngay xuống danh mục tab 1
    autoSave('overrides');                       // tự lưu lên server sau ~1,5 giây
    recalcAll();
    return;
  }

  const val = +t.value || null;
  if (val) {
    STATE.caps[sym] = STATE.caps[sym] || {};
    STATE.caps[sym][f] = val;
    t.style.background = '#FFF2CC'; t.style.color = '#7d6608'; t.style.fontWeight = '600';
  } else {
    if (STATE.caps[sym]) { STATE.caps[sym][f] = null; }
    if (STATE.caps[sym] && !STATE.caps[sym].high && !STATE.caps[sym].low) delete STATE.caps[sym];
    t.style.background = ''; t.style.color = ''; t.style.fontWeight = '';
  }
  autoSave('caps');                              // tự lưu lên server sau ~1,5 giây
  recalcAll();
});

$('capSave').onclick = saveAllNow;
$('capSearch').oninput = renderCaps;
$('capFilter').oninput = renderCaps;
$('capExch').oninput   = renderCaps;
if ($('ovExport')) $('ovExport').onclick = exportOverrides;
if ($('ovConnect')) $('ovConnect').onclick = connectServer;
if ($('ovReset'))  $('ovReset').onclick  = async () => {
  if (!isAdmin()) return;
  if (!confirm('Xoá toàn bộ tỷ lệ & room admin đã chỉnh, quay về mặc định Phụ lục 1?')) return;
  STATE.overrides = {};
  await saveOverrides();
  renderCaps(); recalcAll();
};

// ── Wire general inputs ────────────────────────────────────
['aCash','aDebt','aInt','pFb','pLoanRate','pAdvRate','pCall','pForce','pMaxLoan','pMaxStock','bSym','bPrice','bQtyWant','bQtyChoose',
 'dR','dRtt','dAdvDays','d1N','d1P','d1PB','d2Y','d2P','d2PB','d3Z','d3P','d4X','d4P','d4Pbuy']
.forEach(id => { const el = $(id); if (el) el.addEventListener('input', recalcAll); });

// Hạn mức tối đa (admin) — đổi số thì cập nhật nhãn ngay, bấm nút mới ghi lên server
['pMaxLoan','pMaxStock'].forEach(id => {
  const el = $(id); if (!el) return;
  el.addEventListener('input', refreshLimitLabels);
});
if ($('limitSave')) $('limitSave').onclick = saveLimits;

['d1Sym','d1SymB','d2Sym','d2SymB','d3Sym','d4Sym'].forEach(id => $(id).addEventListener('change', onDealSymBlur));
$('bSym').addEventListener('change', onBuySymBlur);

// ── Tab 2: Phân bổ bán theo mã ─────────────────────────────
wireSellTable();

// ── Tab 5: Mượn hàng wiring ────────────────────────────────
['mQty','mPrice','mFee','mTax','mFeeBorrow','mFeeAdvance']
  .forEach(id => { const el = $(id); if (el) el.addEventListener('input', recalcMuon); });
$('mSym').addEventListener('change', onMuonSymBlur);
$('mDateBorrow').addEventListener('change', onBorrowDateChange);
$('mDateReturn').addEventListener('change', () => { mReturnAutoFilled = false; recalcMuon(); });

$('btnRefreshAll').onclick = async () => {
  for (let i = 0; i < 10; i++) {
    const sym = STATE.holdings[i].sym; if (!sym) continue;
    const p = await fetchPrice(sym);
    if (p) {
      const el = document.querySelector(`input[data-i="${i}"][data-f="price"]`);
      setNumVal(el, p.price);
      STATE.holdings[i].price = p.price;
    }
  }
  recalcAll();
};
$('btnClearRows').onclick = () => {
  document.querySelectorAll('#tblHoldings tbody input').forEach(el => {
    if (el.dataset.f === 'r') { el.value = 0.5; el.style.background = '#FFF9C4'; delete el.dataset.manualEdit; }
    else if (el.type === 'number') el.value = 0;
    else el.value = '';
  });
  STATE.holdings = Array.from({length:10}, () => ({sym:'', qty:0, price:0, r:0.5}));
  recalcAll();
};

// Prefetch giá tham chiếu cho các ô mặc định (Deal 1/2/3, Sức mua)
async function prefetchDefaultPrices() {
  const targets = [
    { symId: 'd1Sym', priceId: 'd1P', noteId: 'd1Pnote' },
    { symId: 'd1SymB', priceId: 'd1PB', noteId: 'd1PBnote' },
    { symId: 'd2Sym', priceId: 'd2P', noteId: 'd2Pnote' },
    { symId: 'd2SymB', priceId: 'd2PB', noteId: 'd2PBnote' },
    { symId: 'd3Sym', priceId: 'd3P', noteId: 'd3Pnote' },
    { symId: 'd4Sym', priceId: 'd4P', noteId: 'd4Pnote', buyId: 'd4Pbuy' },
    { symId: 'bSym',  priceId: 'bPrice', noteId: 'bPriceNote' },
  ];
  await Promise.all(targets.map(async t => {
    const sym = $(t.symId)?.value?.toUpperCase().trim();
    if (!sym) return;
    const p = await fetchPrice(sym);
    if (!p) return;
    setNumVal($(t.priceId), p.price);
    if (t.buyId && $(t.buyId)) setNumVal($(t.buyId), p.price);
    if (t.noteId && $(t.noteId)) $(t.noteId).textContent = `Giá tham chiếu: ${fmtVND(p.price)}`;
  }));
  recalcAll();
}

// Khởi tạo ngày mượn = hôm nay, ngày trả = T+2 (auto skip nghỉ/lễ)
function initMuonDates() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  $('mDateBorrow').value = toISODate(today);
  const ret = computeReturnDate(today);
  if (ret) $('mDateReturn').value = toISODate(ret);
  mReturnAutoFilled = true;
}

// Prefetch giá tham chiếu cho mã mượn mặc định
async function prefetchMuonPrice() {
  const sym = $('mSym')?.value?.toUpperCase().trim();
  if (!sym) return;
  const p = await fetchPrice(sym);
  if (!p) return;
  setNumVal($('mPrice'), p.price);
  if ($('mPriceNote')) $('mPriceNote').textContent = `Giá tham chiếu: ${fmtVND(p.price)}`;
}

// ╔════════════════ TAB: Chuyển danh mục A→B ════════════════╗
//   Chuyển toàn bộ CP từ TK A sang TK B (thỏa thuận cùng giá = Pref).
//   A bán → rút tiền; B mua → nộp thêm để đạt Rtt mục tiêu; NET = B nộp − A rút.
const XFER_ROWS = 8;
function buildXferRows(tblId, preset) {
  const tb = $(tblId)?.querySelector('tbody'); if (!tb) return;
  tb.innerHTML = '';
  for (let i = 0; i < XFER_ROWS; i++) {
    const p = preset[i] || {};
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${i+1}</td>
      <td><input type="text" class="xsym" value="${p.sym || ''}" placeholder=""></td>
      <td><input type="text" inputmode="numeric" data-num class="xqty" value="${p.qty != null ? p.qty : ''}"></td>
      <td class="calc xpref">—</td>
      <td class="calc xts">—</td>
      <td class="calc xgt">0</td>`;
    tb.appendChild(tr);
  }
}
// Đọc 1 bảng danh mục (chuyển hoặc B-hiện-có): trả về tổng GT (theo Pref) và PV (×ts).
function readXferTable(tblId) {
  let GT = 0, PV = 0;
  $(tblId).querySelectorAll('tbody tr').forEach(tr => {
    const sym = (tr.querySelector('.xsym').value || '').toUpperCase().trim();
    const qty = parseNum(tr.querySelector('.xqty').value);
    const pref = STATE.prices[sym]?.ref ?? STATE.prices[sym]?.price ?? 0;
    const ts = getTs(sym);
    const gt = qty * pref, pv = qty * pref * ts;
    tr.querySelector('.xpref').textContent = pref ? fmtVND(pref) : (sym ? '⚠️ thiếu giá' : '—');
    tr.querySelector('.xts').textContent = sym ? ts.toFixed(2) : '—';
    tr.querySelector('.xgt').textContent = fmtVND(gt);
    if (sym && qty) { GT += gt; PV += pv; }
  });
  return { GT, PV };
}
function recalcTransfer() {
  if (!$('tblTransfer')) return;
  const fb = getFb(), fs = getFs();
  if ($('xFbNote')) $('xFbNote').textContent = (fb * 100).toFixed(2) + '%';
  if ($('xFsNote')) $('xFsNote').textContent = (fs * 100).toFixed(2) + '%';
  const T = Math.min(1, Math.max(0, (+$('xRtt').value || 50) / 100));   // Rtt mục tiêu TK B

  const X  = readXferTable('tblTransfer');   // danh mục chuyển A→B
  const B0 = readXferTable('tblBExist');     // danh mục B hiện có
  const GT = X.GT, PV_A = X.PV, PV_B0 = B0.PV;
  $('xTGT').textContent = fmtVND(GT);
  $('xTPV').textContent = fmtVND(PV_A);
  $('xBGT').textContent = fmtVND(B0.GT);
  $('xBPV').textContent = fmtVND(PV_B0);

  // ── TK A — rút tiền (bán toàn bộ DM tại Pref, chịu phí bán + thuế) ──
  //   Tiền bán về T+n → muốn trả nợ & rút ngay phải ỨNG TRƯỚC toàn bộ tiền bán,
  //   chịu lãi ứng = tiền bán ròng × %/năm × ngày / 360.
  const aCash = getNumVal('xACash'), aDebt = getNumVal('xADebt'),
        aInt  = getNumVal('xAInt'),  aAdv  = getNumVal('xAAdv');
  const aAdvRate = (+$('xAAdvRate').value || 0) / 100;
  // Số ngày ứng = ngày LỊCH từ ngày bán → ngày tiền về (gồm cuối tuần/lễ), không phải số phiên.
  const sellD = parseISODate($('xASellDate').value);
  const recvD = parseISODate($('xARecvDate').value);
  const aDays = Math.max(0, daysBetween(sellD, recvD));
  if ($('xADays')) $('xADays').textContent = aDays + ' ngày';
  const sellNet  = GT * (1 - fs);
  const advFeeA  = sellNet * aAdvRate * aDays / 360;     // phí ứng trước tiền bán chờ về
  const withdrawA = sellNet - advFeeA + aCash - aDebt - aInt - aAdv;
  if ($('xAAdvFee')) $('xAAdvFee').textContent = fmtVND(advFeeA);

  // ── TK B — nộp thêm để đạt Rtt = T (mua DM tại Pref, chịu phí mua) ──
  //   Rtt = T ⇔ nợ ròng = (1−T)×PV.  Nợ ròng = (nợ+lãi) − tiền + ứng + tiền mua.
  const bCash = getNumVal('xBCash'), bDebt = getNumVal('xBDebt'),
        bInt  = getNumVal('xBInt'),  bAdv  = getNumVal('xBAdv');
  const buyCost       = GT * (1 + fb);
  const PV_Bnew       = PV_B0 + PV_A;
  const netDebtBefore = bDebt + bInt - bCash + bAdv + buyCost;
  const reqNetDebt    = (1 - T) * PV_Bnew;
  const depositB      = netDebtBefore - reqNetDebt;
  const newLoan       = (1 - T) * PV_A;            // vay margin trên CP mới
  const ownForBuy     = buyCost - newLoan;          // vốn tự có cho thương vụ mua
  const fixExisting   = depositB - ownForBuy;       // bù DM cũ của B về Rtt mục tiêu

  const netTopUp = depositB - withdrawA;            // tiền user phải bù thêm

  $('xBuyCost').textContent   = fmtVND(buyCost);
  $('xNewLoan').textContent   = fmtVND(newLoan);
  $('xWithdrawA').textContent = fmtVND(withdrawA);
  $('xDepositB').textContent  = fmtVND(depositB);
  $('xNet').textContent       = fmtVND(netTopUp);

  $('xWithdrawABreak').textContent =
    `= bán ròng ${fmtVND(sellNet)} − phí ứng ${fmtVND(advFeeA)} + tiền mặt ${fmtVND(aCash)} − nợ ${fmtVND(aDebt)} − lãi ${fmtVND(aInt)} − ứng gốc ${fmtVND(aAdv)}`;
  $('xDepositBBreak').textContent =
    `= vốn tự có mua DM mới ${fmtVND(ownForBuy)} + bù DM cũ của B về Rtt ${(T*100).toFixed(0)}% ${fmtVND(fixExisting)}`;
  $('xNetBreak').textContent =
    `gồm: phí bán+thuế A ${fmtVND(GT*fs)} + phí mua B ${fmtVND(GT*fb)} + nâng tỷ lệ ký quỹ ${fmtVND(netTopUp - GT*fs - GT*fb)}`;

  // Kiểm tra Rtt của B sau khi nộp
  const netAfter = netDebtBefore - depositB;
  const rttAfter = PV_Bnew > 0 ? (PV_Bnew - netAfter) / PV_Bnew : 0;
  const el = $('xRttCheck');
  if (GT > 0) {
    el.textContent = `✅ Rtt của TK B sau khi nộp = ${fmtPct(rttAfter)} (mục tiêu ${(T*100).toFixed(0)}%)`;
    el.className = 'status safe';
  } else {
    el.textContent = '— (nhập danh mục chuyển ở mục I để tính)';
    el.className = 'status';
  }
}
function initTransfer() {
  buildXferRows('tblTransfer', [
    { sym: 'HAG', qty: 2181400 }, { sym: 'HLD', qty: 179000 },
    { sym: 'MWG', qty: 72400 },   { sym: 'VIX', qty: 14400 },
  ]);
  buildXferRows('tblBExist', [
    { sym: 'HAG', qty: 1975700 }, { sym: 'MWG', qty: 57800 }, { sym: 'VIX', qty: 220000 },
  ]);
  // Ngày bán = hôm nay; ngày tiền về = T+2 (bỏ qua T7/CN/lễ).
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if ($('xASellDate')) $('xASellDate').value = toISODate(today);
  const recv = computeReturnDate(today);
  if (recv && $('xARecvDate')) $('xARecvDate').value = toISODate(recv);
  // Đổi ngày bán → tự tính lại ngày tiền về T+2 (có thể sửa tay sau đó).
  $('xASellDate')?.addEventListener('change', () => {
    const sd = parseISODate($('xASellDate').value);
    if (sd) { const r = computeReturnDate(sd); if (r) $('xARecvDate').value = toISODate(r); }
    recalcTransfer();
  });
  $('xARecvDate')?.addEventListener('change', recalcTransfer);

  const panel = document.querySelector('.panel[data-panel="chuyen"]');
  if (panel) panel.addEventListener('input', recalcTransfer);
  formatNumInputs(panel || document);
  recalcTransfer();
}

// ╔════════════════ SẢN PHẨM MARGIN OCBS ═══════════════════════╗
// Dữ liệu ở docs/products.json (chép tay từ ocbs.com.vn). Lãi tính theo ngày lịch / 365.
const PROD = { list: [], updated: '', source: '' };
const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmtRate = r => (r==null || isNaN(r)) ? '—' : (+r).toLocaleString('vi-VN', {maximumFractionDigits:2}) + '%';
const fmtDay = x => String(x).replace('.', ',') + '%/ngày';   // 0.019 → 0,019%/ngày
const fmtDateVN = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
const prodById = id => PROD.list.find(p => p.id === id);
function prodActive(p, today = new Date()) {
  const t = new Date(today); t.setHours(0, 0, 0, 0);
  const from = p.from ? new Date(p.from + 'T00:00:00') : null;
  const to   = p.to   ? new Date(p.to   + 'T00:00:00') : null;
  return (!from || from <= t) && (!to || t <= to);
}
// Margin Prime: lũy tiến từng phần → tiền lãi 1 năm trên dư nợ D
function primeAnnual(p, D) {
  return p.tiers.reduce((s, t) => {
    const hi = t.to == null ? Infinity : t.to;
    const part = Math.max(0, Math.min(D, hi) - t.from);
    return s + part * t.rate / 100;
  }, 0);
}
const activeTier = (p, N) => p.tiers.find(t => (t.min == null || N >= t.min) && (t.max == null || N < t.max));
// Margin Flash: k ngày đầu lãi ưu đãi %/ngày, sau đó afterRate %/ngày
function flashInterest(p, v, D, days) {
  const promo = Math.min(days, v.days), rest = Math.max(0, days - v.days);
  return D * (promo * v.rate + rest * p.afterRate) / 100;
}

async function loadProducts() {
  try {
    const r = await fetch('products.json', {cache: 'no-store'});
    if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    PROD.list = d.products || []; PROD.updated = d.updated || ''; PROD.source = d.source || '';
  } catch (_) { PROD.list = []; }
  if ($('prodSrc')) $('prodSrc').textContent = PROD.list.length
    ? `Cập nhật ${fmtDateVN(PROD.updated)} · ${PROD.list.length} sản phẩm` : '⚠️ Không tải được products.json';
}

// Các lựa chọn cho ô "Gói margin OCBS" ở tab 1 → tự điền Lãi suất cho vay
function productPresets() {
  const out = [];
  for (const p of PROD.list) {
    const on = prodActive(p), tag = on ? '' : ` (hết hạn ${fmtDateVN(p.to)})`;
    if (p.kind === 'tiered') out.push({ key: p.id, label: `${p.name} — bậc thang theo dư nợ (tự tính)${tag}`, on });
    else if (p.kind === 'turnover') p.tiers.forEach((t, i) => out.push({ key: `${p.id}:${i}`, label: `${p.name} — ${t.label}: ${fmtRate(t.rate)}${tag}`, on }));
    else if (p.kind === 'flash') p.variants.forEach(v => out.push({ key: `${p.id}:${v.code}`,
      label: `${p.name} ${v.code} — ${fmtDay(v.rate)} trong ${v.days} ngày đầu${tag}`, on }));
    else if (p.kind === 'flat') out.push({ key: p.id, label: `${p.name} — ${fmtRate(p.rate)}${tag}`, on });
    else if (p.kind === 'contact') out.push({ key: p.id, label: `${p.name} — lãi liên hệ OCBS${tag}`, on: false });
  }
  return out;
}
function productPreset(key) {
  const [id, sub] = String(key).split(':');
  const p = prodById(id); if (!p) return null;
  if (p.kind === 'tiered') {
    const D = getNumVal('aDebt');
    const r = D > 0 ? primeAnnual(p, D) / D * 100 : p.tiers[0].rate;
    return { rate: r, note: D > 0
      ? `Margin Prime: lãi bình quân ${fmtRate(r)}/năm ở dư nợ ${fmtTy(D)} (lũy tiến từng phần, tự tính lại khi đổi Dư nợ margin)`
      : `Margin Prime: chưa nhập Dư nợ margin → tạm lấy bậc đầu ${fmtRate(r)}` };
  }
  if (p.kind === 'turnover') {
    const t = p.tiers[+sub]; if (!t) return null;
    return { rate: t.rate, note: `Margin Active ${t.label}: ${fmtRate(t.rate)}/năm (N = GTGD tháng trước / dư nợ bình quân)` };
  }
  if (p.kind === 'flash') {
    const v = p.variants.find(x => x.code === sub); if (!v) return null;
    const r = v.rate * 365;
    return { rate: r, note: `Flash ${v.code}: ${fmtDay(v.rate)} trong ${v.days} ngày đầu (≈ ${fmtRate(r)}/năm), sau đó ${fmtDay(p.afterRate)} (≈ ${fmtRate(p.afterRate * 365)}/năm)` };
  }
  if (p.kind === 'flat') return { rate: p.rate, note: `${p.name}: ${fmtRate(p.rate)}/năm trong ${p.promoDays} ngày${prodActive(p) ? '' : ' — ĐÃ HẾT HẠN'}` };
  return null;
}
const PRODUCT_NOTE_DEFAULT = 'Chọn gói để tự điền lãi suất cho vay — chi tiết ở tab 📋 Sản phẩm OCBS';
function applyProductRate() {
  const sel = $('pProduct'); if (!sel) return;
  const pr = sel.value ? productPreset(sel.value) : null;
  if (pr) {
    $('pLoanRate').value = Math.round((pr.rate + 1e-9) * 100) / 100;
    $('pProductNote').textContent = pr.note;
  } else {
    $('pProductNote').textContent = PRODUCT_NOTE_DEFAULT;
  }
  recalcAll();
}
function initProductSelect() {
  const sel = $('pProduct'); if (!sel) return;
  sel.innerHTML = '<option value="">— Tự nhập lãi suất —</option>' + productPresets()
    .map(o => `<option value="${escH(o.key)}"${o.on ? '' : ' disabled'}>${escH(o.label)}</option>`).join('');
  sel.addEventListener('change', applyProductRate);
  // Sửa tay lãi suất → về "Tự nhập"
  $('pLoanRate').addEventListener('input', () => { sel.value = ''; $('pProductNote').textContent = PRODUCT_NOTE_DEFAULT; });
  // Margin Prime phụ thuộc dư nợ → tính lại khi đổi Dư nợ margin
  $('aDebt').addEventListener('input', () => { if (sel.value === 'prime') applyProductRate(); });
}

// Bảng so sánh tiền lãi theo gói (mục I tab Sản phẩm)
function renderProdCalc() {
  const tb = document.querySelector('#tblProd tbody'); if (!tb) return;
  if (!PROD.list.length) { tb.innerHTML = '<tr><td colspan="6">⚠️ Chưa tải được danh sách sản phẩm</td></tr>'; return; }
  const D = getNumVal('spDebt'), days = Math.max(1, Math.round(+$('spDays').value || 0)), N = +$('spTurn').value || 0;
  const rows = [];
  const add = (p, name, desc, rate, interest, note) => rows.push({ p, name, desc, rate, interest, note, on: prodActive(p) });
  for (const p of PROD.list) {
    if (p.kind === 'tiered') {
      const yr = primeAnnual(p, D);
      add(p, p.name, 'Bậc thang lũy tiến từng phần theo dư nợ', D > 0 ? yr / D * 100 : null, yr * days / 365, 'Toàn bộ dư nợ TK 06');
    } else if (p.kind === 'turnover') {
      const t = activeTier(p, N);
      add(p, p.name, `N = ${N.toLocaleString('vi-VN')} → bậc ${t.label}`, t.rate, D * t.rate / 100 * days / 365, 'Áp dụng khoản vay mới phát sinh trong tháng');
    } else if (p.kind === 'flash') {
      for (const v of p.variants) {
        const it = flashInterest(p, v, D, days);
        const promo = Math.min(days, v.days), rest = Math.max(0, days - v.days);
        add(p, `${p.name} ${v.code}`,
          `${fmtDay(v.rate)} × ${promo} ngày` + (rest ? ` + ${fmtDay(p.afterRate)} × ${rest} ngày` : ''),
          D > 0 ? it / D / days * 365 * 100 : null, it, 'Phí môi giới 0,15% · ứng trước 0,041%/ngày');
      }
    } else if (p.kind === 'flat') {
      add(p, p.name, `${fmtRate(p.rate)}/năm trong ${p.promoDays} ngày`, p.rate,
        prodActive(p) ? Math.min(D, p.limits?.customer ?? D) * p.rate / 100 * Math.min(days, p.promoDays) / 365 : null,
        `HM ${fmtTy(p.limits?.customer)}/KH · chỉ TK mới / kích hoạt lại`);
    } else if (p.kind === 'contact') {
      add(p, p.name, 'Lãi ưu đãi chưa công bố', null, null, `Chỉ mã VN30 trong DMKQ · HM ${fmtTy(p.limits?.customer)}/KH — liên hệ OCBS`);
    }
  }
  const cands = rows.filter(r => r.on && r.interest != null);
  const best = cands.length ? cands.reduce((a, b) => b.interest < a.interest ? b : a) : null;
  tb.innerHTML = rows.map(r => {
    const cls = !r.on ? 'expired' : (r === best ? 'best' : '');
    const st = r.on ? '<span class="chip on">Đang áp dụng</span>' : `<span class="chip exp">Hết hạn ${escH(fmtDateVN(r.p.to))}</span>`;
    return `<tr class="${cls}"><td class="name">${escH(r.name)}</td><td>${st}</td><td class="desc">${escH(r.desc)}</td>`
      + `<td class="num">${r.rate == null ? (r.p.kind === 'contact' ? 'Liên hệ' : '—') : fmtRate(r.rate)}</td>`
      + `<td class="num">${r.interest == null ? '—' : fmtVND(r.interest)}</td><td class="nt">${escH(r.note)}</td></tr>`;
  }).join('');
  $('spBest').innerHTML = best
    ? `💡 Rẻ nhất với dư nợ <b>${fmtTy(D)}</b> trong <b>${days} ngày</b>: <b>${escH(best.name)}</b> — tiền lãi ≈ <b>${fmtVND(best.interest)} đ</b> (quy năm ${fmtRate(best.rate)}). Chưa so được Margin Alpha (OCBS chưa công bố lãi).`
    : '';
}

// Thẻ chi tiết từng gói (mục II)
function renderProdCards() {
  const box = $('prodCards'); if (!box) return;
  box.innerHTML = PROD.list.map(p => {
    const on = prodActive(p);
    const st = on ? '<span class="chip on">Đang áp dụng</span>' : `<span class="chip exp">Hết hạn ${escH(fmtDateVN(p.to))}</span>`;
    let tbl = '';
    if (p.kind === 'tiered') tbl = '<table><tr><th>Mức dư nợ</th><th>Lãi suất/năm</th></tr>'
      + p.tiers.map(t => `<tr><td>${escH(t.label)}</td><td class="r">${fmtRate(t.rate)}</td></tr>`).join('') + '</table>';
    else if (p.kind === 'turnover') tbl = '<table><tr><th>Vòng quay dư nợ N</th><th>Lãi suất/năm</th></tr>'
      + p.tiers.map(t => `<tr><td>${escH(t.label)}</td><td class="r">${fmtRate(t.rate)}</td></tr>`).join('') + '</table>';
    else if (p.kind === 'flash') tbl = '<table><tr><th>Gói</th><th>Thời gian ưu đãi</th><th>Sau ưu đãi</th></tr>'
      + p.variants.map(v => `<tr><td>${escH(v.code)}</td><td class="r">${v.days} ngày đầu: ${fmtDay(v.rate)}</td><td class="r">${fmtDay(p.afterRate)}</td></tr>`).join('') + '</table>';
    else if (p.kind === 'flat') tbl = `<table><tr><th>Lãi suất</th><td class="r">${fmtRate(p.rate)}/năm</td></tr><tr><th>Thời hạn ưu đãi</th><td class="r">${p.promoDays} ngày từ ngày đăng ký</td></tr></table>`;
    else if (p.kind === 'program') tbl = '<table><tr><th>Loại giao dịch</th><th>Điều kiện</th><th>OS-Coins</th></tr>'
      + (p.earn || []).map(e => `<tr><td>${escH(e[0])}</td><td>${escH(e[1])}</td><td class="r">${escH(e[2])}</td></tr>`).join('') + '</table>';
    const lim = p.limits ? `<div class="meta">Hạn mức: <b>${fmtTy(p.limits.customer)}</b>/khách hàng · <b>${fmtTy(p.limits.product)}</b> toàn sản phẩm</div>` : '';
    const time = `Áp dụng từ <b>${escH(fmtDateVN(p.from))}</b>` + (p.to ? ` đến <b>${escH(fmtDateVN(p.to))}</b>` : '');
    return `<div class="prod-card${on ? '' : ' expired'}"><div class="ph"><h3>${escH(p.name)}</h3>${st}</div>`
      + `<div class="slogan">${escH(p.slogan)}</div><div class="meta">${time}</div>`
      + `<div class="meta">Phạm vi: ${escH(p.apply)}</div>${lim}${tbl}`
      + `<ul>${(p.notes || []).map(n => `<li>${escH(n)}</li>`).join('')}</ul>`
      + `<a href="${escH(p.url)}" target="_blank" rel="noopener">Xem trên ocbs.com.vn ↗</a></div>`;
  }).join('');
}
function initProducts() {
  initProductSelect();
  renderProdCards();
  renderProdCalc();
  const panel = document.querySelector('.panel[data-panel="sanpham"]');
  if (panel) panel.addEventListener('input', renderProdCalc);
  formatNumInputs(panel || document);
}

// ── Init ───────────────────────────────────────────────────
(async () => {
  wireAdmin();
  wireImport();
  wireAddStock();
  await loadServerData();        // dữ liệu admin đang lưu trên server (nếu đã cấu hình)
  updateServerStatus();
  await loadLimits();
  refreshLimitLabels();
  await loadMaster();
  await loadCaps();
  await loadOverrides();
  await loadPrices();
  initHoldingsTable();
  initMuonDates();
  initTransfer();
  await loadProducts();
  initProducts();
  recalcAll();
  await prefetchDefaultPrices();
  await prefetchMuonPrice();
  recalcMuon();
})();
