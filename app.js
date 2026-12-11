'use strict';
/* TripPurse — offline trip expense tracker. All data lives on this device (IndexedDB). */
(() => {
// ---------- constants ----------
const CATS = [
  {k:'food', n:'Food', c:'#257de0'},
  {k:'transport', n:'Transport', c:'#f47230'},
  {k:'shopping', n:'Shopping', c:'#00b894'},
  {k:'stay', n:'Accommodation', c:'#f2a600'},
  {k:'fun', n:'Activities', c:'#ee7fac'},
  {k:'fees', n:'Bank fees', c:'#008a17', auto:true},
  {k:'other', n:'Other', c:'#6a4ce2'},
  {k:'unrec', n:'Unrecorded', c:'#ec4647', auto:true},
];
const CURS = ['KWD','INR','JPY','USD'];
const CASH = ['JPY','USD']; // currencies with a tracked cash wallet
const SYM = {KWD:'KD ', INR:'₹', JPY:'¥', USD:'$'};
const APP_VERSION = 'v8';
const PAYK = {cash:'Cash', suica:'Suica', card:'Card', upi:'UPI'};

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { const n = parseFloat(String(v ?? '').replace(/[,\s]/g, '')); return isFinite(n) ? n : NaN; };
const pad = n => String(n).padStart(2, '0');
const isoDate = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const todayISO = () => isoDate(new Date());
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return isoDate(new Date(y, m - 1, d + n)); };
const localDT = ts => { const d = new Date(ts); return isoDate(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const prettyDate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', {weekday:'short', day:'numeric', month:'short'}); };
const timeOf = ts => { const d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const sum = (a, f = x => x.k) => a.reduce((s, x) => s + (f(x) || 0), 0);
const cat = k => CATS.find(c => c.k === k) || CATS[6];
const round = (a, cur) => { const p = cur === 'KWD' ? 1000 : 100; return Math.round(a * p) / p; };

function fmt(a, cur, plain) {
  if (a == null || !isFinite(a)) return '—';
  const v = Math.abs(a);
  const d = cur === 'KWD' ? 3 : ((cur === 'INR' || cur === 'USD') && Math.abs(v - Math.round(v)) > 0.004 ? 2 : 0);
  const s = v.toLocaleString('en-US', {minimumFractionDigits:d, maximumFractionDigits:d});
  const sign = a < -0.0004 ? (plain ? '-' : '−') : '';
  if (plain) return sign + cur + ' ' + s;
  return sign + SYM[cur] + s;
}
const K = a => fmt(a, 'KWD');

// ---------- storage (IndexedDB with localStorage fallback) ----------
const store = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('trippurse', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('kv'); d.createObjectStore('photos'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const op = async (s, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(s, mode); const req = fn(t.objectStore(s));
      t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (s, k) => op(s, 'readonly', x => x.get(k)),
    set: (s, k, v) => op(s, 'readwrite', x => x.put(v, k)),
    del: (s, k) => op(s, 'readwrite', x => x.delete(k)),
    keys: s => op(s, 'readonly', x => x.getAllKeys()),
    clear: s => op(s, 'readwrite', x => x.clear()),
  };
})();

function defaults() {
  return {
    v:1, setup:false, trip:'Tokyo', start:'2026-12-24', nDays:8, budget:300,
    rates:{INR:'', JPY:'', USD:''},
    caps:{food:80, transport:30, shopping:50, stay:60, fun:40, fees:5, other:15},
    open:{cash:{JPY:0, USD:0}, suica:0}, suicaMode:'wallet',
    cards:[], days:[], tx:[], excludeFixed:true,
    presets:[
      {id:uid(), label:'Konbini run', amt:800, cur:'JPY', cat:'food', pay:'cash'},
      {id:uid(), label:'Metro ride', amt:210, cur:'JPY', cat:'transport', pay:'suica'},
      {id:uid(), label:'Vending drink', amt:150, cur:'JPY', cat:'food', pay:'cash'},
      {id:uid(), label:'Chai & snack', amt:60, cur:'INR', cat:'food', pay:'upi'},
    ],
  };
}

let S = defaults();
let saveT = null, lsMode = false;
function save() {
  clearTimeout(saveT);
  stampRates();
  saveT = setTimeout(async () => {
    const json = JSON.parse(JSON.stringify(S));
    if (!lsMode) { try { await store.set('kv', 'state', json); return; } catch (e) { lsMode = true; } }
    try { localStorage.setItem('trippurse.state', JSON.stringify(json)); } catch (e) { toast('Could not save — storage is full or blocked'); }
  }, 150);
}
async function load() {
  let st = null;
  try { st = await store.get('kv', 'state'); } catch (e) { lsMode = true; }
  if (!st) { try { const r = localStorage.getItem('trippurse.state'); if (r) st = JSON.parse(r); } catch (e) {} }
  if (st && typeof st === 'object') S = Object.assign(defaults(), st);
  migrate();
  buildDays();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
}

function migrate() {
  // v2: USD cash wallet replaces the INR cash wallet
  S.rates = Object.assign({INR:'', JPY:'', USD:''}, S.rates);
  const oc = (S.open && S.open.cash) || {};
  S.open = {cash:{JPY:oc.JPY || 0, USD:oc.USD || 0}, suica:(S.open && S.open.suica) || 0};
  stampRates();
}

// ---------- days ----------
function buildDays() {
  const old = Object.fromEntries((S.days || []).map(d => [d.id, d]));
  const n = Math.max(1, Math.min(31, parseInt(S.nDays) || 8));
  S.days = [{id:'pre', cur:'KWD', title:''}];
  for (let i = 1; i <= n; i++) {
    const id = 'd' + i, o = old[id];
    S.days.push({id, n:i, date:addDays(S.start, i - 1), title:o ? o.title : (i === 1 ? 'Mumbai' : 'Tokyo'), cur:o ? o.cur : (i === 1 ? 'INR' : 'JPY')});
  }
  // move entries of removed days to the last day
  const ids = new Set(S.days.map(d => d.id));
  S.tx.forEach(x => { if (!ids.has(x.day)) x.day = S.days[S.days.length - 1].id; });
}
const tripDays = () => S.days.filter(d => d.id !== 'pre');
const dayById = id => S.days.find(d => d.id === id) || S.days[0];
const dayName = d => d.id === 'pre' ? 'Pre-trip' : `Day ${d.n}` + (d.title ? ' – ' + d.title : '');
const dayShort = d => d.id === 'pre' ? 'Pre' : 'D' + d.n;
function dayForDate(iso) {
  const T = tripDays();
  if (!T.length || iso < T[0].date) return 'pre';
  const f = T.find(d => d.date === iso);
  return f ? f.id : T[T.length - 1].id;
}

// ---------- money model ----------
const rate = c => c === 'KWD' ? 1 : num(S.rates[c]);
const toK = (a, c) => { const r = rate(c); return r > 0 ? a / r : 0; };
const conv = (a, from, to) => toK(a, from) * (to === 'KWD' ? 1 : rate(to));
// Each entry keeps the rates in force when it was logged, so changing a rate later only affects new entries.
const xr = (x, c) => c === 'KWD' ? 1 : (x && x.rates && num(x.rates[c]) > 0 ? num(x.rates[c]) : rate(c));
const txToK = (x, a, c) => { const r = xr(x, c); return r > 0 ? a / r : 0; };
const txConv = (x, a, from, to) => txToK(x, a, from) * xr(x, to);
function stampRates(list) {
  for (const x of list || S.tx) {
    x.rates = x.rates || {};
    for (const c of ['INR', 'JPY', 'USD']) if (!(num(x.rates[c]) > 0) && rate(c) > 0) x.rates[c] = rate(c);
  }
}
const cardOf = src => src && src.startsWith('card:') ? S.cards.find(c => c.id === src.slice(5)) : null;
const srcOf = x => x.t === 'exp' ? x.pay : x.from;
const payKind = p => !p ? 'other' : p.startsWith('card:') ? 'card' : p.startsWith('cash') ? 'cash' : p;
const payName = p => { const c = cardOf(p); return c ? c.name : p === 'cashUSD' ? 'USD cash' : p === 'other' ? 'Exchange / other' : (PAYK[p] || p); };
function needsSettle(x) {
  const c = cardOf(srcOf(x));
  return !!c && !c.preloaded && c.settle !== x.cur;
}
const atRate = x => { const c = cardOf(srcOf(x)); return c ? txConv(x, x.amt, x.cur, c.settle) : 0; };
function feeK(x) {
  if (!needsSettle(x) || x.settled == null || x.settled === '') return 0;
  const c = cardOf(srcOf(x));
  return txToK(x, num(x.settled) - atRate(x), c.settle);
}
const isPending = x => needsSettle(x) && (x.settled == null || x.settled === '');

// Every amount that counts as spending, in KWD.
function lines() {
  const L = [];
  for (const x of S.tx) {
    const src = srcOf(x);
    if (x.t === 'exp') L.push({x, day:x.day, cat:x.cat, k:txToK(x, x.amt, x.cur), pay:payKind(src), fixed:!!x.fixed});
    const f = feeK(x);
    if (f) L.push({x, day:x.day, cat:'fees', k:f, pay:payKind(src), fixed:false, fee:'fx'});
    if (x.t === 'xfer' && x.from === 'cashUSD' && num(x.fromAmt) > 0 && xr(x, 'USD') > 0 && xr(x, x.cur) > 0) {
      const k = txToK(x, num(x.fromAmt), 'USD') - txToK(x, x.amt, x.cur);
      if (Math.abs(k) > 0.0005) L.push({x, day:x.day, cat:'fees', k, pay:'cash', fixed:false, fee:'fx'});
    }
    if (x.t === 'xfer' && num(x.fee) > 0) L.push({x, day:x.day, cat:'fees', k:txToK(x, num(x.fee), x.cur), pay:payKind(src), fixed:false, fee:'atm'});
  }
  return L;
}
function balances() {
  const b = {cash:{JPY:num(S.open.cash.JPY) || 0, USD:num(S.open.cash.USD) || 0}, suica:num(S.open.suica) || 0};
  for (const x of S.tx) {
    if (x.t === 'exp') {
      if (x.pay === 'cash' && x.cur in b.cash) b.cash[x.cur] -= x.amt;
      if (x.pay === 'suica') b.suica -= x.amt;
    } else {
      if (x.to === 'cash' && x.cur in b.cash) b.cash[x.cur] += x.amt;
      if (x.to === 'suica') b.suica += x.amt;
      if (x.from === 'cash' && x.cur in b.cash) b.cash[x.cur] -= x.amt + (num(x.fee) || 0);
      if (x.from === 'cashUSD') b.cash.USD -= num(x.fromAmt) || 0;
    }
  }
  return b;
}
function stats() {
  const L = lines(), T = tripDays(), td = todayISO();
  const before = !T.length || td < T[0].date, after = T.length && td > T[T.length - 1].date;
  const idx = before ? -1 : after ? T.length : T.findIndex(d => d.date === td);
  const dIdx = id => T.findIndex(d => d.id === id);
  const fixedish = l => S.excludeFixed && (l.day === 'pre' || l.fixed);
  const spent = sum(L), budget = num(S.budget) || 0;
  const todayId = idx >= 0 && idx < T.length ? T[idx].id : null;
  const varToday = sum(L.filter(l => !fixedish(l) && l.day === todayId));
  const fixedAll = sum(L.filter(fixedish));
  const prior = l => l.day === 'pre' || (dIdx(l.day) > -1 && dIdx(l.day) < Math.max(idx, 0));
  const pool = S.excludeFixed
    ? budget - fixedAll - sum(L.filter(l => !fixedish(l) && prior(l)))
    : budget - sum(L.filter(l => prior(l)));
  const daysLeft = before ? T.length : after ? 0 : T.length - idx;
  const allowance = daysLeft ? pool / daysLeft : null;
  const spentToday = S.excludeFixed ? varToday : sum(L.filter(l => l.day === todayId));
  const safe = allowance == null ? null : allowance - (todayId ? spentToday : 0);
  const elapsed = before ? 0 : after ? T.length : idx + 1;
  const tripVar = sum(L.filter(l => !fixedish(l) && dIdx(l.day) > -1 && dIdx(l.day) < elapsed));
  const missing = before ? [] : T.filter((d, i) => i < (after ? T.length : idx) && !S.tx.some(x => x.day === d.id));
  return {L, spent, budget, remaining:budget - spent, before, after, idx, todayId, daysLeft, allowance, safe, spentToday, elapsed, dailyAvg:elapsed ? tripVar / elapsed : 0, missing, fixedAll};
}

// ---------- UI state ----------
let view = 'home';
let lastDeleted = null, toastT = null, deferredInstall = null;
let installHidden = false;
try { installHidden = localStorage.getItem('trippurse.hideInstall') === '1'; } catch (e) {}
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; render(); });

function toast(msg, undo) {
  $('#tmsg').textContent = msg; $('#tundo').hidden = !undo; $('#toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; }, undo ? 6000 : 2600);
}
$('#tundo').addEventListener('click', () => {
  if (!lastDeleted) return;
  S.tx.push(...lastDeleted); lastDeleted = null; save(); render(); $('#toast').hidden = true;
});

function go(v) { view = v; closeSheet(); render(); scrollTo(0, 0); }
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) go(b.dataset.v); });
$('#addbtn').addEventListener('click', () => openEntry());
$('#gear').addEventListener('click', () => go('settings'));

function render() {
  const main = $('#main');
  $('#title').textContent = view === 'settings' && !S.setup ? 'Set up your trip' : (S.trip || 'TripPurse');
  $('#tabs').hidden = !S.setup;
  $('#gear').hidden = !S.setup;
  document.querySelectorAll('#tabs button[data-v]').forEach(b => { if (b.dataset.v === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  if (!S.setup) { view = 'settings'; main.innerHTML = installHTML(true) + settingsHTML(true); bindSettings(); bindInstall(); return; }
  if (view === 'home') { main.innerHTML = homeHTML(); bindInstall(); }
  else if (view === 'days') { main.innerHTML = daysHTML(); bindDays(); }
  else if (view === 'wallets') main.innerHTML = walletsHTML();
  else if (view === 'insights') main.innerHTML = insightsHTML();
  else if (view === 'settings') { main.innerHTML = settingsHTML(false); bindSettings(); }
}

// ---------- install guide ----------
const SHARE_IC = '<svg class="shareic" viewBox="0 0 24 24" fill="none" stroke="#1a73e8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
function installHTML(force) {
  if (standalone() || (installHidden && !force)) return '';
  if (deferredInstall) return `<div class="install"><b>Install TripPurse</b><p class="small mute" style="margin:4px 0 10px">Opens full-screen from your home screen and works offline.</p><button class="btn primary block" data-act="install">Install app</button></div>`;
  if (isIOS) return `<div class="install">${force ? '' : '<button class="x" data-act="hideinstall" aria-label="Hide">✕</button>'}<b>Add TripPurse to your Home Screen</b>
    <ol class="small"><li>Open this page in <b>Safari</b>.</li><li>Tap the Share button ${SHARE_IC} at the bottom of the screen.</li><li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open TripPurse from its new icon. It then works offline, even in airplane mode.</li></ol>
    <p class="small mute" style="margin:6px 0 0">Your data stays on this iPhone. Make a JSON backup now and then (Settings → Backup).</p></div>`;
  return force ? '' : `<div class="install"><button class="x" data-act="hideinstall" aria-label="Hide">✕</button><b>Tip:</b> <span class="small">use your browser's "Install app" or "Add to Home Screen" to open TripPurse like an app.</span></div>`;
}
function bindInstall() {
  $('#main').querySelectorAll('[data-act=install]').forEach(b => b.onclick = async () => { const p = deferredInstall; deferredInstall = null; if (p) { p.prompt(); try { await p.userChoice; } catch (e) {} } render(); });
  $('#main').querySelectorAll('[data-act=hideinstall]').forEach(b => b.onclick = () => { installHidden = true; try { localStorage.setItem('trippurse.hideInstall', '1'); } catch (e) {} render(); });
}

// ---------- rows ----------
function rowHTML(x, showDay) {
  const d = dayById(x.day);
  if (x.t === 'xfer') {
    const to = x.note || (x.to === 'suica' ? 'Suica top-up' : x.from === 'cashUSD' ? 'Exchanged to yen' : (x.cur + ' cash'));
    const fee = num(x.fee) > 0 ? ` · fee ${fmt(num(x.fee), x.cur)}` : '';
    const pend = isPending(x) ? '<span class="badge">Pending</span>' : (needsSettle(x) ? '<span class="badge ok">Settled</span>' : '');
    return `<button class="row xfer" data-tx="${esc(x.id)}"><span class="dot">⇄</span><span><span class="t">${esc(to)}${pend}</span><span class="s">from ${esc(payName(x.from))}${x.from === 'cashUSD' && num(x.fromAmt) > 0 ? ' ' + fmt(num(x.fromAmt), 'USD') : ''}${fee}${showDay ? ' · ' + esc(dayShort(d)) : ''} · ${timeOf(x.ts)}</span></span><span class="a">${fmt(x.amt, x.cur)}<small>transfer</small></span></button>`;
  }
  const c = cat(x.cat);
  const pend = isPending(x) ? '<span class="badge">Pending</span>' : (needsSettle(x) ? '<span class="badge ok">Settled</span>' : '');
  const fee = feeK(x);
  const sub = [payName(x.pay), showDay ? dayShort(d) : null, timeOf(x.ts), x.photo ? '📎' : null].filter(Boolean).join(' · ');
  const k = txToK(x, x.amt, x.cur) + fee;
  return `<button class="row" data-tx="${esc(x.id)}"><span class="dot" style="background:${c.c}">${esc(c.n[0])}</span><span><span class="t">${esc(x.note || c.n)}${pend}</span><span class="s">${esc(x.note ? c.n + ' · ' : '')}${esc(sub)}</span></span><span class="a">${fmt(x.amt, x.cur)}${x.cur !== 'KWD' ? `<small>${K(k)}</small>` : (fee ? `<small>+${K(fee)} fee</small>` : '')}</span></button>`;
}
document.addEventListener('click', e => {
  const r = e.target.closest('[data-tx]'); if (!r) return;
  const x = S.tx.find(t => t.id === r.dataset.tx); if (!x) return;
  x.t === 'xfer' ? openTransfer(x.to, x) : openEntry(x);
});

// ---------- home ----------
function homeHTML() {
  const st = stats(), b = balances();
  const pct = st.budget > 0 ? Math.min(100, st.spent / st.budget * 100) : 0;
  const over = st.remaining < 0;
  let safeBlock;
  if (st.after) safeBlock = `<div class="mute small">Trip finished</div><div class="mid">${over ? 'Over by ' + K(-st.remaining) : K(st.remaining) + ' left'}</div>`;
  else if (st.before) safeBlock = `<div class="mute small">Daily allowance for ${st.daysLeft} days</div><div class="mid ${st.allowance < 0 ? 'neg' : ''}">${K(st.allowance)}</div><div class="small mute">Trip starts ${prettyDate(tripDays()[0].date)}</div>`;
  else safeBlock = `<div class="mute small">Safe to spend today</div><div class="mid ${st.safe < 0 ? 'neg' : 'pos'}">${K(st.safe)}</div><div class="small mute">${K(st.spentToday)} spent today of ${K(st.allowance)} · ${st.daysLeft} day${st.daysLeft === 1 ? '' : 's'} left${S.excludeFixed ? ' · fixed costs excluded' : ''}</div>`;
  const pending = S.tx.filter(isPending);
  const T = tripDays();
  const pace = st.before ? `Starts in ${Math.round((new Date(T[0].date + 'T00:00') - new Date(todayISO() + 'T00:00')) / 864e5)} days` : st.after ? `All ${T.length} days done` : `Day ${st.idx + 1} of ${T.length}`;
  const recent = [...S.tx].sort((a, c) => c.ts - a.ts).slice(0, 6);
  return `${installHTML(false)}
  <section class="card hero">
    <div class="split"><span class="mute">Spent</span><span class="mute">Budget ${K(st.budget)}</span></div>
    <div class="big">${K(st.spent)}</div>
    <div class="bar ${over ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    <div class="split"><span>${over ? `<b>${K(-st.remaining)}</b> over budget` : `<b>${K(st.remaining)}</b> remaining`}</span><span class="mute">${Math.round(pct)}% used</span></div>
  </section>
  <section class="card"><div class="safe"><div>${safeBlock}</div></div>
    <div class="split small mute" style="margin-top:10px"><span>${pace}</span><span>Daily average ${K(st.dailyAvg)}</span></div>
    ${num(S.open.cash.USD) > 0 && !(rate('USD') > 0) ? '<div class="nudge">Add your USD rate (1 KWD = … USD) in ⚙️ Settings so your dollars are converted.</div>' : ''}
    ${st.missing.length ? `<div class="nudge">Nothing logged yet for ${st.missing.map(d => esc(dayName(d))).join(', ')}. Add what you remember:<div class="btns">${st.missing.slice(0, 3).map(d => `<button class="btn" data-addto="${d.id}">+ Day ${d.n}</button>`).join('')}</div></div>` : ''}
    ${S.tx.length >= 5 && (!S.lastBackup || Date.now() - S.lastBackup > 3 * 864e5) ? `<div class="nudge">${S.lastBackup ? 'Last backup ' + Math.floor((Date.now() - S.lastBackup) / 864e5) + ' days ago.' : 'No backup yet.'} Your data lives only on this phone.<div class="btns"><button class="btn dark" data-act="backup">Back up now</button></div></div>` : ''}
  </section>
  <div class="strip">
    <button data-go="wallets"><span>Cash yen</span><b>${fmt(b.cash.JPY, 'JPY')}</b></button>
    <button data-go="wallets"><span>Cash dollars</span><b>${fmt(b.cash.USD, 'USD')}</b></button>
    <button data-go="wallets"><span>Suica</span><b>${fmt(b.suica, 'JPY')}</b></button>
  </div>
  ${pending.length ? `<button class="btn block" data-go="wallets" style="margin-bottom:12px">${pending.length} card payment${pending.length === 1 ? '' : 's'} waiting to settle →</button>` : ''}
  ${S.presets.length ? `<h2>Quick add</h2><div class="presets">${S.presets.map(p => `<button data-preset="${esc(p.id)}"><b>${esc(p.label)}</b><small>${fmt(p.amt, p.cur)} · ${esc(payName(p.pay))}</small></button>`).join('')}</div>` : ''}
  <h2>Latest expenses</h2>
  <div class="list">${recent.length ? recent.map(x => rowHTML(x, true)).join('') : '<div class="empty">Nothing yet. Tap the orange + to log your first expense.</div>'}</div>`;
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
  if (e.target.closest('[data-act=backup]')) { exportJSON(); return; }
  const p = e.target.closest('[data-preset]'); if (!p) return;
  const pr = S.presets.find(x => x.id === p.dataset.preset); if (!pr) return;
  closeSheet();
  const now = Date.now();
  let pay = pr.pay;
  if (pay.startsWith('card:') && !cardOf(pay)) pay = 'cash';
  const x = {id:uid(), t:'exp', ts:now, day:dayForDate(todayISO()), amt:pr.amt, cur:pr.cur, cat:pr.cat, pay, note:pr.label, fixed:false};
  S.tx.push(x); save(); render();
  lastDeleted = null;
  toast(`Added ${pr.label} ${fmt(pr.amt, pr.cur)}`, false);
  $('#tundo').hidden = false; $('#tundo').onclick = () => { S.tx = S.tx.filter(t => t.id !== x.id); save(); render(); $('#toast').hidden = true; $('#tundo').onclick = null; };
});

// ---------- days view ----------
let dq = '', dfilter = '';
function filterOpts() {
  return [['', 'Everything'], ...CATS.map(c => ['cat:' + c.k, c.n]), ['pay:cash', 'Paid with cash'], ['pay:suica', 'Paid with Suica'], ['pay:upi', 'Paid with UPI'],
    ...S.cards.map(c => ['src:card:' + c.id, 'Paid with ' + (c.name || 'card')]), ['pending', 'Pending card payments'], ['photo', 'Has a receipt photo'], ['xfer', 'Transfers only']];
}
function matches(x) {
  if (dfilter) {
    const [k, v] = [dfilter.split(':')[0], dfilter.slice(dfilter.indexOf(':') + 1)];
    if (k === 'cat' && !(x.t === 'exp' && x.cat === v) && !(v === 'fees' && feeK(x))) return false;
    if (k === 'pay' && payKind(srcOf(x)) !== v) return false;
    if (k === 'src' && srcOf(x) !== v) return false;
    if (dfilter === 'pending' && !isPending(x)) return false;
    if (dfilter === 'photo' && !x.photo) return false;
    if (dfilter === 'xfer' && x.t !== 'xfer') return false;
  }
  if (dq) {
    const hay = [x.note, x.t === 'exp' ? cat(x.cat).n : 'transfer', payName(srcOf(x)), dayName(dayById(x.day)), String(x.amt), x.cur].join(' ').toLowerCase();
    if (!dq.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
  }
  return true;
}
function searchResultsHTML() {
  const items = S.tx.filter(matches).sort((a, c) => c.ts - a.ts);
  const ids = new Set(items.map(x => x.id));
  const tot = sum(lines().filter(l => ids.has(l.x.id) && (dfilter.startsWith('cat:') ? l.cat === dfilter.slice(4) : true)));
  return `<div class="list"><div class="dayh"><span><b>${items.length} match${items.length === 1 ? '' : 'es'}</b></span><span class="tot">${K(tot)}</span></div>
    ${items.length ? items.map(x => rowHTML(x, true)).join('') : '<div class="empty">Nothing matches.</div>'}</div>`;
}
function bindDays() {
  const q = $('#dq'), f = $('#dfilter'); if (!q) return;
  const upd = () => { dq = q.value.trim(); dfilter = f.value; $('#dres').innerHTML = (dq || dfilter) ? searchResultsHTML() : dayListHTML(); $('#dclear').hidden = !(dq || dfilter); };
  q.addEventListener('input', upd); f.addEventListener('change', upd);
  $('#dclear').addEventListener('click', () => { q.value = ''; f.value = ''; upd(); });
}
function daysHTML() {
  return `<div class="card" style="padding:12px">
    <input class="f" id="dq" type="search" placeholder="Search notes, places, amounts…" value="${esc(dq)}" autocomplete="off" enterkeyhint="search">
    <div class="two" style="margin-top:8px;grid-template-columns:minmax(0,1fr) auto"><select class="f" id="dfilter" aria-label="Filter">${filterOpts().map(([v, n]) => `<option value="${esc(v)}" ${v === dfilter ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
    <button class="btn" id="dclear" ${dq || dfilter ? '' : 'hidden'}>Clear</button></div></div>
    <div id="dres">${dq || dfilter ? searchResultsHTML() : dayListHTML()}</div>`;
}
function dayListHTML() {
  const td = todayISO();
  return S.days.map(d => {
    const items = S.tx.filter(x => x.day === d.id).sort((a, c) => a.ts - c.ts);
    const tot = sum(lines().filter(l => l.day === d.id));
    const isToday = d.date === td;
    const past = d.date && d.date < td;
    return `<div class="list ${isToday ? 'today' : ''}">
      <div class="dayh"><button data-dayedit="${d.id}"><b>${esc(dayName(d))}</b><div class="small mute">${d.date ? prettyDate(d.date) + ' · ' : 'Paid before you leave · '}${d.cur}${isToday ? ' · Today' : ''} ✎</div></button><span class="tot">${K(tot)}</span></div>
      ${items.length ? items.map(x => rowHTML(x, false)).join('') : `<div class="empty">${past ? 'Nothing logged for this day.' : 'No entries yet.'}</div>`}
      <button class="addday" data-addto="${d.id}">+ Add to ${esc(d.id === 'pre' ? 'Pre-trip' : 'Day ' + d.n)}</button>
    </div>`;
  }).join('');
}
document.addEventListener('click', e => {
  const a = e.target.closest('[data-addto]'); if (a) { openEntry(null, a.dataset.addto); return; }
  const de = e.target.closest('[data-dayedit]'); if (de) openDayEdit(de.dataset.dayedit);
});
function openDayEdit(id) {
  const d = dayById(id);
  if (id === 'pre') { toast('Pre-trip holds bookings paid before departure'); return; }
  openSheet(`<div class="sheet-h"><b>Day ${d.n} · ${prettyDate(d.date)}</b><button data-close>Done</button></div>
    <label class="lbl" for="dt">Title</label><input class="f" id="dt" value="${esc(d.title)}" placeholder="e.g. Shibuya" maxlength="40">
    <label class="lbl">Default currency for new expenses</label><div class="seg" id="dc">${CURS.map(c => `<button data-c="${c}" aria-pressed="${c === d.cur}">${c}</button>`).join('')}</div>`, sh => {
    sh.querySelector('#dt').addEventListener('input', e => { d.title = e.target.value.trim(); save(); });
    sh.querySelector('#dc').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; d.cur = b.dataset.c; sh.querySelectorAll('#dc button').forEach(x => x.setAttribute('aria-pressed', x === b)); save(); });
  }, () => render());
}

// ---------- sheet ----------
let onSheetClose = null;
function openSheet(html, mount, onClose) {
  const sh = $('#sheet'); sh.innerHTML = html; sh.hidden = false; $('#backdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  onSheetClose = onClose || null;
  sh.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeSheet));
  sh.scrollTop = 0;
  mount && mount(sh);
}
function closeSheet() {
  const sh = $('#sheet'); if (sh.hidden) return;
  sh.hidden = true; $('#backdrop').hidden = true; sh.innerHTML = ''; document.body.style.overflow = '';
  const f = onSheetClose; onSheetClose = null; f && f();
}
$('#backdrop').addEventListener('click', closeSheet);

// ---------- expense entry ----------
let lastPay = {};
try { lastPay = JSON.parse(localStorage.getItem('trippurse.lastPay') || '{}'); } catch (e) {}
function payOpts(cur) {
  const o = cur === 'INR' ? [] : [{id:'cash', n:'Cash'}];
  if (cur === 'JPY') o.push({id:'suica', n:'Suica'});
  if (cur === 'INR') o.push({id:'upi', n:'UPI'});
  S.cards.forEach(c => o.push({id:'card:' + c.id, n:c.name || 'Card'}));
  return o;
}
function openEntry(x, dayId) {
  const edit = !!x;
  const dId = edit ? x.day : (dayId || dayForDate(todayISO()));
  const st = {
    amt: edit ? String(x.amt) : '', cur: edit ? x.cur : dayById(dId).cur, cat: edit ? x.cat : null,
    pay: edit ? x.pay : null, note: edit ? x.note || '' : '', day: dId,
    ts: edit ? x.ts : (dayId && dayById(dayId).date && dayById(dayId).date !== todayISO() ? new Date(dayById(dayId).date + 'T12:00').getTime() : Date.now()),
    fixed: edit ? !!x.fixed : dId === 'pre', fixedTouched: edit, photo: edit ? x.photo || null : null, newPhoto: null,
    settled: edit && x.settled != null ? String(x.settled) : '',
  };
  if (!st.pay) st.pay = lastPay[st.cur] && payOpts(st.cur).some(p => p.id === lastPay[st.cur]) ? lastPay[st.cur] : null;
  const catsManual = CATS.filter(c => !c.auto || (edit && c.k === x.cat));
  openSheet(`<div class="sheet-h"><button data-close>Cancel</button><b>${edit ? 'Edit expense' : 'Add expense'}</b><button id="e-save" style="color:var(--accent)">Save</button></div>
    ${!edit && S.presets.length ? `<div class="presets" style="margin-bottom:8px">${S.presets.map(p => `<button data-preset="${esc(p.id)}"><b>${esc(p.label)}</b><small>${fmt(p.amt, p.cur)}</small></button>`).join('')}</div>` : ''}
    <div class="amtrow cam3"><input class="f" id="e-amt" inputmode="decimal" enterkeyhint="done" placeholder="0" value="${esc(st.amt)}" aria-label="Amount" autocomplete="off"><label class="cambtn" id="e-cambtn" aria-label="Add receipt photo"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg><img id="e-camthumb" alt="" hidden><input type="file" accept="image/*" id="e-cam"></label><div class="seg" id="e-cur">${CURS.map(c => `<button data-c="${c}" aria-pressed="${c === st.cur}">${c}</button>`).join('')}</div></div>
    <div class="conv" id="e-conv"></div>
    <span class="lbl">Category</span><div class="chips" id="e-cat">${catsManual.map(c => `<button data-c="${c.k}" aria-pressed="${c.k === st.cat}"><i style="background:${c.c}"></i>${c.n}</button>`).join('')}</div>
    <span class="lbl">Paid with</span><div class="chips" id="e-pay"></div>
    <div id="e-settle"></div>
    <details class="more" ${edit && (x.note || x.photo) ? 'open' : ''}><summary>Note, receipt, day &amp; time</summary>
      <label class="lbl" for="e-note">Note</label><input class="f" id="e-note" value="${esc(st.note)}" placeholder="e.g. Ichiran ramen" maxlength="80">
      <span class="lbl">Receipt photo</span>
      <div class="btns" style="margin-top:0"><label class="btn photo-btn">📷 ${st.photo ? 'Replace photo' : 'Add photo'}<input type="file" accept="image/*" id="e-photo"></label>${st.photo ? '<button class="btn danger" id="e-rmphoto">Remove</button>' : ''}</div>
      <img class="thumb" id="e-thumb" alt="" hidden>
      <div class="two"><div><label class="lbl" for="e-day">Day</label><select class="f" id="e-day">${S.days.map(d => `<option value="${d.id}" ${d.id === st.day ? 'selected' : ''}>${esc(d.id === 'pre' ? 'Pre-trip' : 'Day ' + d.n + (d.title ? ' – ' + d.title : ''))}</option>`).join('')}</select></div>
      <div><label class="lbl" for="e-ts">Date &amp; time</label><input class="f" type="datetime-local" id="e-ts" value="${localDT(st.ts)}"></div></div>
      <label class="check"><input type="checkbox" id="e-fixed" ${st.fixed ? 'checked' : ''}> Fixed cost (hotel, pass, booking) — left out of “safe to spend today”</label>
    </details>
    <div class="btns">${edit ? '<button class="btn danger" id="e-del">Delete</button>' : ''}<button class="btn primary" id="e-save2">${edit ? 'Save changes' : 'Add expense'}</button></div>`, sh => {
    const amtEl = sh.querySelector('#e-amt');
    const drawPay = () => {
      const opts = payOpts(st.cur);
      if (st.pay && !opts.some(o => o.id === st.pay)) st.pay = null;
      sh.querySelector('#e-pay').innerHTML = opts.map(o => `<button data-p="${esc(o.id)}" aria-pressed="${o.id === st.pay}">${esc(o.n)}</button>`).join('');
      drawConv();
    };
    const drawConv = () => {
      const a = num(amtEl.value);
      let t = '';
      if (a > 0 && st.cur !== 'KWD') t = xr(edit ? x : null, st.cur) > 0 ? `≈ ${K(txToK(edit ? x : null, a, st.cur))} at ${edit && x.rates && num(x.rates[st.cur]) > 0 ? 'the rate when logged (1 KWD = ' + num(x.rates[st.cur]) + ' ' + st.cur + ')' : 'your rate'}` : 'Set your exchange rates in Settings';
      sh.querySelector('#e-conv').textContent = t;
      const tmp = {t:'exp', pay:st.pay, cur:st.cur, amt:a || 0, rates:edit ? x.rates : null};
      const box = sh.querySelector('#e-settle');
      if (st.pay && needsSettle(tmp)) {
        const c = cardOf(st.pay);
        if (edit) {
          box.innerHTML = `<label class="lbl" for="e-set">Settled on statement (${c.settle}) — leave empty while pending</label><input class="f" id="e-set" inputmode="decimal" value="${esc(st.settled)}" placeholder="${a > 0 ? fmt(atRate(tmp), c.settle, true).replace(/^\S+ /, '') : ''}"><p class="note" id="e-fee"></p>`;
          const se = box.querySelector('#e-set');
          const showFee = () => { const s = num(se.value); box.querySelector('#e-fee').textContent = s > 0 && a > 0 ? `At your rate ${fmt(atRate(tmp), c.settle)} → bank fee ${fmt(s - atRate(tmp), c.settle)} (${K(toK(s - atRate(tmp), c.settle))})` : `At your rate: ${fmt(atRate(tmp), c.settle)}`; };
          se.addEventListener('input', () => { st.settled = se.value; showFee(); }); showFee();
        } else box.innerHTML = `<p class="note warn">Saved as Pending at your rate. Enter the final ${c.settle} amount from your statement later (Wallets → Cards).</p>`;
      } else box.innerHTML = '';
    };
    amtEl.addEventListener('input', drawConv);
    sh.querySelector('#e-cur').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.cur = b.dataset.c; sh.querySelectorAll('#e-cur button').forEach(x => x.setAttribute('aria-pressed', x === b)); if (!edit && lastPay[st.cur]) st.pay = lastPay[st.cur]; drawPay(); });
    sh.querySelector('#e-cat').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.cat = b.dataset.c; sh.querySelectorAll('#e-cat button').forEach(x => x.setAttribute('aria-pressed', x === b)); if (!st.fixedTouched) { st.fixed = st.cat === 'stay' || st.day === 'pre'; sh.querySelector('#e-fixed').checked = st.fixed; } });
    sh.querySelector('#e-pay').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.pay = b.dataset.p; sh.querySelectorAll('#e-pay button').forEach(x => x.setAttribute('aria-pressed', x === b)); drawConv(); });
    sh.querySelector('#e-fixed').addEventListener('change', e => { st.fixed = e.target.checked; st.fixedTouched = true; });
    sh.querySelector('#e-day').addEventListener('change', e => { st.day = e.target.value; const d = dayById(st.day); if (!st.fixedTouched) { st.fixed = st.day === 'pre' || st.cat === 'stay'; sh.querySelector('#e-fixed').checked = st.fixed; } if (d.date) { const t = new Date(st.ts); sh.querySelector('#e-ts').value = d.date + 'T' + pad(t.getHours()) + ':' + pad(t.getMinutes()); st.ts = new Date(sh.querySelector('#e-ts').value).getTime(); } });
    sh.querySelector('#e-ts').addEventListener('change', e => { const t = new Date(e.target.value).getTime(); if (isFinite(t)) { st.ts = t; const nd = dayForDate(isoDate(new Date(t))); if (st.day !== 'pre' || nd !== 'pre') { st.day = nd; sh.querySelector('#e-day').value = nd; } } });
    const thumb = sh.querySelector('#e-thumb'), camThumb = sh.querySelector('#e-camthumb'), camBtn = sh.querySelector('#e-cambtn');
    const showPhoto = b => {
      if (!b) { thumb.hidden = true; camThumb.hidden = true; camBtn.classList.remove('has'); camBtn.setAttribute('aria-label', 'Add receipt photo'); return; }
      const u = URL.createObjectURL(b); thumb.src = u; camThumb.src = u; thumb.hidden = false; camThumb.hidden = false;
      camBtn.classList.add('has'); camBtn.setAttribute('aria-label', 'Replace receipt photo');
    };
    if (st.photo) store.get('photos', st.photo).then(b => { if (b) showPhoto(b); }).catch(() => {});
    const onPick = async e => {
      const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
      try { st.newPhoto = await compress(f); showPhoto(st.newPhoto); toast('Receipt attached'); } catch (err) { toast('Could not read that photo'); }
    };
    sh.querySelector('#e-photo').addEventListener('change', onPick);
    sh.querySelector('#e-cam').addEventListener('change', onPick);
    const rm = sh.querySelector('#e-rmphoto'); if (rm) rm.addEventListener('click', () => { st.photo = null; st.newPhoto = null; showPhoto(null); rm.remove(); });
    const doSave = async () => {
      const a = num(amtEl.value);
      if (!(a > 0)) { amtEl.focus(); toast('Enter an amount'); return; }
      if (!st.cat) { toast('Pick a category'); sh.querySelector('#e-cat').scrollIntoView({block:'center', behavior:'smooth'}); return; }
      if (!st.pay) { toast('Pick how you paid'); sh.querySelector('#e-pay').scrollIntoView({block:'center', behavior:'smooth'}); return; }
      const t = x || {id:uid(), t:'exp'};
      const oldPhoto = t.photo;
      Object.assign(t, {amt:round(a, st.cur), cur:st.cur, cat:st.cat, pay:st.pay, note:sh.querySelector('#e-note').value.trim(), day:st.day, ts:st.ts, fixed:st.fixed});
      const tmp = {t:'exp', pay:t.pay, cur:t.cur, amt:t.amt, rates:t.rates};
      t.settled = needsSettle(tmp) && num(st.settled) > 0 ? num(st.settled) : null;
      if (st.newPhoto) { const pid = uid(); try { await store.set('photos', pid, st.newPhoto); t.photo = pid; } catch (e) { toast('Photo could not be saved'); } }
      else t.photo = st.photo;
      if (oldPhoto && oldPhoto !== t.photo) store.del('photos', oldPhoto).catch(() => {});
      if (!edit) S.tx.push(t);
      lastPay[t.cur] = t.pay; try { localStorage.setItem('trippurse.lastPay', JSON.stringify(lastPay)); } catch (e) {}
      save(); closeSheet(); render();
      toast(edit ? 'Saved' : `Added ${fmt(t.amt, t.cur)}`);
    };
    sh.querySelector('#e-save').addEventListener('click', doSave);
    sh.querySelector('#e-save2').addEventListener('click', doSave);
    amtEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); amtEl.blur(); } });
    const del = sh.querySelector('#e-del'); if (del) del.addEventListener('click', () => removeTx(x));
    drawPay();
    if (!edit) setTimeout(() => amtEl.focus(), 60);
  });
}
function removeTx(x) {
  S.tx = S.tx.filter(t => t.id !== x.id);
  lastDeleted = [x]; save(); closeSheet(); render();
  $('#tundo').onclick = null;
  toast(`Deleted ${fmt(x.amt, x.cur)}`, true);
}
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const s = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', 0.72));
  } finally { URL.revokeObjectURL(url); }
}

// ---------- transfers (ATM / exchange / Suica top-up) ----------
function openTransfer(to, x, pre) {
  pre = pre || {};
  const edit = !!x;
  const st = {to:edit ? x.to : to, cur:edit ? x.cur : (to === 'suica' ? 'JPY' : (pre.cur || 'JPY')),
    from:edit ? x.from : pre.from ? pre.from : (to === 'suica' ? (S.suicaMode === 'physical' ? 'cash' : (S.cards[0] ? 'card:' + S.cards[0].id : 'cash')) : (S.cards[0] ? 'card:' + S.cards[0].id : 'other')),
    day:edit ? x.day : dayForDate(todayISO()), ts:edit ? x.ts : Date.now()};
  const fromOpts = () => {
    const o = [];
    if (st.to === 'suica') o.push({id:'cash', n:'Cash (yen)'});
    S.cards.forEach(c => o.push({id:'card:' + c.id, n:c.name}));
    if (st.to === 'cash' && st.cur === 'JPY') o.push({id:'cashUSD', n:'USD cash'});
    if (st.to === 'cash') o.push({id:'other', n:'Exchange counter / brought'});
    return o;
  };
  openSheet(`<div class="sheet-h"><button data-close>Cancel</button><b>${st.to === 'suica' ? 'Top up Suica' : 'ATM / exchange'}</b><button id="x-save" style="color:var(--accent)">Save</button></div>
    <p class="note">${st.to === 'suica' ? 'A top-up moves money into Suica. It is not spending; rides are counted when you check the balance.' : 'Moves money into your cash wallet. It is not spending; an ATM fee goes to Bank fees. Exchanging USD cash: pick “USD cash”, and any loss against your rates goes to Bank fees.'}</p>
    <div class="amtrow" style="margin-top:10px"><input class="f" id="x-amt" inputmode="decimal" placeholder="0" value="${edit ? esc(x.amt) : ''}" aria-label="Amount">${st.to === 'cash' ? `<div class="seg" id="x-cur">${CASH.map(c => `<button data-c="${c}" aria-pressed="${c === st.cur}">${c}</button>`).join('')}</div>` : '<div class="seg"><button aria-pressed="true">JPY</button></div>'}</div>
    <span class="lbl">From</span><div class="chips" id="x-from"></div>
    <div id="x-usdbox"><label class="lbl" for="x-usd">USD handed over</label><input class="f" id="x-usd" inputmode="decimal" placeholder="0" value="${edit && num(x.fromAmt) > 0 ? esc(x.fromAmt) : ''}"><p class="note" id="x-usdnote"></p></div>
    <div id="x-feebox"><label class="lbl" for="x-fee">ATM / exchange fee charged (optional, in <span id="x-feecur">${st.cur}</span>)</label><input class="f" id="x-fee" inputmode="decimal" placeholder="0" value="${edit && num(x.fee) > 0 ? esc(x.fee) : ''}"></div>
    <div id="x-settle"></div>
    <label class="lbl" for="x-note">Note (optional)</label><input class="f" id="x-note" value="${edit ? esc(x.note || '') : ''}" placeholder="e.g. 7-Eleven ATM, Shinjuku" maxlength="80">
    <div class="two"><div><label class="lbl" for="x-day">Day</label><select class="f" id="x-day">${S.days.map(d => `<option value="${d.id}" ${d.id === st.day ? 'selected' : ''}>${d.id === 'pre' ? 'Pre-trip' : 'Day ' + d.n}</option>`).join('')}</select></div>
    <div><label class="lbl" for="x-ts">Date &amp; time</label><input class="f" type="datetime-local" id="x-ts" value="${localDT(st.ts)}"></div></div>
    <div class="btns">${edit ? '<button class="btn danger" id="x-del">Delete</button>' : ''}<button class="btn primary" id="x-save2">${edit ? 'Save changes' : 'Save transfer'}</button></div>`, sh => {
    const draw = () => {
      const o = fromOpts(); if (!o.some(p => p.id === st.from)) st.from = o[0] ? o[0].id : 'other';
      sh.querySelector('#x-from').innerHTML = o.map(p => `<button data-p="${esc(p.id)}" aria-pressed="${p.id === st.from}">${esc(p.n)}</button>`).join('');
      sh.querySelector('#x-feecur').textContent = st.cur;
      const a = num(sh.querySelector('#x-amt').value) || 0;
      const usd = st.from === 'cashUSD';
      sh.querySelector('#x-usdbox').hidden = !usd; sh.querySelector('#x-feebox').hidden = usd;
      if (usd) {
        const u = num(sh.querySelector('#x-usd').value) || 0, n = sh.querySelector('#x-usdnote');
        if (!(rate('USD') > 0)) n.textContent = 'Add your USD rate in Settings to work out the exchange cost.';
        else if (u > 0 && a > 0) { const k = toK(u, 'USD') - toK(a, 'JPY'); n.textContent = `Rate you got: $1 = ¥${(a / u).toFixed(2)}. ${k > 0.0005 ? 'Exchange cost ' + K(k) + ' → Bank fees.' : k < -0.0005 ? 'Better than your rate by ' + K(-k) + '.' : 'Same as your rate.'}`; }
        else n.textContent = 'The amount at the top is the yen you received.';
      }
      const tmp = {t:'xfer', from:st.from, cur:st.cur, amt:a, rates:edit ? x.rates : null};
      const box = sh.querySelector('#x-settle');
      if (needsSettle(tmp)) {
        const c = cardOf(st.from);
        box.innerHTML = edit ? `<label class="lbl" for="x-set">Settled on statement (${c.settle}) — leave empty while pending</label><input class="f" id="x-set" inputmode="decimal" value="${x.settled != null ? esc(x.settled) : ''}"><p class="note">At your rate: ${fmt(atRate(tmp), c.settle)}</p>` : `<p class="note warn">The card withdrawal stays Pending until you enter the ${c.settle} amount from your statement.</p>`;
      } else box.innerHTML = '';
    };
    const cs = sh.querySelector('#x-cur'); if (cs) cs.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.cur = b.dataset.c; cs.querySelectorAll('button').forEach(z => z.setAttribute('aria-pressed', z === b)); draw(); });
    sh.querySelector('#x-from').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.from = b.dataset.p; draw(); });
    sh.querySelector('#x-amt').addEventListener('input', draw);
    sh.querySelector('#x-usd').addEventListener('input', draw);
    sh.querySelector('#x-day').addEventListener('change', e => { st.day = e.target.value; });
    sh.querySelector('#x-ts').addEventListener('change', e => { const t = new Date(e.target.value).getTime(); if (isFinite(t)) { st.ts = t; st.day = dayForDate(isoDate(new Date(t))); sh.querySelector('#x-day').value = st.day; } });
    const doSave = () => {
      const a = num(sh.querySelector('#x-amt').value);
      if (!(a > 0)) { toast('Enter an amount'); return; }
      const t = x || {id:uid(), t:'xfer'};
      const se = sh.querySelector('#x-set');
      const u = num(sh.querySelector('#x-usd').value);
      if (st.from === 'cashUSD' && !(u > 0)) { toast('Enter the USD you handed over'); return; }
      if (st.from === 'cashUSD') { t.fromAmt = round(u, 'USD'); t.fromCur = 'USD'; sh.querySelector('#x-fee').value = ''; } else { delete t.fromAmt; delete t.fromCur; }
      t.note = sh.querySelector('#x-note').value.trim();
      Object.assign(t, {to:st.to, from:st.from, cur:st.cur, amt:round(a, st.cur), fee:num(sh.querySelector('#x-fee').value) > 0 ? num(sh.querySelector('#x-fee').value) : 0, day:st.day, ts:st.ts});
      t.settled = needsSettle(t) && se && num(se.value) > 0 ? num(se.value) : (needsSettle(t) ? (edit ? null : null) : null);
      if (!edit) S.tx.push(t);
      save(); closeSheet(); render(); toast(edit ? 'Saved' : 'Transfer saved');
    };
    sh.querySelector('#x-save').addEventListener('click', doSave);
    sh.querySelector('#x-save2').addEventListener('click', doSave);
    const del = sh.querySelector('#x-del'); if (del) del.addEventListener('click', () => removeTx(x));
    draw();
  });
}

// ---------- reconcile ----------
function openCount(kind, cur) {
  const b = balances();
  const expected = kind === 'suica' ? b.suica : b.cash[cur];
  const c = kind === 'suica' ? 'JPY' : cur;
  openSheet(`<div class="sheet-h"><button data-close>Cancel</button><b>${kind === 'suica' ? 'Check Suica balance' : 'Count my cash'}</b><span style="width:52px"></span></div>
    <p class="note">The app expects <b>${fmt(expected, c)}</b>. ${kind === 'suica' ? 'Enter the balance shown on the ticket machine or in Apple Wallet. The difference is logged as Transport, so you never log single taps.' : 'Count the notes and coins you actually have. Any gap is logged as Unrecorded.'}</p>
    <label class="lbl" for="r-amt">${kind === 'suica' ? 'Real Suica balance' : 'Cash in wallet'} (${c})</label>
    <input class="f" id="r-amt" inputmode="decimal" placeholder="${Math.max(0, Math.round(expected))}" style="font-size:26px;font-weight:700">
    <p class="note" id="r-diff"></p>
    <label class="lbl" for="r-note">Note (optional)</label><input class="f" id="r-note" placeholder="${kind === 'suica' ? 'e.g. trips to Asakusa' : 'e.g. street food, tips'}" maxlength="60">
    <div class="btns"><button class="btn primary" id="r-save">Save</button></div>`, sh => {
    const inp = sh.querySelector('#r-amt'), out = sh.querySelector('#r-diff');
    inp.addEventListener('input', () => {
      const v = num(inp.value); if (!isFinite(v)) { out.textContent = ''; return; }
      const d = expected - v;
      out.textContent = Math.abs(d) < 0.5 ? 'Matches — nothing to log.' : d > 0 ? `${fmt(d, c)} will be logged as ${kind === 'suica' ? 'Transport' : 'Unrecorded'} (${K(toK(d, c))}).` : `You have ${fmt(-d, c)} more than expected; it will be logged as a negative adjustment.`;
    });
    sh.querySelector('#r-save').addEventListener('click', () => {
      const v = num(inp.value); if (!isFinite(v) || v < 0) { toast('Enter the amount'); return; }
      const d = round(expected - v, c);
      if (Math.abs(d) < 0.5) { closeSheet(); toast('Balance matches'); return; }
      S.tx.push({id:uid(), t:'exp', ts:Date.now(), day:dayForDate(todayISO()), amt:d, cur:c, cat:kind === 'suica' ? 'transport' : 'unrec', pay:kind === 'suica' ? 'suica' : 'cash', note:(kind === 'suica' ? 'Suica rides (balance check)' : `Cash count (${c})`) + (sh.querySelector('#r-note').value.trim() ? ' – ' + sh.querySelector('#r-note').value.trim() : ''), auto:kind, fixed:false});
      save(); closeSheet(); render(); toast('Balance updated');
    });
    setTimeout(() => inp.focus(), 60);
  });
}

// ---------- settle ----------
function openSettle(id) {
  const x = S.tx.find(t => t.id === id); if (!x) return;
  const c = cardOf(srcOf(x)); const r = atRate(x);
  openSheet(`<div class="sheet-h"><button data-close>Cancel</button><b>Settle payment</b><span style="width:52px"></span></div>
    <p><b>${esc(x.t === 'xfer' ? 'ATM withdrawal' : (x.note || cat(x.cat).n))}</b> · ${fmt(x.amt, x.cur)} on ${esc(c.name)}<br><span class="mute small">${esc(dayName(dayById(x.day)))} · at your rate ${fmt(r, c.settle)}</span></p>
    <label class="lbl" for="s-amt">Final amount on your statement (${c.settle})</label>
    <input class="f" id="s-amt" inputmode="decimal" value="${x.settled != null ? esc(x.settled) : ''}" placeholder="${fmt(r, c.settle, true).replace(/^\S+ /, '')}" style="font-size:24px;font-weight:700">
    <p class="note" id="s-fee"></p>
    <div class="btns"><button class="btn primary" id="s-save">Settle</button></div>`, sh => {
    const inp = sh.querySelector('#s-amt'), out = sh.querySelector('#s-fee');
    const show = () => { const v = num(inp.value); out.textContent = v > 0 ? `Bank fee: ${fmt(v - r, c.settle)} = ${K(txToK(x, v - r, c.settle))}, added once to Bank fees.` : ''; };
    inp.addEventListener('input', show); show();
    sh.querySelector('#s-save').addEventListener('click', () => { const v = num(inp.value); if (!(v > 0)) { toast('Enter the statement amount'); return; } x.settled = v; save(); closeSheet(); render(); toast('Settled'); });
    setTimeout(() => inp.focus(), 60);
  });
}

// ---------- wallets ----------
function walletsHTML() {
  const b = balances(), L = lines();
  const cardsHTML = S.cards.length ? S.cards.map(c => {
    const src = 'card:' + c.id;
    const items = S.tx.filter(x => srcOf(x) === src);
    const pend = items.filter(isPending);
    const settled = items.filter(x => needsSettle(x) && !isPending(x));
    const fees = sum(L.filter(l => l.fee && srcOf(l.x) === src));
    const direct = items.filter(x => !needsSettle(x));
    return `<div class="list"><div class="dayh"><span><b>${esc(c.name)}</b><div class="small mute">${esc(c.kind)} · settles in ${c.settle}${c.preloaded ? ' · preloaded, no settlement' : ''}</div></span><span class="tot">${K(sum(L.filter(l => srcOf(l.x) === src)))}</span></div>
      <div class="row" style="grid-template-columns:1fr auto"><span class="s">Pending holds (${pend.length})</span><span class="a">${fmt(sum(pend, atRate), c.settle)}</span></div>
      <div class="row" style="grid-template-columns:1fr auto"><span class="s">Settled (${settled.length})</span><span class="a">${fmt(sum(settled, x => num(x.settled)), c.settle)}</span></div>
      ${direct.length ? `<div class="row" style="grid-template-columns:1fr auto"><span class="s">Same-currency payments (${direct.length})</span><span class="a">${fmt(sum(direct, x => x.amt), c.settle)}</span></div>` : ''}
      <div class="row" style="grid-template-columns:1fr auto"><span class="s">Forex &amp; ATM fees</span><span class="a">${K(fees)}</span></div>
      ${pend.map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto"><span><span class="t">${esc(x.t === 'xfer' ? 'ATM ' + fmt(x.amt, x.cur) : (x.note || cat(x.cat).n))}</span><span class="s">${esc(dayShort(dayById(x.day)))} · ${fmt(x.amt, x.cur)} ≈ ${fmt(atRate(x), c.settle)}</span></span><button class="btn dark" data-settle="${esc(x.id)}">Settle</button></div>`).join('')}
    </div>`;
  }).join('') : '<div class="card mute small">No cards yet. Add your cards in Settings to track pending holds and forex fees.</div>';
  const allFees = sum(L.filter(l => l.cat === 'fees'));
  return `<h2>Cash</h2>
  ${CASH.map(c => `<section class="card"><div class="split"><span class="mute">Cash · ${c === 'JPY' ? 'yen' : 'US dollars'}</span><span class="mute small">${K(toK(b.cash[c], c))}</span></div><div class="big ${b.cash[c] < 0 ? 'neg' : ''}">${fmt(b.cash[c], c)}</div>
    <div class="btns">${c === 'USD' ? '<button class="btn" data-xfer="cash" data-cur="JPY" data-from="cashUSD">Exchange to yen</button>' : '<button class="btn" data-xfer="cash" data-cur="JPY">ATM / exchange</button>'}<button class="btn dark" data-count="${c}">Count my cash</button></div></section>`).join('')}
  <h2>Suica <span class="small mute" style="font-weight:400">· ${S.suicaMode === 'physical' ? 'physical card' : 'Apple Wallet'}</span></h2>
  <section class="card"><div class="big ${b.suica < 0 ? 'neg' : ''}">${fmt(b.suica, 'JPY')}</div>
    <div class="btns"><button class="btn" data-xfer="suica">Top up</button><button class="btn dark" data-count="suica">Check balance</button></div></section>
  <h2>Cards &amp; fees</h2>
  <section class="card"><div class="split"><span class="mute">Total bank &amp; forex fees</span><b>${K(allFees)}</b></div><div class="split small mute" style="margin-top:4px"><span>Pending card payments</span><span>${S.tx.filter(isPending).length}</span></div></section>
  ${cardsHTML}`;
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-xfer]'); if (t) { openTransfer(t.dataset.xfer, null, {cur:t.dataset.cur, from:t.dataset.from}); return; }
  const c = e.target.closest('[data-count]'); if (c) { c.dataset.count === 'suica' ? openCount('suica') : openCount('cash', c.dataset.count); return; }
  const s = e.target.closest('[data-settle]'); if (s) openSettle(s.dataset.settle);
});

// ---------- insights / charts ----------
function catTotals(L) { const by = {}; L.forEach(l => { by[l.cat] = (by[l.cat] || 0) + l.k; }); return by; }
function donutSVG(by, total, size = 220) {
  const items = CATS.filter(c => (by[c.k] || 0) > 0);
  const R = size / 2, r0 = R * 0.62, cx = R, cy = R;
  if (!items.length || total <= 0) return `<svg class="chart" viewBox="0 0 ${size} ${size}" role="img" aria-label="No spending yet"><circle cx="${cx}" cy="${cy}" r="${(R + r0) / 2}" fill="none" stroke="#eef0f4" stroke-width="${R - r0}"/></svg>`;
  let a0 = -Math.PI / 2, paths = '';
  const P = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  for (const c of items) {
    const frac = by[c.k] / total, a1 = a0 + frac * Math.PI * 2;
    if (items.length === 1) paths += `<circle cx="${cx}" cy="${cy}" r="${(R + r0) / 2}" fill="none" stroke="${c.c}" stroke-width="${R - r0}"><title>${c.n}: ${K(by[c.k])}</title></circle>`;
    else { const big = a1 - a0 > Math.PI ? 1 : 0;
      paths += `<path d="M${P(R, a0)} A${R} ${R} 0 ${big} 1 ${P(R, a1)} L${P(r0, a1)} A${r0} ${r0} 0 ${big} 0 ${P(r0, a0)}Z" fill="${c.c}" stroke="#fff" stroke-width="2" stroke-linejoin="round"><title>${c.n}: ${K(by[c.k])} (${Math.round(frac * 100)}%)</title></path>`; }
    a0 = a1;
  }
  return `<svg class="chart" viewBox="0 0 ${size} ${size}" role="img" aria-label="Spending by category" style="max-width:${size}px;margin:0 auto">${paths}
    <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="13" fill="#667085">Total</text><text x="${cx}" y="${cy + 18}" text-anchor="middle" font-size="18" font-weight="700" fill="#16181d">${esc(K(total))}</text></svg>`;
}
function barsSVG(data, w = 340, h = 190) {
  // data: [{label, v, hl}]
  const max = Math.max(...data.map(d => d.v), 0.001);
  const top = 22, bot = 22, plotH = h - top - bot, n = data.length, gap = 6;
  const bw = (w - gap * (n - 1)) / n;
  let s = `<line x1="0" x2="${w}" y1="${top + plotH}" y2="${top + plotH}" stroke="#d0d5dd"/>`;
  data.forEach((d, i) => {
    const x = i * (bw + gap), bh = d.v > 0 ? Math.max(2, d.v / max * plotH) : 0, y = top + plotH - bh;
    const r = Math.min(4, bw / 2, bh);
    if (bh > 0) s += `<path d="M${x} ${top + plotH}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bw - r}Q${x + bw} ${y} ${x + bw} ${y + r}V${top + plotH}Z" fill="${d.hl ? '#1f2a44' : '#257de0'}"><title>${esc(d.label)}: ${esc(K(d.v))}</title></path>`;
    s += `<text x="${x + bw / 2}" y="${h - 6}" text-anchor="middle" font-size="11" fill="#667085">${esc(d.label)}</text>`;
    if (d.v > 0) s += `<text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" font-size="10" fill="#16181d">${esc(d.v >= 100 ? Math.round(d.v) : d.v >= 10 ? d.v.toFixed(1) : d.v.toFixed(2))}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Spending per day in KWD">${s}</svg>`;
}
function insightsHTML() {
  const L = lines(), total = sum(L), by = catTotals(L), td = todayISO();
  const legend = CATS.filter(c => (by[c.k] || 0) !== 0).map(c => `<div><i style="background:${c.c}"></i><span>${c.n}</span><span class="v">${K(by[c.k])}</span><span class="p">${total > 0 ? Math.round(by[c.k] / total * 100) + '%' : ''}</span></div>`).join('');
  const daily = S.days.map(d => ({label:dayShort(d), v:sum(L.filter(l => l.day === d.id)), hl:d.date === td}));
  const caps = CATS.filter(c => c.k !== 'unrec' && (num(S.caps[c.k]) > 0 || (by[c.k] || 0) > 0));
  const pva = caps.map(c => {
    const cap = num(S.caps[c.k]) || 0, act = by[c.k] || 0, m = Math.max(cap, act, 0.001);
    const over = cap > 0 && act > cap;
    return `<div><div class="h"><b>${c.n}</b><span class="num">${K(act)} <span class="mute">/ ${cap > 0 ? K(cap) : 'no cap'}</span></span></div>
      <div class="trk"><i style="width:${act / m * 100}%;background:${c.c}"></i>${cap > 0 ? `<u style="left:calc(${cap / m * 100}% - 1px)" title="Cap"></u>` : ''}</div>
      ${over ? `<div class="small over">⚠ Over by ${K(act - cap)}</div>` : ''}</div>`;
  }).join('');
  const pays = ['cash', 'suica', 'card', 'upi'].map(p => ({p, v:sum(L.filter(l => l.pay === p))}));
  const pmax = Math.max(...pays.map(p => p.v), 0.001);
  return `<h2>By category</h2><section class="card">${total ? donutSVG(by, total) + `<div class="legend">${legend}</div>` : '<div class="empty">Charts appear once you log spending.</div>'}</section>
  <h2>Daily spend <span class="small mute" style="font-weight:400">· KWD</span></h2><section class="card">${barsSVG(daily)}<p class="note">Pre-trip bookings are shown separately in the first bar. Today is dark blue.</p></section>
  <h2>Planned vs actual</h2><section class="card"><div class="pva">${pva || '<div class="empty">Set category caps in Settings.</div>'}</div><p class="note">The black tick is your cap.</p></section>
  <h2>Payment method</h2><section class="card"><div class="pva">${pays.map(p => `<div><div class="h"><b>${PAYK[p.p]}</b><span class="num">${K(p.v)} <span class="mute">${total > 0 ? Math.round(p.v / total * 100) + '%' : ''}</span></span></div><div class="trk"><i style="width:${p.v / pmax * 100}%;background:#257de0"></i></div></div>`).join('')}</div></section>`;
}

// ---------- settings / setup ----------
function settingsHTML(setup) {
  const card = c => `<div class="cardrow" data-card="${esc(c.id)}">
    <input class="f" data-cf="name" value="${esc(c.name)}" placeholder="Card name, e.g. NBK Visa" aria-label="Card name">
    <div class="two" style="margin-top:8px"><select class="f" data-cf="kind" aria-label="Card type">${['credit', 'debit', 'forex'].map(k => `<option ${c.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
    <select class="f" data-cf="settle" aria-label="Settlement currency">${CURS.map(k => `<option value="${k}" ${c.settle === k ? 'selected' : ''}>settles in ${k}</option>`).join('')}</select></div>
    ${c.settle === 'JPY' ? `<label class="check"><input type="checkbox" data-cf="preloaded" ${c.preloaded ? 'checked' : ''}> Preloaded JPY forex card (no settlement)</label>` : ''}
    <button class="btn danger" data-rmcard style="margin-top:8px">Remove card</button></div>`;
  const preset = p => `<div class="cardrow" data-preset-row="${esc(p.id)}">
    <div class="grid3"><input class="f" data-pf="label" value="${esc(p.label)}" placeholder="Label" aria-label="Label"><input class="f" data-pf="amt" inputmode="decimal" value="${esc(p.amt)}" aria-label="Amount"><select class="f" data-pf="cur" aria-label="Currency">${CURS.map(k => `<option ${p.cur === k ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
    <div class="two" style="margin-top:8px"><select class="f" data-pf="cat" aria-label="Category">${CATS.filter(c => !c.auto).map(c => `<option value="${c.k}" ${p.cat === c.k ? 'selected' : ''}>${c.n}</option>`).join('')}</select>
    <select class="f" data-pf="pay" aria-label="Paid with">${payOpts(p.cur).map(o => `<option value="${esc(o.id)}" ${p.pay === o.id ? 'selected' : ''}>${esc(o.n)}</option>`).join('')}</select></div>
    <button class="btn danger" data-rmpreset style="margin-top:8px">Remove</button></div>`;
  return `<div class="set">
  ${setup ? '<p class="small mute" style="margin:2px 4px 12px">One-time setup. Everything stays on this phone and works offline. You can change all of this later.</p>' : '<h2>Settings</h2>'}
  <section class="card"><h3>Trip</h3>
    <label class="lbl" for="s-trip">Trip name</label><input class="f" id="s-trip" data-path="trip" value="${esc(S.trip)}">
    <div class="two"><div><label class="lbl" for="s-start">First day</label><input class="f" type="date" id="s-start" data-path="start" value="${esc(S.start)}"></div>
    <div><label class="lbl" for="s-n">Number of days</label><input class="f" id="s-n" data-path="nDays" inputmode="numeric" value="${esc(S.nDays)}"></div></div>
    <p class="note">${prettyDate(S.start)} → ${prettyDate(addDays(S.start, (parseInt(S.nDays) || 8) - 1))}. Day 1 defaults to INR, later days to JPY (change per day in Days).</p>
    <label class="lbl" for="s-budget">Total budget (KWD)</label><input class="f" id="s-budget" data-path="budget" inputmode="decimal" value="${esc(S.budget)}">
  </section>
  <section class="card"><h3>Exchange rates</h3><p class="note" style="margin-top:0">From your bank or forex card. Each expense keeps the rate it was logged with, so updating a rate mid-trip only changes new entries.</p>
    <div class="inline"><label for="s-inr">1 KWD =</label><div class="raterow"><input class="f" id="s-inr" data-path="rates.INR" inputmode="decimal" value="${esc(S.rates.INR)}" placeholder="e.g. 275"><b>INR</b></div></div>
    <div class="inline"><label for="s-jpy">1 KWD =</label><div class="raterow"><input class="f" id="s-jpy" data-path="rates.JPY" inputmode="decimal" value="${esc(S.rates.JPY)}" placeholder="e.g. 490"><b>JPY</b></div></div>
    <div class="inline"><label for="s-usd">1 KWD =</label><div class="raterow"><input class="f" id="s-usd" data-path="rates.USD" inputmode="decimal" value="${esc(S.rates.USD)}" placeholder="e.g. 3.25"><b>USD</b></div></div>
    ${!setup && S.tx.length ? '<button class="btn block" id="s-reconv" style="margin-top:10px">Use these rates for all past entries too</button>' : ''}
  </section>
  <section class="card"><h3>Starting balances</h3><p class="note" style="margin-top:0">Cash you're carrying and what's already on Suica. Not counted as spending.</p>
    <div class="two"><div><label class="lbl" for="s-cj">Cash JPY</label><input class="f" id="s-cj" data-path="open.cash.JPY" inputmode="decimal" value="${esc(S.open.cash.JPY)}"></div><div><label class="lbl" for="s-cu">Cash USD</label><input class="f" id="s-cu" data-path="open.cash.USD" inputmode="decimal" value="${esc(S.open.cash.USD)}"></div></div>
    <label class="lbl" for="s-su">Suica balance (JPY)</label><input class="f" id="s-su" data-path="open.suica" inputmode="decimal" value="${esc(S.open.suica)}">
    <span class="lbl">Suica is</span><div class="seg" id="s-sm"><button data-m="physical" aria-pressed="${S.suicaMode === 'physical'}">Physical card</button><button data-m="wallet" aria-pressed="${S.suicaMode === 'wallet'}">In Apple Wallet</button></div>
  </section>
  <section class="card"><h3>Cards</h3><p class="note" style="margin-top:0">Each card's settlement currency decides whether a payment waits for your statement.</p>
    <div id="s-cards">${S.cards.map(card).join('')}</div>
    <button class="btn block" id="s-addcard" style="margin-top:10px">+ Add card</button></section>
  <section class="card"><h3>Category caps (KWD)</h3>
    ${CATS.filter(c => c.k !== 'unrec').map(c => `<div class="inline" style="grid-template-columns:minmax(0,1fr) 7.5em"><label for="cap-${c.k}"><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${c.c};margin-right:6px"></i>${c.n}</label><input class="f" id="cap-${c.k}" data-path="caps.${c.k}" inputmode="decimal" value="${esc(S.caps[c.k] ?? '')}"></div>`).join('')}
    <p class="note" id="s-capsum"></p></section>
  ${setup ? '' : `<section class="card"><h3>Quick-add presets</h3><div id="s-presets">${S.presets.map(preset).join('')}</div><button class="btn block" id="s-addpreset" style="margin-top:10px">+ Add preset</button></section>
  <section class="card"><h3>Safe to spend</h3><label class="check"><input type="checkbox" id="s-fixed" ${S.excludeFixed ? 'checked' : ''}> Keep fixed costs (pre-trip, hotels, passes) out of the daily number</label></section>
  <section class="card"><h3>Export &amp; backup</h3>
    <div class="btns"><button class="btn dark" id="s-pdf">Trip PDF report</button></div>
    <div class="btns"><button class="btn" id="s-json">Export JSON backup</button><label class="btn photo-btn">Restore backup<input type="file" accept="application/json,.json" id="s-restore"></label></div>
    <p class="note">Backups include receipt photos. Save one to Files now and then, in case Safari clears its storage.</p></section>
  <section class="card"><h3>Reset</h3><button class="btn danger block" id="s-reset">Erase all trip data</button></section>`}
  ${setup ? '<button class="btn primary block" id="s-start-btn" style="min-height:54px;font-size:17px">Start tracking</button>' : ''}
  ${setup ? '' : '<button class="btn block" id="s-update" style="margin-top:4px">Check for app updates</button>'}
  ${setup ? '' : `<details class="card" style="margin-top:12px"><summary style="font-weight:600;min-height:32px">What's new</summary><ul class="small" style="margin:8px 0 0;padding-left:20px">
    <li>Each expense keeps the exchange rate it was logged with, so updating a rate mid-trip only affects new entries.</li>
    <li>Search and filter in <b>Days</b>: by note, place, amount, category, card, pending payments or receipt photos.</li>
    <li>Notes on ATM / exchange / Suica top-ups and on cash or Suica checks.</li>
    <li>Home reminds you to back up when it's been more than 3 days.</li>
    <li>Missed-day reminder has quick “+ Day” buttons.</li>
    <li>PDF report: planned-vs-actual chart, receipt photos at the end, tidier entry names, empty days left out.</li></ul></details>`}
  <p class="small mute" style="text-align:center;margin:14px 0 0">TripPurse ${APP_VERSION} · data stored only on this device</p></div>`;
}
function setPath(path, val) { const p = path.split('.'); let o = S; while (p.length > 1) o = o[p.shift()]; o[p[0]] = val; }
function bindSettings() {
  const m = $('#main');
  const capSum = () => { const el = m.querySelector('#s-capsum'); if (el) { const t = sum(CATS, c => num(S.caps[c.k]) || 0); el.textContent = `Caps add up to ${K(t)} of your ${K(num(S.budget) || 0)} budget.`; } };
  capSum();
  m.querySelectorAll('[data-path]').forEach(inp => inp.addEventListener('change', () => {
    const path = inp.dataset.path; let v = inp.value.trim();
    if (path.startsWith('rates.')) stampRates();
    if (path === 'trip') v = v || 'My trip';
    else if (path === 'start') { if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return; }
    else if (path === 'nDays') v = Math.max(1, Math.min(31, parseInt(v) || 8));
    else v = v === '' ? '' : (isFinite(num(v)) ? num(v) : '');
    setPath(path, v);
    if (path === 'start' || path === 'nDays') buildDays();
    save(); capSum();
    if (path === 'start' || path === 'nDays') render();
    if (path === 'trip') $('#title').textContent = S.setup ? S.trip : 'Set up your trip';
  }));
  const sm = m.querySelector('#s-sm'); sm.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.suicaMode = b.dataset.m; sm.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); save(); });
  m.querySelector('#s-addcard').addEventListener('click', () => { S.cards.push({id:uid(), name:'', kind:'credit', settle:'KWD', preloaded:false}); save(); render(); const all = m.querySelectorAll('[data-card] [data-cf=name]'); all.length && all[all.length - 1].focus(); });
  m.querySelector('#s-cards').addEventListener('change', e => {
    const row = e.target.closest('[data-card]'); const c = S.cards.find(x => x.id === row.dataset.card); const f = e.target.dataset.cf; if (!c || !f) return;
    c[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim();
    if (f === 'settle' && c.settle !== 'JPY') c.preloaded = false;
    if (f === 'kind' && c.kind === 'forex' && c.settle === 'KWD') { c.settle = 'JPY'; c.preloaded = true; }
    save(); if (f !== 'name') render();
  });
  m.querySelector('#s-cards').addEventListener('click', e => {
    if (!e.target.closest('[data-rmcard]')) return;
    const id = e.target.closest('[data-card]').dataset.card;
    const used = S.tx.some(x => srcOf(x) === 'card:' + id);
    if (used && !confirm('This card has payments logged. Remove it anyway? Those payments will show as "Card" without a name.')) return;
    S.cards = S.cards.filter(c => c.id !== id); save(); render();
  });
  const pr = m.querySelector('#s-presets');
  if (pr) {
    pr.addEventListener('change', e => {
      const row = e.target.closest('[data-preset-row]'); const p = S.presets.find(x => x.id === row.dataset.presetRow); const f = e.target.dataset.pf; if (!p || !f) return;
      p[f] = f === 'amt' ? (num(e.target.value) > 0 ? num(e.target.value) : p.amt) : e.target.value;
      if (f === 'cur' && !payOpts(p.cur).some(o => o.id === p.pay)) p.pay = 'cash';
      save(); if (f === 'cur') render();
    });
    pr.addEventListener('click', e => { if (!e.target.closest('[data-rmpreset]')) return; const id = e.target.closest('[data-preset-row]').dataset.presetRow; S.presets = S.presets.filter(p => p.id !== id); save(); render(); });
    m.querySelector('#s-addpreset').addEventListener('click', () => { S.presets.push({id:uid(), label:'New preset', amt:500, cur:'JPY', cat:'food', pay:'cash'}); save(); render(); });
    m.querySelector('#s-fixed').addEventListener('change', e => { S.excludeFixed = e.target.checked; save(); });
    m.querySelector('#s-pdf').addEventListener('click', makePDF);
    m.querySelector('#s-json').addEventListener('click', exportJSON);
    m.querySelector('#s-restore').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; if (f) restoreJSON(f); e.target.value = ''; });
    m.querySelector('#s-reset').addEventListener('click', async () => {
      if (!confirm('Erase every expense, card and setting on this phone? Export a backup first if unsure.')) return;
      S = defaults(); buildDays(); try { await store.clear('photos'); } catch (e) {} save(); view = 'settings'; render();
    });
  }
  const rc = m.querySelector('#s-reconv');
  if (rc) rc.addEventListener('click', () => {
    if (!confirm('Recalculate every past entry with the current rates? Use this only to fix a wrong rate.')) return;
    document.activeElement && document.activeElement.blur();
    setTimeout(() => { S.tx.forEach(x => { delete x.rates; }); save(); toast('Past entries now use the current rates'); }, 50);
  });
  const up = m.querySelector('#s-update');
  if (up) up.addEventListener('click', async () => {
    toast('Checking for updates…');
    try { const r = navigator.serviceWorker && await navigator.serviceWorker.getRegistration(); if (r) await r.update(); } catch (e) { toast('Could not check — are you online?'); return; }
    setTimeout(() => toast(`You have the latest version (${APP_VERSION})`), 4000);
  });
  const sb = m.querySelector('#s-start-btn');
  if (sb) sb.addEventListener('click', () => {
    document.activeElement && document.activeElement.blur();
    setTimeout(() => {
      if (!(num(S.rates.INR) > 0) || !(num(S.rates.JPY) > 0)) { toast('Enter the INR and JPY rates first'); m.querySelector('#s-inr').focus(); return; }
      if (num(S.open.cash.USD) > 0 && !(num(S.rates.USD) > 0)) { toast('Enter the USD rate for your dollars'); m.querySelector('#s-usd').focus(); return; }
      if (!(num(S.budget) > 0)) { toast('Enter your total budget'); return; }
      S.cards.forEach(c => { if (!c.name) c.name = c.kind[0].toUpperCase() + c.kind.slice(1) + ' card'; });
      S.setup = true; buildDays(); save(); view = 'home'; render(); scrollTo(0, 0);
    }, 50);
  });
}

// ---------- export / backup ----------
async function shareFile(blob, name, type) {
  const f = new File([blob], name, {type});
  if (navigator.canShare && navigator.canShare({files:[f]})) {
    try { await navigator.share({files:[f], title:name}); return true; } catch (e) { if (e && e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  return true;
}
const fileBase = () => (S.trip || 'trip').replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '-') || 'trip';
const blobToDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
async function exportJSON() {
  const photos = {};
  try { for (const k of await store.keys('photos')) { const b = await store.get('photos', k); if (b) photos[k] = await blobToDataURL(b); } } catch (e) {}
  const data = JSON.stringify({app:'TripPurse', version:1, exported:new Date().toISOString(), state:S, photos});
  const ok = await shareFile(new Blob([data], {type:'application/json'}), `${fileBase()}-backup-${todayISO()}.json`, 'application/json');
  if (ok) { S.lastBackup = Date.now(); save(); if (view === 'home') render(); }
}
async function restoreJSON(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { toast('That file is not a TripPurse backup'); return; }
  if (!d || d.app !== 'TripPurse' || !d.state || !Array.isArray(d.state.tx)) { toast('That file is not a TripPurse backup'); return; }
  if (!confirm(`Replace everything on this phone with the backup from ${d.exported ? new Date(d.exported).toLocaleString() : 'that file'} (${d.state.tx.length} entries)?`)) return;
  try { await store.clear('photos'); for (const [k, v] of Object.entries(d.photos || {})) { if (typeof v === 'string' && v.startsWith('data:image/')) await store.set('photos', k, await (await fetch(v)).blob()); } } catch (e) {}
  S = Object.assign(defaults(), d.state); buildDays(); save(); view = 'home'; render(); toast('Backup restored');
}

function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); }); }
function svgToPNG(svg, w, h) {
  return new Promise((res, rej) => {
    const img = new Image(); const scale = 3;
    img.onload = () => { const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/png')); };
    img.onerror = rej;
    const s = svg.replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Helvetica, Arial, sans-serif" `).replace(/ class="chart"/, '').replace(/ style="[^"]*"/, '');
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
  });
}
async function makePDF() {
  toast('Building PDF…');
  try { if (!window.jspdf) await loadScript('vendor/jspdf.umd.min.js'); } catch (e) { toast('PDF tool not available offline yet — open once online'); return; }
  const {jsPDF} = window.jspdf;
  const doc = new jsPDF({unit:'mm', format:'a4'});
  const L = lines(), st = stats(), by = catTotals(L), b = balances();
  const W = 210, M = 14; let y = 16;
  const P = (a, c) => fmt(a, c, true);
  const need = h => { if (y + h > 284) { doc.addPage(); y = 16; } };
  const H = t => { need(14); y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(31, 42, 68); doc.text(t, M, y); y += 2; doc.setDrawColor(228, 231, 236); doc.line(M, y, W - M, y); y += 6; doc.setTextColor(22, 24, 29); };
  const row = (cols, opt = {}) => { need(6); doc.setFont('helvetica', opt.bold ? 'bold' : 'normal'); doc.setFontSize(opt.size || 9.5); cols.forEach(([t, x, al]) => doc.text(String(t), x, y, al ? {align:al} : undefined)); y += opt.h || 5.2; };
  const clip = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const T = tripDays();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text(clip(S.trip, 40) + ' — trip report', M, y); y += 7;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(102, 112, 133);
  doc.text(`${T.length ? prettyDate(T[0].date) + ' to ' + prettyDate(T[T.length - 1].date) : ''} · rates: 1 KWD = ${S.rates.INR} INR = ${S.rates.JPY} JPY = ${S.rates.USD || '?'} USD · generated ${new Date().toLocaleString('en-GB')}`, M, y); y += 8;
  doc.setTextColor(22, 24, 29);
  H('Summary');
  const sumTop = y;
  row([['Budget', M], [P(st.budget, 'KWD'), 80, 'right']]);
  row([['Spent (incl. fees)', M], [P(st.spent, 'KWD'), 80, 'right']], {bold:true});
  row([[st.remaining >= 0 ? 'Remaining' : 'Over budget', M], [P(Math.abs(st.remaining), 'KWD'), 80, 'right']]);
  row([['Bank & forex fees', M], [P(by.fees || 0, 'KWD'), 80, 'right']]);
  row([['Daily average (excl. fixed)', M], [P(st.dailyAvg, 'KWD'), 80, 'right']]);
  row([['Cash left', M], [`${P(b.cash.JPY, 'JPY')} · ${P(b.cash.USD, 'USD')}`, 80, 'right']]);
  row([['Suica balance', M], [P(b.suica, 'JPY'), 80, 'right']]);
  y = Math.max(y, sumTop + 44);
  // charts
  try {
    const total = sum(L);
    if (total > 0) {
      const dn = await svgToPNG(donutSVG(by, total, 220), 220, 220);
      doc.addImage(dn, 'PNG', 150, 27, 44, 44);
    }
  } catch (e) {}
  H('By category');
  row([['Category', M], ['Spent', 100, 'right'], ['Cap', 130, 'right'], ['Share', 150, 'right']], {bold:true});
  CATS.forEach(c => { const v = by[c.k] || 0, cap = num(S.caps[c.k]) || 0; if (!v && !cap) return;
    doc.setFillColor(c.c); need(6); doc.rect(M, y - 3, 3, 3, 'F');
    row([[c.n + (cap && v > cap ? '  (over cap)' : ''), M + 5], [P(v, 'KWD'), 100, 'right'], [cap ? P(cap, 'KWD') : '-', 130, 'right'], [st.spent ? Math.round(v / st.spent * 100) + '%' : '', 150, 'right']]); });
  H('Planned vs actual');
  {
    const rowsPva = CATS.filter(c => c.k !== 'unrec' && ((num(S.caps[c.k]) || 0) > 0 || (by[c.k] || 0) > 0));
    if (!rowsPva.length) row([['No caps set.', M]]);
    const X0 = M + 34, BW = 100;
    rowsPva.forEach(c => {
      const cap = num(S.caps[c.k]) || 0, act = by[c.k] || 0, m = Math.max(cap, act, 0.001), over = cap > 0 && act > cap;
      need(9);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(22, 24, 29); doc.text(c.n, M, y + 1.2);
      doc.setFillColor(238, 240, 244); doc.roundedRect(X0, y - 1.6, BW, 3.6, 1.2, 1.2, 'F');
      if (act > 0) { doc.setFillColor(c.c); doc.roundedRect(X0, y - 1.6, Math.max(1.2, act / m * BW), 3.6, 1.2, 1.2, 'F'); }
      if (cap > 0) { doc.setDrawColor(22, 24, 29); doc.setLineWidth(0.6); const cx = X0 + cap / m * BW; doc.line(cx, y - 2.8, cx, y + 3.2); doc.setLineWidth(0.2); }
      doc.text(`${P(act, 'KWD')} / ${cap ? P(cap, 'KWD') : 'no cap'}`, W - M, y + 1.2, {align:'right'});
      y += 5.4;
      if (over) { doc.setFontSize(8.5); doc.setTextColor(198, 47, 48); doc.text(`Over by ${P(act - cap, 'KWD')}`, X0, y + 0.4); doc.setTextColor(22, 24, 29); y += 4.2; }
      y += 1.2;
    });
    doc.setFontSize(8.5); doc.setTextColor(102, 112, 133); need(5); doc.text('Bar = spent, black tick = your cap.', M, y + 1); doc.setTextColor(22, 24, 29); y += 5;
  }
  H('Daily spend (KWD)');
  try { const daily = S.days.map(d => ({label:dayShort(d), v:sum(L.filter(l => l.day === d.id))})); need(60); const img = await svgToPNG(barsSVG(daily, 340, 160), 340, 160); doc.addImage(img, 'PNG', M, y, 120, 56.5); y += 60; } catch (e) {}
  S.days.forEach(d => row([[dayName(d), M], [d.date ? prettyDate(d.date) : 'before departure', 90], [P(sum(L.filter(l => l.day === d.id)), 'KWD'), 150, 'right']]));
  H('Payment methods');
  ['cash', 'suica', 'card', 'upi'].forEach(p => row([[PAYK[p], M], [P(sum(L.filter(l => l.pay === p)), 'KWD'), 80, 'right']]));
  H('Cards & fees');
  if (!S.cards.length) row([['No cards set up.', M]]);
  S.cards.forEach(c => {
    const src = 'card:' + c.id, items = S.tx.filter(x => srcOf(x) === src);
    const pend = items.filter(isPending), setl = items.filter(x => needsSettle(x) && !isPending(x));
    row([[`${c.name} (${c.kind}, settles in ${c.settle}${c.preloaded ? ', preloaded' : ''})`, M]], {bold:true});
    row([['Pending holds', M + 4], [`${pend.length} · ${P(sum(pend, atRate), c.settle)}`, 150, 'right']]);
    row([['Settled', M + 4], [`${setl.length} · ${P(sum(setl, x => num(x.settled)), c.settle)}`, 150, 'right']]);
    row([['Forex & ATM fees', M + 4], [P(sum(L.filter(l => l.fee && srcOf(l.x) === src)), 'KWD'), 150, 'right']]);
  });
  row([['Total bank & forex fees', M], [P(by.fees || 0, 'KWD'), 150, 'right']], {bold:true});
  H('Itemised log');
  const wrapRow = (desc, cols, color) => {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
    const ls = doc.splitTextToSize(String(desc), 58);
    need(5.2 * ls.length);
    if (color) doc.setTextColor(...color);
    ls.forEach((t, i) => doc.text(t, 30, y + i * 4.4));
    cols.forEach(([t, x, al]) => doc.text(String(t), x, y, al ? {align:al} : undefined));
    doc.setTextColor(22, 24, 29);
    y += 5.2 + (ls.length - 1) * 4.4;
  };
  const used = S.days.filter(d => S.tx.some(x => x.day === d.id));
  if (!used.length) row([['No entries yet.', M]]);
  else { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(102, 112, 133); doc.text(`Days with no entries are left out.${S.tx.some(isPending) ? '  * = card payment still pending.' : ''}`, M, y); doc.setTextColor(22, 24, 29); y += 5; }
  used.forEach(d => {
    const items = S.tx.filter(x => x.day === d.id).sort((a, c) => a.ts - c.ts);
    need(12); row([[dayName(d) + (d.date ? ' · ' + prettyDate(d.date) : ''), M], [P(sum(L.filter(l => l.day === d.id)), 'KWD'), W - M, 'right']], {bold:true, size:10.5, h:6});
    items.forEach(x => {
      if (x.t === 'xfer') {
        const what = `${x.from === 'cashUSD' ? 'Exchanged ' + P(num(x.fromAmt), 'USD') + ' to yen' : 'Transfer to ' + (x.to === 'suica' ? 'Suica' : x.cur + ' cash') + ' from ' + payName(x.from)}${num(x.fee) > 0 ? ', fee ' + P(num(x.fee), x.cur) : ''}${x.note ? ' – ' + x.note : ''}`;
        wrapRow(what, [[timeOf(x.ts), M + 2], [P(x.amt, x.cur), 160, 'right'], ['not spending', W - M, 'right']], [102, 112, 133]);
        return;
      }
      const f = feeK(x);
      wrapRow(x.note || cat(x.cat).n + (x.photo ? ' (receipt)' : ''), [[timeOf(x.ts), M + 2], [x.note ? cat(x.cat).n : '', 92], [clip(payName(x.pay), 14) + (isPending(x) ? ' *' : ''), 118], [P(x.amt, x.cur), 160, 'right'], [P(txToK(x, x.amt, x.cur) + f, 'KWD'), W - M, 'right']]);
    });
    y += 1.5;
  });
  // receipt photos appendix
  const withPhoto = S.tx.filter(x => x.photo).sort((a, c) => a.ts - c.ts);
  if (withPhoto.length) {
    toast(`Adding ${withPhoto.length} receipt photo${withPhoto.length === 1 ? '' : 's'}…`);
    doc.addPage(); y = 16;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(31, 42, 68); doc.text('Receipt photos', M, y); y += 2; doc.setDrawColor(228, 231, 236); doc.line(M, y, W - M, y); y += 6; doc.setTextColor(22, 24, 29);
    const CW = 88, CH = 122, GAP = 6;
    let col = 0;
    for (const x of withPhoto) {
      let blob = null; try { blob = await store.get('photos', x.photo); } catch (e) {}
      if (!blob) continue;
      let url, iw, ih;
      try { url = await blobToDataURL(blob); const im = new Image(); im.src = url; await im.decode(); iw = im.naturalWidth; ih = im.naturalHeight; } catch (e) { continue; }
      if (col === 0 && y + CH > 284) { doc.addPage(); y = 16; }
      const x0 = M + col * (CW + GAP);
      const cap = `${dayName(dayById(x.day))} · ${timeOf(x.ts)}`;
      const cap2 = `${clip(x.note || cat(x.cat).n, 34)} · ${P(x.amt, x.cur)}`;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text(clip(cap, 48), x0, y + 3);
      doc.setFont('helvetica', 'normal'); doc.text(cap2, x0, y + 7.5);
      const maxH = CH - 14, sc = Math.min(CW / iw, maxH / ih), w = iw * sc, h = ih * sc;
      try { doc.addImage(url, url.startsWith('data:image/png') ? 'PNG' : 'JPEG', x0, y + 10, w, h, undefined, 'FAST'); } catch (e) {}
      col++; if (col === 2) { col = 0; y += CH + GAP; }
    }
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(150); doc.text(`TripPurse · page ${i} of ${pages}`, W / 2, 292, {align:'center'}); }
  await shareFile(doc.output('blob'), `${fileBase()}-report.pdf`, 'application/pdf');
}

// ---------- start ----------
load().then(() => {
  view = S.setup ? 'home' : 'settings'; render();
  // one-time notice after an update
  try { const seen = localStorage.getItem('trippurse.version'); if (seen && seen !== APP_VERSION) setTimeout(() => toast(`Updated to ${APP_VERSION}: see what's new in Settings`), 400); localStorage.setItem('trippurse.version', APP_VERSION); } catch (e) {}
}).catch(() => { buildDays(); render(); });
// refresh "today" figures when the app comes back to the foreground
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#sheet').hidden) render(); });
})();
