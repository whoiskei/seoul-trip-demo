'use strict';

// api and token come from your own Apps Script deployment (see README). Empty = run on the bundled demo data.
const CONFIG = {
  api: '',
  token: '',
  start: '2027-04-05',
  days: 3,
  sheet: '',
};
// Seoul City Hall stands in for a hotel in the demo
const HOTEL_POS = { lat: 37.5663, lng: 126.9779 };
const OTHER_COLOR = '#9C968F';
// Map pins are coloured by who suggested the place ("Added by" column in Places)
const WHO_COLORS = { alex: '#2383E2', sam: '#D4508F', ai: '#8A5CC2' };
const WHO_ORDER = ['alex', 'sam', 'ai'];
// Franchise stores (stores.json, prefetched from Naver around every area on the list); square pins, separate layer
const BRANDS = {
  cu: { label: 'CU', code: 'CU', bg: '#652D90' }, gs25: { label: 'GS25', code: 'GS', bg: '#0090D4' },
  '7eleven': { label: '7-Eleven', code: '7', bg: '#F37021' }, emart24: { label: 'emart24', code: 'e24', bg: '#F5B800', ink: '#222' },
  oliveyoung: { label: 'Olive Young', code: 'OY', bg: '#6EAA1E' }, daiso: { label: 'Daiso', code: 'D', bg: '#D7001D' },
  musinsa: { label: 'Musinsa', code: 'M', bg: '#111' }, nyunyu: { label: 'Nyunyu', code: 'N', bg: '#F06FA6' },
};
const WHO_SPARE = ['#F08A24', '#6C5CE7', '#1F9E9A', '#C9A100'];

const state = {
  places: [], days: [], hotel: null, around: null, optional: null,
  status: {}, view: 'today', day: 1, mapAreas: [], mapWhos: [], nearbyFilter: 'todo',
  pos: null, acc: null, source: '', at: '', photos: {},
  lists: [], listTab: 'todo', stores: null, showStores: false, storeBrands: [],
  openNow: false, types: [], wx: null, fx: null, spend: [],
};

// ---------- helpers ----------
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
const col = (row, prefix) => { const k = Object.keys(row).find(k => k.startsWith(prefix)); return k ? row[k] : ''; };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
function toast(msg, action, fn) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  if (action) {
    const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = action;
    b.onclick = e => { e.stopPropagation(); t.hidden = true; fn(); };
    t.append(b);
  }
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 2600);
}
function kmBetween(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function seoulToday() {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  const n = Math.round((Date.parse(ymd) - Date.parse(CONFIG.start)) / 864e5) + 1;
  return n >= 1 && n <= CONFIG.days ? n : 0;
}

// ---------- Naver links ----------
// Phones open the Naver Map app. Directions: no start point = from where you are now.
// Computers have no app to open, so they get Naver Map's website instead.
const ON_PHONE = /iPhone|iPad|Android/i.test(navigator.userAgent);
const webMapUrl = p => `https://map.naver.com/p/search/${enc(p.kr || p.name)}`;
const appName = () => enc(location.hostname || 'seoul-trip');
const goUrl = (p, mode = 'public') => !ON_PHONE ? webMapUrl(p) :
  `nmap://route/${mode}?dlat=${p.lat}&dlng=${p.lng}&dname=${enc(p.kr || p.name)}&appname=${appName()}`;
const placeId = p => (String(p.link || '').match(/place\/(\d+)/) || [])[1];
const infoUrl = p => !ON_PHONE ? webMapUrl(p) : placeId(p)
  ? `nmap://place?id=${placeId(p)}&appname=${appName()}`
  : `nmap://search?query=${enc(p.kr || p.name)}&appname=${appName()}`;

// ---------- photos ----------
// Keyed by Naver place id; chain stores (no single place) are keyed "name:<Place>" with photos from one branch.
const photosFor = p => state.photos[placeId(p)] || state.photos[`name:${p.name}`] || p.rowPhotos || [];
// photos.json holds Naver's original photo URLs; Naver's resizer serves small copies that load from any site.
const photoUrl = (u, type) => `https://search.pstatic.net/common/?src=${enc(u)}&type=${type}`;
function photoStrip(p, type = 'f240_240') {
  if (!p.photos.length) return '';
  return `<div class="photos">${p.photos.map((u, i) =>
    `<img src="${photoUrl(u, type)}" data-photo="${esc(p.key)}" data-i="${i}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="this.remove()">`).join('')}</div>`;
}
function openPhoto(key, i) {
  const p = state.places.find(x => x.key === key);
  if (!p) return;
  const box = $('#lightbox');
  box.innerHTML = `<div class="lb-strip">${p.photos.map(u => `<img src="${photoUrl(u, 'w750')}" referrerpolicy="no-referrer" alt="">`).join('')}</div>
    <div class="lb-cap">${esc(p.name)} · swipe for more · tap to close</div>`;
  box.hidden = false;
  const strip = box.querySelector('.lb-strip');
  strip.scrollLeft = strip.clientWidth * i;
}

// ---------- data ----------
function placeFromRow(r) {
  const planned = String(col(r, 'Planned day') || '');
  const m = planned.match(/^D(\d+)/);
  const p = {
    key: `${r.Place}|${r.Area}`,
    name: r.Place, area: r.Area, kr: col(r, 'Naver name'), type: r.Type,
    link: col(r, 'Naver link'), addr: col(r, 'Address'), notes: r.Notes, match: r.Match, raw: String(col(r, 'Raw row') || ''),
    lat: num(r.Lat), lng: num(r.Lng),
    hours: col(r, 'Hours'), watch: col(r, 'Watch out'), crowd: col(r, 'Weekend crowd'),
    planned, day: m ? +m[1] : 0, stop: num(col(r, 'Stop')), by: String(col(r, 'Added by') || '').trim(),
    rowPhotos: String(r.Photos || '').split(' ').filter(Boolean),
  };
  p.photos = photosFor(p);
  return p;
}
// Places waiting to reach the sheet (added offline) stay on the map until the sheet has them
function setPlaces(rows) {
  state.places = rows.map(placeFromRow);
  const have = new Set(state.places.map(p => p.key));
  for (const x of store.get('pendingPlaces', [])) if (!have.has(x.key)) state.places.push(placeFromRow(x.row));
}
function apply(data, source) {
  setPlaces(data.places || []);
  const it = data.itinerary || [];
  state.days = it.filter(r => /^D\d+$/.test(r[0])).map(r => ({
    n: +r[0].slice(1), date: r[1], area: r[2], morning: r[3], afternoon: r[4], evening: r[5], why: r[6],
  }));
  const hotel = it.find(r => r[0] === 'Hotel');
  state.hotel = hotel && { name: hotel[1], kr: hotel[2], addr: hotel[3], link: hotel[4], stations: hotel[5], tip: hotel[6], ...HOTEL_POS };
  state.around = it.find(r => r[0] === 'Getting around');
  state.optional = it.find(r => r[0] === 'Optional');
  state.lists = mergeLists(data.lists || []);
  state.spend = mergeSpend(data.spend || []);
  state.status = Object.fromEntries((data.status || []).map(s => [s.key, s]));
  Object.assign(state.status, store.get('pendingStatus', {}));
  state.source = source; state.at = data.at || '';
  render();
}

async function fetchJSON(url, opts = {}, ms = 10000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...opts, signal: ctl.signal }); return await r.json(); } finally { clearTimeout(t); }
}

// photos.json: Naver place id -> Naver photo URLs (built from the place pages, refreshed by re-running the fetch)
async function loadPhotos() {
  try { state.photos = await fetchJSON('photos.json'); } catch { return; }
  for (const p of state.places) p.photos = photosFor(p);
  if (state.view !== 'map') render(); else if (map) renderMap();
}

async function load(force) {
  const cached = store.get('data', null);
  if (!force) {
    if (cached) apply(cached, 'saved');
    else apply(await fetchJSON('snapshot.json'), 'snapshot');
  }
  if (!CONFIG.api) return;
  try {
    const live = await fetchJSON(`${CONFIG.api}?t=${CONFIG.token}`);
    if (live.error) throw new Error(live.error);
    store.set('data', live);
    apply(live, 'live');
    flushPending(); flushLists(); flushPlaces(); flushSpend();
    if (force) toast('Updated from the sheet');
  } catch {
    if (force) toast('Offline – showing the saved plan');
  }
}

// ---------- ticks ----------
function who() { return store.get('who', ''); }
// ✕, Esc or a tap outside closes it without saving; a Done tap that opened it then ticks nothing
async function askWho() {
  const d = $('#who'); $('#who-name').value = who(); d.returnValue = '';
  d.showModal();
  await new Promise(res => d.addEventListener('close', res, { once: true }));
  if (d.returnValue !== 'ok') return '';
  const name = $('#who-name').value.trim();
  if (name) store.set('who', name);
  return name;
}
async function toggleDone(key) {
  const by = who() || await askWho();
  if (!by) return false;
  const cur = state.status[key] || {};
  saveStatus({ key, done: !cur.done, note: cur.note || '', rating: cur.rating || '', by });
  return true;
}
function saveStatus(next) {
  next.updated = new Date().toISOString();
  state.status[next.key] = next;
  const pending = store.get('pendingStatus', {}); pending[next.key] = next; store.set('pendingStatus', pending);
  render();
  flushPending();
}
// ❤️ / 👍 / 👎 and a note, once a place is done
const RATINGS = [['love', '❤️', 'Loved'], ['good', '👍', 'Good'], ['meh', '👎', 'Meh']];
const ratingIcon = r => (RATINGS.find(x => x[0] === r) || [])[1] || '';
async function rate(key, patch) {
  const by = who() || await askWho();
  if (!by) return;
  const cur = state.status[key] || {};
  saveStatus({ key, done: true, note: cur.note || '', rating: cur.rating || '', ...patch, by: cur.by || by });
}
function ratingBlock(p) {
  const st = state.status[p.key] || {};
  if (!st.done || p.key === '__hotel') return '';
  return `<div class="rate">
    <div class="rate-h">How was it?</div>
    <div class="rate-btns">${RATINGS.map(([k, e, l]) => `<button class="rate-b ${st.rating === k ? 'on' : ''}" data-rate="${k}" data-rkey="${esc(p.key)}"><span class="re">${e}</span>${l}</button>`).join('')}</div>
    <input class="rate-note" data-rnote="${esc(p.key)}" value="${esc(st.note || '')}" placeholder="Add a note – what to order, tips, worth it?" enterkeyhint="done" autocomplete="off">
  </div>`;
}
async function flushPending() {
  const pending = store.get('pendingStatus', {});
  if (!CONFIG.api || !Object.keys(pending).length) return;
  for (const s of Object.values(pending)) {
    try {
      // text/plain body keeps this a "simple" request, so Apps Script needs no CORS preflight
      const r = await fetchJSON(CONFIG.api, { method: 'POST', body: JSON.stringify({ t: CONFIG.token, ...s }) });
      if (!r.ok) continue;
      const left = store.get('pendingStatus', {}); delete left[s.key]; store.set('pendingStatus', left);
      for (const x of r.status) if (!left[x.key]) state.status[x.key] = x;
    } catch { return; }
  }
  if (state.view !== 'map') render();
}


// ---------- opening hours: "open now", "closes soon" (hours text as written in the sheet's Hours column) ----------
// e.g. "Mon closed, Tue–Fri 11:00–21:00 (break 15:00–17:00), Sat–Sun 10:30–01:00". Days not mentioned = unknown.
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const mins = (h, m) => +h * 60 + +m;
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function parseHours(txt) {
  const days = Array(7).fill(null);
  for (const seg of String(txt || '').split(/,\s*/)) {
    const m = seg.trim().match(/^(Daily|Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:–(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?\s+(.*)$/);
    if (!m) continue;
    const from = m[1] === 'Daily' ? 0 : DOW.indexOf(m[1]), to = m[1] === 'Daily' ? 6 : m[2] ? DOW.indexOf(m[2]) : from;
    let v = null;
    if (/^closed/i.test(m[3])) v = 'closed';
    else {
      const t = m[3].match(/(\d\d):(\d\d)–(\d\d):(\d\d)(?:\s*\(break (\d\d):(\d\d)–(\d\d):(\d\d)\))?/);
      if (t) {
        const o = mins(t[1], t[2]); let c = mins(t[3], t[4]); if (c <= o) c += 1440;   // past midnight
        v = { o, c, bo: t[5] ? mins(t[5], t[6]) : null, bc: t[7] ? mins(t[7], t[8]) : null };
      }
    }
    for (let d = from; d <= to; d++) days[d] = v;
  }
  return days.some(Boolean) ? days : null;
}
function seoulNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { d: DOW.indexOf(parts.weekday), m: mins(parts.hour, parts.minute) };
}
// -> { cls: open | soon | break | closed, text } or null when the hours aren't known
function openState(p) {
  if (p._hrsFor !== p.hours) { p._hrs = parseHours(p.hours); p._hrsFor = p.hours; }
  const days = p._hrs; if (!days) return null;
  const { d, m } = seoulNow();
  const y = days[(d + 6) % 7];
  if (y && y !== 'closed' && y.c > 1440 && m < y.c - 1440) return during(y.c, m + 1440, y);   // still open from last night
  const t = days[d];
  if (t === 'closed') return { cls: 'closed', text: 'Closed today' };
  if (!t) return null;
  if (t.o === 0 && t.c >= 1440) return { cls: 'open', text: 'Open 24 hours' };
  if (m < t.o) return { cls: 'closed', text: `Opens ${hhmm(t.o)}` };
  if (m >= t.c) return { cls: 'closed', text: 'Closed for today' };
  return during(t.c, m, t);
  function during(close, now, t) {
    if (t.bo != null && now >= t.bo && now < t.bc) return { cls: 'break', text: `Break · back ${hhmm(t.bc)}` };
    const left = close - now;
    return left <= 60 ? { cls: 'soon', text: `Closes in ${left} min` } : { cls: 'open', text: `Open till ${hhmm(close)}` };
  }
}
const isOpen = p => ['open', 'soon'].includes(openState(p)?.cls);
const openBadge = p => { const o = openState(p); return o ? `<span class="os os-${o.cls}">${esc(o.text)}</span>` : ''; };

// ---------- place types for the filters ----------
const TYPES = [
  ['eat', '🍽️', 'Eat & drink', /restaurant|korean|bbq|barbecue|pork|beef|grill|noodle|soup|kalguksu|gimbap|tteok|chicken|pasta|pizza|crab|tofu|dakgalbi|naengmyeon|gomtang|samgyetang|hotpot|ramen|sushi|\bfood|kbbq|stew|dumpling|mandu|bossam|gopchang|gukbap|japanese|chinese|western|italian|tonkatsu|seafood|set meal|snack|sandwich|burger|\bbar\b|pub|beer|wine|brew|pocha|cocktail|corn dog|fusion|eclectic|meat|gejang|jjajang|pancake|braised|market|nakgopsae|nakji|octopus|tripe|offal/i],
  ['cafe', '☕', 'Café & dessert', /cafe|café|coffee|카페|커피|dessert|bingsu|matcha|\btea\b|bak(e|ery)|bread|bagel|donut|croissant|gelat|ice cream|cake|patisser|toast|hotteok|mochi/i],
  ['shop', '🛍️', 'Shopping', /shop|store|cloth|fashion|boutique|department|mall|beauty|cosmetic|perfume|shoe|\bbags?\b|handbag|pharmacy|gift|souvenir|book|olive young|homeware|home goods|stationery|sticker|toy|sunglass|glasses|lens|jewel|accessor|apparel|wear|wholesale|kitchenware|market|pop-up|popup|showroom|vintage|select|luggage|nail|character|concept|outlet|duty/i],
  ['see', '📸', 'See & do', /palace|park|museum|gallery|\barts?\b|exhibit|library|tower|deck|view|landmark|village|hanok|alley|street|area|river|stream|island|forest|garden|walk|bridge|fountain|zoo|temple|wall|observatory|cinema|culture|leisure|photo studio|ferry|city|seasonal|lake|festival|memorial|salon|spa/i],
];
function placeTypes(p) {
  if (p._typesFor === p.key) return p._types;
  let t = TYPES.filter(([, , , re]) => re.test(`${p.type} ${p.name}`)).map(x => x[0]);
  const hint = String(p.notes || '').match(/^(Eat|Shop|Visit) ·/);        // AI picks start their note with this
  if (hint) t = [...new Set([...t, { Eat: 'eat', Shop: 'shop', Visit: 'see' }[hint[1]]])];
  if (!t.length) t = TYPES.filter(([, , , re]) => re.test(p.notes || '')).map(x => x[0]);
  p._types = t.length ? t : ['other']; p._typesFor = p.key;
  return p._types;
}

// ---------- food categories: tagged automatically, searchable by everyday names ("kbbq", "noods", "gopchang") ----------
// [key, icon, label, what tags a place (type/name/Korean name/notes), what people type]
const FOOD = [
  ['kbbq', '🥩', 'KBBQ', /bbq|barbecue|grill|(?<!dak)(?<!chicken )galbi|samgyeop|pork belly|hanwoo|korean beef|meat restaurant|(?<!닭)갈비|삼겹|생고기|고기|정육|돼지집|한우|숯불|목살|오겹/i, 'kbbq k-bbq korean bbq bbq barbecue grill galbi kalbi samgyeopsal samgyupsal pork belly beef hanwoo meat 고기 갈비 삼겹살'],
  ['gopchang', '🔥', 'Gopchang & offal', /gopchang|makchang|entrail|tripe|intestin|곱창|막창|대창|양곱|순대국/i, 'gopchang makchang daechang offal intestines tripe entrails 곱창 막창 대창'],
  ['nakgopsae', '🐙', 'Nakgopsae & octopus', /nakgopsae|nakji|octopus|jjukkumi|낙곱새|낙지|쭈꾸미|주꾸미|문어/i, 'nakgopsae nakji octopus jjukkumi webfoot 낙곱새 낙지 쭈꾸미'],
  ['noodles', '🍜', 'Noodles', /noodle|ramen|ramyeon|ramyun|kalguksu|naengmyeon|udon|soba|jjajang|jjamppong|guksu|국수|칼국수|냉면|우동|메밀소바|소바집|짜장|짬뽕|라멘|면옥|막국수/i, 'noodles noodle noods ramen ramyeon ramyun kalguksu naengmyeon cold noodles udon soba jjajangmyeon jjamppong pasta guksu 국수 냉면 면'],
  ['dumplings', '🥟', 'Dumplings', /dumpling|mandu|gyoza|만두|교자/i, 'dumplings mandu gyoza 만두'],
  ['chicken', '🍗', 'Chicken', /chicken|dakgalbi|dakdori|dakhanmari|dakgangjeong|samgyetang|치킨|닭|bhc|kyochon/i, 'chicken fried chicken kfc dakgalbi dakhanmari dakdoritang samgyetang 치킨 닭'],
  ['soup', '🍲', 'Soups & stews', /soup|stew|gukbap|gomtang|seolleongtang|jjigae|jeongol|tang\b|hotpot|haejang|budae|국밥|곰탕|설렁탕|찌개|전골|감자탕|삼계탕|갈비탕|매운탕|해장국|부대찌개/i, 'soup stew gukbap gomtang seolleongtang jjigae kimchi stew budae jjigae hotpot 국밥 찌개 탕'],
  ['seafood', '🦀', 'Seafood & raw crab', /seafood|crab|gejang|\boysters?\b|sashimi|fish market|raw fish|\bclams?\b|\beel\b|\bhoe\b|게장|굴보쌈|횟집|생선회|조개|해물|수산|장어|갈치/i, 'seafood crab raw crab gejang ganjang gejang oysters sashimi hoe fish clams 게장 회 해물'],
  ['bunsik', '🍢', 'Street food & bunsik', /tteokbokki|gimbap|kimbap|bunsik|snack|corn dog|hotteok|eomuk|odeng|sundae|분식|떡볶이|김밥|핫도그|호떡|어묵|꽈배기|kkwabaegi|toast/i, 'street food bunsik tteokbokki ddeokbokki gimbap kimbap corn dog hotdog hotteok fish cake odeng snacks 떡볶이 김밥 분식'],
  ['bossam', '🥬', 'Bossam & jokbal', /bossam|jokbal|보쌈|족발/i, 'bossam jokbal pork trotters 보쌈 족발'],
  ['koreanset', '🍱', 'Korean meals', /set meal|home cooking|hanjeongsik|baekban|bibimbap|bulgogi|tofu|sundubu|kimchi|rice|백반|한정식|비빔밥|불고기|두부|순두부|솥밥|정식|pot rice|solsot|damsot/i, 'korean food set meal hansik bibimbap bulgogi tofu sundubu pot rice home cooking 한식 백반 비빔밥'],
  ['jeon', '🥞', 'Jeon & pancakes', /jeon\b|pancake|bindae|pajeon|전\b|빈대떡|파전|부침/i, 'jeon pancake bindaetteok pajeon makgeolli 전 빈대떡 파전'],
  ['japanese', '🍣', 'Japanese', /japanese|sushi|tonkatsu|katsu|ramen|izakaya|omakase|udon|chobap|일식|초밥|돈가스|돈까스|스시|이자카야|카츠/i, 'japanese sushi tonkatsu katsu omakase izakaya donkatsu 일식 초밥 돈가스'],
  ['chinese', '🥡', 'Chinese & Korean-Chinese', /chinese|jjajang|jjamppong|tangsuyuk|mala|훠궈|짜장|짬뽕|탕수육|중식|마라/i, 'chinese korean chinese jjajangmyeon jjamppong tangsuyuk mala hotpot 중식 짜장면'],
  ['western', '🍕', 'Western, pizza & brunch', /western|pizza|pasta|italian|burger|brunch|steak|sandwich|bagel|피자|파스타|버거|브런치|샌드위치/i, 'western pizza pasta italian burger brunch steak sandwich 피자 파스타'],
  ['bar', '🍻', 'Bars & drinks', /(?<!espresso |coffee |juice |salad )\bbar\b|pub|beer|brew|wine|cocktail|pocha|soju|makgeolli|izakaya|hof|술집|포차|맥주|와인|막걸리|호프|노가리/i, 'bar bars drinks beer craft beer wine cocktail pocha soju makgeolli 술집 포차 맥주'],
  ['cafe', '☕', 'Café', /cafe|café|coffee|카페|커피|roaster|matcha|tea\b/i, 'cafe café coffee latte matcha tea 카페 커피'],
  ['bakery', '🥐', 'Bakery', /bak(e|ery)|bread|bagel|croissant|donut|salt bread|베이커리|빵|도넛|베이글|cake/i, 'bakery bread bagel croissant donut doughnut salt bread cake 빵 베이커리'],
  ['dessert', '🍧', 'Dessert & bingsu', /dessert|bingsu|ice cream|gelat|patbingsu|빙수|아이스크림|젤라또|디저트|mochi|rice cake|떡집|떡카페/i, 'dessert bingsu shaved ice ice cream gelato sweets rice cake 빙수 디저트 아이스크림'],
];
function foodTags(p) {
  if (p._foodFor === p.key + p.type) return p._food;
  const kinds = placeTypes(p), text = [p.type, p.name, p.kr, p.notes].join(' ');
  p._food = kinds.some(k => k === 'eat' || k === 'cafe') ? FOOD.filter(f => f[3].test(text)) : [];
  p._foodFor = p.key + p.type;
  return p._food;
}
const foodLabel = p => { const f = foodTags(p)[0]; return f ? `${f[1]} ${f[2]}` : ''; };
const typeOk = p => !state.types.length || placeTypes(p).some(t => state.types.includes(t));
const openOk = p => !state.openNow || isOpen(p);
// One row of chips (Nearby); the Map uses pills with the same state
function quickChips() {
  return `<div class="chips">
    <button class="chip ${state.openNow ? 'on' : ''}" data-opennow>🕒 Open now</button>
    ${TYPES.map(([k, i, label]) => `<button class="chip ${state.types.includes(k) ? 'on' : ''}" data-tchip="${k}">${i} ${label.split(' ')[0]}</button>`).join('')}
  </div>`;
}

// ---------- weather (Open-Meteo, free, no key): one forecast for Seoul per trip day ----------
const WX = { 0: ['☀️', 'Clear'], 1: ['🌤️', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁️', 'Cloudy'], 45: ['🌫️', 'Fog'], 48: ['🌫️', 'Fog'],
  51: ['🌦️', 'Light drizzle'], 53: ['🌦️', 'Drizzle'], 55: ['🌧️', 'Heavy drizzle'], 61: ['🌧️', 'Light rain'], 63: ['🌧️', 'Rain'], 65: ['🌧️', 'Heavy rain'],
  71: ['🌨️', 'Light snow'], 73: ['🌨️', 'Snow'], 75: ['❄️', 'Heavy snow'], 80: ['🌦️', 'Showers'], 81: ['🌧️', 'Showers'], 82: ['⛈️', 'Heavy showers'],
  95: ['⛈️', 'Thunderstorm'], 96: ['⛈️', 'Thunderstorm'], 99: ['⛈️', 'Thunderstorm'] };
async function loadWeather() {
  // Forecasts only reach about two weeks ahead, and there is nothing to show once the trip is over
  const daysToStart = (Date.parse(CONFIG.start) - Date.now()) / 864e5;
  if (daysToStart + CONFIG.days > 15 || daysToStart + CONFIG.days < 0) return;
  const cached = store.get('wx', null);
  if (cached && Date.now() - cached.at < 3 * 3600e3) { state.wx = cached; return; }
  if (cached) state.wx = cached;
  const end = new Date(Date.parse(CONFIG.start) + (CONFIG.days - 1) * 864e5).toISOString().slice(0, 10);
  try {
    const r = await fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=37.5665&longitude=126.978&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FSeoul&start_date=${CONFIG.start}&end_date=${end}`);
    if (!r.daily) return;
    state.wx = { at: Date.now(), daily: r.daily }; store.set('wx', state.wx);
    if (state.view === 'today') render();
  } catch { /* offline: keep the last forecast */ }
}
function dayWeather(n) {
  const w = state.wx?.daily; if (!w) return null;
  const date = new Date(Date.parse(CONFIG.start) + (n - 1) * 864e5).toISOString().slice(0, 10);
  const i = w.time.indexOf(date); if (i < 0) return null;
  const [icon, label] = WX[w.weather_code[i]] || ['🌡️', ''];
  return { icon, label, hi: Math.round(w.temperature_2m_max[i]), lo: Math.round(w.temperature_2m_min[i]), rain: w.precipitation_probability_max[i] };
}

// ---------- money: SGD <-> KRW (ExchangeRate-API open endpoint, daily rate, saved for offline) ----------
async function loadRate() {
  const c = store.get('fx', null);
  if (c) state.fx = c;
  if (c && Date.now() - c.at < 6 * 3600e3) return;
  try {
    const r = await fetchJSON('https://open.er-api.com/v6/latest/SGD');
    if (r.result !== 'success' || !r.rates?.KRW) return;
    state.fx = { at: Date.now(), krw: r.rates.KRW, updated: r.time_last_update_utc }; store.set('fx', state.fx);
    if (state.view === 'trip' && !document.activeElement?.closest?.('.fx')) render();
  } catch { /* offline */ }
}
const fmtKRW = n => '₩' + Math.round(n).toLocaleString('en-US');
const fmtSGD = n => 'S$' + (n < 10 ? n.toFixed(2) : n < 1000 ? n.toFixed(1) : Math.round(n).toLocaleString('en-US'));
function moneySection() {
  const fx = state.fx;
  if (!fx) return section('💱', 'Money', `<p class="muted small">Exchange rate needs a connection the first time. Open this tab once on Wi-Fi.</p>`);
  const quick = [1000, 5000, 10000, 30000, 50000, 100000];
  return section('💱', 'Money', `
    <div class="fx">
      <label class="fx-row"><span>₩ KRW</span><input id="fx-krw" inputmode="decimal" placeholder="10,000" autocomplete="off"></label>
      <label class="fx-row"><span>S$ SGD</span><input id="fx-sgd" inputmode="decimal" placeholder="${(10000 / fx.krw).toFixed(2)}" autocomplete="off"></label>
    </div>
    <div class="fx-quick">${quick.map(k => `<div><b>${fmtKRW(k)}</b><span>${fmtSGD(k / fx.krw)}</span></div>`).join('')}</div>
    <p class="muted small">S$1 = ₩${fx.krw.toFixed(0)} · rate from ${esc(new Date(fx.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))} · <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates by Exchange Rate API</a>. Your card's rate will differ a little.</p>`,
    `S$1 = ₩${fx.krw.toFixed(0)}`);
}

// ---------- components ----------
function whoList() {
  const rank = w => { const i = WHO_ORDER.indexOf(w.toLowerCase()); return i < 0 ? 99 : i; };
  return [...new Set(state.places.map(p => p.by).filter(Boolean))].sort((a, b) => rank(a) - rank(b));
}
function whoColor(by) {
  if (!by) return OTHER_COLOR;
  const k = by.toLowerCase();
  if (WHO_COLORS[k]) return WHO_COLORS[k];
  const others = whoList().filter(w => !WHO_COLORS[w.toLowerCase()]);
  return WHO_SPARE[Math.max(0, others.indexOf(by)) % WHO_SPARE.length];
}
const whoLabel = by => !by ? '' : by === 'AI' ? '✨ AI pick' : `${by}'s pick`;
const areaLabel = a => a.replace(/\s*\(.*\)/, '').split(' / ').join(' · ');
function mapAreas() {
  return [...new Set(state.places.filter(p => p.lat != null && !['Many branches', 'To confirm'].includes(p.area)).map(p => p.area))];
}

// Notion-style tags: soft background + dark ink, colour names match Notion's select colours
const TAG_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
const WHO_TAG = { alex: 'blue', sam: 'pink', ai: 'purple' };
const tag = (text, color = 'gray', extra = '') => `<span class="tag t-${color}"${extra}>${esc(text)}</span>`;
const whoTag = by => by ? tag(whoLabel(by), WHO_TAG[by.toLowerCase()] || 'orange') : '';
const dayTag = n => n ? tag(`D${n}`, TAG_COLORS[(n + 2) % TAG_COLORS.length]) : '';
const fmtDist = d => d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(1)} km`;
// Page-style emoji icon per place, from its type and notes
const TYPE_ICONS = [
  [/zoo|grand park/i, '🦒'], [/cafe|coffee|카페|커피|dessert|bingsu|matcha|tea/i, '☕'], [/bak|bread|bagel|donut|croissant|toast/i, '🥐'],
  [/\bbar\b|pub|beer|wine|brew|호프|맥주|cocktail/i, '🍺'], [/market/i, '🏮'], [/palace|궁/i, '🏯'], [/tower|deck|view/i, '🗼'],
  [/museum|gallery|library|exhibit|art/i, '🖼️'], [/park|forest|river|stream|garden|island|walk/i, '🌳'],
  [/shop|store|cloth|fashion|boutique|department|mall|beauty|cosmetic|perfume|shoe|bag|pharmacy|gift|souvenir|book|olive young/i, '🛍️'],
  [/bbq|barbecue|pork|beef|grill|restaurant|noodle|soup|kalguksu|gimbap|tteok|chicken|pasta|pizza|crab|tofu|dakgalbi|naengmyeon|gomtang|samgyetang|hotpot|ramen|sushi|food|eat|kbbq|stew|dumpling/i, '🍽️'],
  [/hanok|village|alley|street|area|dong/i, '🏘️'], [/day trip|suwon|nami|wonju/i, '🚆'],
];
const placeIcon = p => (TYPE_ICONS.find(([re]) => re.test(`${p.type} ${p.name} ${p.notes}`)) || [, '📍'])[1];
// Original line-drawing doodle (bucket hat traveller) shown at the top of the plan
const DOODLE = `<svg viewBox="0 0 64 64" class="doodle" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="32" cy="37" r="19" fill="var(--card)"/>
  <path d="M15 26c1.5-9 8.5-15 17-15s15.5 6 17 15" fill="var(--t-pink-bg)"/><path d="M9 27c9 3.5 37 3.5 46 0"/>
  <path d="M23 34c2-1.6 4.5-1.6 6.5 0"/><path d="M36 33.5c2-1.2 4-1 5.5.5"/>
  <circle cx="26.5" cy="39" r="1.7" fill="currentColor" stroke="none"/><circle cx="38.5" cy="39" r="1.7" fill="currentColor" stroke="none"/>
  <path d="M33 37l-3.5 8.5h4.5"/><path d="M27 49.5c3 1.8 7 1.8 10 0"/></svg>`;

function stopCard(p, opts = {}) {
  const st = state.status[p.key] || {};
  return `
  <article class="card stop ${st.done ? 'done' : ''}">
    <div class="st-head">
      <span class="st-icon">${placeIcon(p)}</span>
      <div class="st-title">
        <div class="name">${!opts.showDay && p.stop != null ? `<span class="stopno">${esc(p.stop)}</span>` : ''}${esc(p.name)}</div>
        ${p.kr ? `<div class="kr">${esc(p.kr)}</div>` : ''}
      </div>
      <button class="check ${st.done ? 'on' : ''}" data-done="${esc(p.key)}" aria-label="Mark done"></button>
    </div>
    <div class="tags">${whoTag(p.by)}${opts.showDay ? dayTag(p.day) : ''}${foodTags(p).length ? foodTags(p).map(f => tag(`${f[1]} ${f[2]}`, 'yellow')).join('') : p.type ? tag(p.type) : ''}${opts.dist != null ? `<span class="dist">${fmtDist(opts.dist)}</span>` : ''}</div>
    ${p.hours ? `<div class="prop"><span class="pk">🕒</span><span>${opts.live && openBadge(p) ? openBadge(p) + ' ' : ''}${esc(p.hours)}</span></div>` : ''}
    ${p.watch ? `<div class="callout c-yellow"><span>⚠️</span><span>${esc(p.watch)}</span></div>` : ''}
    ${p.notes ? `<div class="quote">${esc(p.notes)}</div>` : ''}
    ${opts.showDay && p.planned ? `<div class="prop muted"><span class="pk">📅</span><span>${esc(p.planned)}</span></div>` : ''}
    ${st.done ? `<div class="by">Done${st.by ? ' by ' + esc(st.by) : ''}</div>` : ''}
    ${photoStrip(p)}
    <div class="actions">${naverButtons(p)}</div>
  </article>`;
}

function naverButtons(p) {
  return `${p.lat != null ? `<a class="btn primary" href="${goUrl(p)}">🧭 Directions</a>` : ''}
    <a class="btn ${p.lat != null ? '' : 'primary'}" href="${infoUrl(p)}">🗺️ Naver ↗</a>`;
}

function viewTabs(items, sel, attr) {
  return `<div class="vtabs">${items.map(([k, v]) => `<button class="vtab ${String(sel) === String(k) ? 'on' : ''}" data-${attr}="${esc(k)}">${v}</button>`).join('')}</div>`;
}

// ---------- views ----------
function viewToday() {
  const tabs = state.days.map(x => [x.n, `D${x.n} <span class="muted">${esc(x.date.split(' ').slice(0, 2).join(' '))}</span>${dayWeather(x.n) ? ' ' + dayWeather(x.n).icon : ''}`])
    .concat(state.optional ? [['opt', '🔀 Optional']] : []);
  if (state.day === 'opt' && state.optional) return `
    ${viewTabs(tabs, 'opt', 'day')}
    <div class="agent">${DOODLE}<div class="bubble"><div class="b-title">Optional / swap in</div><div class="b-sub">Spare ideas if a day frees up</div></div></div>
    <ul class="bullets big">${String(state.optional[2]).split(' · ').map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    ${state.optional[6] ? `<div class="callout c-gray"><span>💡</span><span>${esc(state.optional[6])}</span></div>` : ''}`;
  const d = state.days.find(x => x.n === state.day) || state.days[0];
  if (!d) return '<p class="muted">No plan loaded.</p>';
  const stops = state.places.filter(p => p.day === d.n).sort((a, b) => (a.stop ?? 99) - (b.stop ?? 99));
  const done = stops.filter(p => state.status[p.key]?.done).length;
  const isToday = seoulToday() === d.n;
  const plan = [['☀️', 'Morning', d.morning], ['🌤️', 'Afternoon', d.afternoon], ['🌙', 'Evening', d.evening]].filter(x => x[2]);
  return `
    ${viewTabs(tabs, d.n, 'day')}
    <div class="agent">
      ${DOODLE}
      <div class="bubble">
        <div class="b-title">D${d.n} · ${esc(d.date)} ${isToday ? tag('Today', 'red') : ''}</div>
        <div class="b-sub">${esc(d.area)}</div>
      </div>
    </div>
    ${(w => w ? `<div class="wx"><span class="wx-i">${w.icon}</span><div><b>${w.hi}° / ${w.lo}°</b> · ${esc(w.label)}<div class="muted small">💧 ${w.rain}% chance of rain · Seoul forecast</div></div></div>` : '')(dayWeather(d.n))}
    <div class="props">${plan.map(([i, k, v]) => `<div class="prop-row"><div class="pk">${i} ${k}</div><div class="pv">${esc(v)}</div></div>`).join('')}</div>
    ${d.why ? `<details class="toggle"><summary>Why this day</summary><p>${esc(d.why)}</p></details>` : ''}
    ${tripFor(d.area) ? tripGuide(tripFor(d.area)) : ''}
    ${stops.length ? `<h3 class="h">Stops <span class="count">${done}/${stops.length}</span></h3>${progress(done, stops.length)}${stops.map(p => stopCard(p, { live: isToday })).join('')}` : ''}`;
}


// ---------- 🚆 day trips: step-by-step options from the hotel (times are door to door estimates; check Naver Map on the day) ----------
const DAY_TRIPS = {
  suwon: {
    title: 'Suwon', match: /suwon/i, dest: { name: '화성행궁', lat: 37.2818785, lng: 127.0137602 }, destLabel: 'Hwaseong Haenggung',
    options: [
      { name: 'Subway (Line 1)', best: 'Cheapest, no booking', time: '≈1 h 20 – 1 h 40', cost: '≈₩2,000 subway + ₩1,500 bus (T-money)', steps: [
        'Start at City Hall station, Line 1',
        'Line 1 train marked Cheonan, Sinchang, Byeongjeom or Seodongtan – NOT Incheon. Express (급행) trains are faster',
        'Ride to Suwon Station (~55–70 min)',
        'Exit 9 → walk ~150 m to the bus stop → bus 11, 13 or 35 to Paldalmun / Hwaseong Haenggung (~10–15 min), or a taxi (~10 min)'] },
      { name: 'Korail train (ITX / Mugunghwa / KTX)', best: 'Fastest, reserved seat', time: '≈1 h 10 – 1 h 20', cost: 'Train ≈₩2,700 (Mugunghwa) – ₩8,400 (KTX)', steps: [
        'Line 1 from City Hall, one stop to Seoul Station',
        'Train from Seoul Station to Suwon (~30 min). Check times and book a seat in the Korail Talk app or at the station machines',
        'Suwon Station → bus 11, 13 or 35 or a taxi to Hwaseong Haenggung (~10–15 min)'] },
      { name: 'Taxi (Kakao T)', best: 'Door to door, no changes', time: '≈1 h – 1 h 30 (traffic)', cost: 'Check the fare estimate in Kakao T – the dearest option', steps: [
        'Order in Kakao T to 화성행궁 (show the driver: 수원 화성행궁)',
        'Saturday traffic out of Seoul can add 30 min – the train is more predictable'] },
    ],
    back: 'Coming back: same way in reverse – Line 1 trains towards Seoul / Cheongnyangni from Suwon Station. Check the last train on Naver Map if you stay late.',
  },
  nami: {
    title: 'Nami Island', match: /nami/i, dest: { name: '남이섬 선착장', lat: 37.803657, lng: 127.5259961 }, destLabel: 'the Nami ferry wharf',
    options: [
      { name: 'ITX-Cheongchun train', best: 'Fastest by public transport', time: '≈1 h 45 – 2 h', cost: 'Train ≈₩5,700 each way + taxi ≈₩5,000', steps: [
        'Line 1 from City Hall direct to Cheongnyangni',
        'ITX-Cheongchun from Cheongnyangni to Gapyeong (~45–50 min). Book a seat in Korail Talk; trains about every 30–40 min',
        'Gapyeong Station → Nami ferry wharf: taxi ~5 min (≈₩5,000), bus 10-4 (infrequent) or walk ~20 min',
        'Buy the Nami entry ticket at the wharf – it includes the return ferry (~5 min ride, every 10–20 min in the daytime)'] },
      { name: 'Gyeongchun Line subway', best: 'Cheapest, no booking', time: '≈2 h – 2 h 15', cost: '≈₩2,000–3,000 on T-money + taxi ≈₩5,000', steps: [
        'Get to Cheongnyangni as above',
        'Gyeongchun Line towards Chuncheon to Gapyeong (~1 h 15 – 1 h 30)',
        'Same last steps: taxi to the wharf, buy the Nami ticket (includes ferry)'] },
      { name: 'Direct shuttle bus', best: 'No changes at all', time: '≈1 h 30 each way', cost: 'Round trip roughly ₩25,000–31,000 (book on Klook or Trazy)', steps: [
        'Book ahead – departs once in the morning (around 09:30 on weekdays) from central Seoul; the booking gives the exact pickup point',
        'Drops you at the wharf; the return time is fixed (afternoon)'] },
    ],
    back: 'Coming back: aim to be at Gapyeong Station by early evening and check the last ITX in Korail Talk before you go. The last ferry back is around 21:00 (sources differ – check at the wharf).',
  },
};
function tripGuide(t, open = true) {
  return `<details class="trip" ${open ? 'open' : ''}><summary>🚆 How to get to ${esc(t.title)}</summary>
    ${t.options.map((o, i) => `<div class="tr-opt">
      <div class="tr-h"><span class="tr-n">${i + 1}</span><b>${esc(o.name)}</b><span class="tr-time">⏱ ${esc(o.time)}</span></div>
      <div class="tr-sub">${esc(o.best)} · ${esc(o.cost)}</div>
      <ol>${o.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>`).join('')}
    <div class="callout c-gray"><span>↩️</span><span>${esc(t.back)}</span></div>
    <a class="btn primary wide" href="${goUrl({ ...t.dest, kr: t.dest.name })}">🧭 Live route to ${esc(t.destLabel)} in Naver Map</a>
    <p class="muted small">Times are door-to-door estimates from the hotel; sources differ a little, so Naver Map's live route is the one to trust on the day.</p>
  </details>`;
}
const tripFor = area => Object.values(DAY_TRIPS).find(t => t.match.test(area || ''));

function progress(n, total) {
  return `<div class="progress"><div style="width:${total ? Math.round(n / total * 100) : 0}%"></div></div>`;
}

function viewNearby() {
  const bar = `<form class="sbar near" data-sform><input id="q-near" type="search" placeholder="Search our places or Naver" value="${esc(SEARCH.q)}" enterkeyhint="search" autocomplete="off" autocorrect="off"></form>`;
  if (searching()) return `${bar}<div data-sr>${searchResults()}</div>`;
  const o = origin();
  const list = state.places
    .filter(p => p.lat != null && typeOk(p) && openOk(p))
    .filter(p => state.nearbyFilter === 'all' || !state.status[p.key]?.done)
    .map(p => ({ p, d: kmBetween(o, p) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 50);
  return `${bar}
    <div class="ios-seg">
      <button data-filter="todo" class="${state.nearbyFilter === 'todo' ? 'on' : ''}">Not done</button>
      <button data-filter="all" class="${state.nearbyFilter === 'all' ? 'on' : ''}">All places</button>
    </div>
    ${quickChips()}
    <p class="ios-foot">Nearest to ${o.label} first${o.label === 'you' ? '' : ' · <button class="link" id="use-loc">Use my location</button>'}</p>
    <div class="ios-group">${list.map(x => placeRow(x.p, x.d)).join('') || `<div class="ios-empty">Nothing matches${state.openNow ? ' that is open right now' : ''}. Turn a filter off above.</div>`}</div>`;
}

// Info tab: reference card per topic, settings folded away at the bottom
const LINE_COLORS = { 1: '#0052A4', 2: '#00A84D', 3: '#EF7C1C', 4: '#00A5DE', 5: '#996CAC', 6: '#CD7C2F', 7: '#747F00', 8: '#E6186C', 9: '#BDB092' };
const section = (icon, title, body, sub = '') => `
  <section class="sec"><div class="sec-h"><span class="sec-i">${icon}</span><span>${title}</span>${sub ? `<span class="sec-sub">${sub}</span>` : ''}</div><div class="sec-b">${body}</div></section>`;
function viewTrip() {
  const h = state.hotel;
  const ar = state.around || [];
  const around = ar.slice(2).filter(Boolean);
  const done = state.places.filter(p => state.status[p.key]?.done).length;
  const row = (k, v) => `<div class="prop-row"><div class="pk">${k}</div><div class="pv">${v}</div></div>`;
  const line = a => { const m = a.match(/^Line (\d):\s*(.*)$/);
    return m ? `<li class="line"><span class="ln" style="background:${LINE_COLORS[m[1]]}">${m[1]}</span><span>${esc(m[2])}</span></li>` : `<li class="line"><span class="ln walk">🚶</span><span>${esc(a.replace(/^Walkable:\s*/, ''))}</span></li>`; };
  return `
    ${h ? section('🏨', 'Hotel', `
      <div class="callout c-blue taxi">
        <span>🚕</span>
        <div><div class="muted small">Show this to the taxi driver</div><div class="big-kr">${esc(h.kr)}</div><div class="addr">${esc(h.addr)}</div></div>
      </div>
      <div class="actions">
        <button class="btn primary" id="copy-addr">Copy address</button>
        <a class="btn" href="${goUrl(h)}">Directions back</a>
      </div>
      <div class="props">${row('Name', esc(h.name))}${row('Subway', esc(String(h.stations).replace(/^nearest stations:\s*/i, '')))}</div>
      <a class="sec-link" href="${infoUrl(h)}">Open hotel in Naver ↗</a>`) : ''}
    ${moneySection()}
    ${section('🚆', 'Day trips', Object.values(DAY_TRIPS).map(t => tripGuide(t, false)).join(''))}
    ${phraseSection()}
    ${section('✈️', 'Flights', `
      <div class="flight"><div class="f-k">Arrive</div><div class="f-v"><b>Mon 5 Apr · 10:00</b><span>Incheon (ICN)</span></div></div>
      <div class="flight"><div class="f-k">Depart</div><div class="f-v"><b>Wed 7 Apr · 20:00</b><span>Incheon (ICN) · leave hotel ~16:00</span></div></div>`)}
    ${around.length ? section('🚇', 'Getting around', `<ul class="lines">${around.map(line).join('')}</ul>`, esc(ar[1] || '')) : ''}
    <details class="sec settings">
      <summary class="sec-h"><span class="sec-i">⚙️</span><span>This phone &amp; settings</span><span class="sec-sub">${esc(who() || 'name not set')}</span></summary>
      <div class="sec-b">
        <div class="props">${row('Name', esc(who() || '—'))}${row('Done', `${done} of ${state.places.length} places`)}${row('Data', esc(syncLabel()))}</div>
        <div class="actions"><button class="btn" id="set-who">Change name</button>${CONFIG.api ? '<button class="btn" id="refresh">Refresh</button>' : ''}${CONFIG.sheet ? `<a class="btn" href="${CONFIG.sheet}" target="_blank" rel="noopener">Sheet ↗</a>` : ''}</div>
      </div>
    </details>`;
}

// ---------- lists (to-do & shopping, packing) ----------
// Synced through the sheet's Lists tab; edits queue on the phone until they reach the sheet.
const LIST_TABS = { todo: 'To-do & shopping', packing: 'Packing' };
function mergeLists(server) {
  const byId = Object.fromEntries(server.map(x => [x.id, x]));
  for (const x of Object.values(store.get('pendingLists', {}))) byId[x.id] = x;
  return Object.values(byId).filter(x => !x.deleted);
}
function saveItem(item) {
  const next = { ...item, by: who() || item.by || '', updated: new Date().toISOString() };
  state.lists = state.lists.filter(x => x.id !== next.id).concat(next.deleted ? [] : [next]);
  const pending = store.get('pendingLists', {}); pending[next.id] = next; store.set('pendingLists', pending);
  render();
  flushLists();
}
async function flushLists() {
  const pending = store.get('pendingLists', {});
  if (!CONFIG.api || !Object.keys(pending).length) return;
  for (const item of Object.values(pending)) {
    try {
      const r = await fetchJSON(CONFIG.api, { method: 'POST', body: JSON.stringify({ t: CONFIG.token, op: 'list', item }) });
      if (!r.ok) continue;
      const left = store.get('pendingLists', {});
      if (left[item.id]?.updated === item.updated) delete left[item.id];
      store.set('pendingLists', left);
      state.lists = mergeLists(r.lists);
    } catch { return; }
  }
  if (state.view === 'lists') render();
}
const confirmPlaces = () => state.places.filter(p => p.area === 'To confirm');
const visitedPlaces = () => state.places.filter(p => state.status[p.key]?.done);
const listTabs = tab => viewTabs([['todo', '📝 To-do'], ['packing', '🧳 Packing'], ['spend', '💸 Spend'],
  ['visited', `⭐ Visited <span class="muted">${visitedPlaces().length}</span>`], ['confirm', `❓ To confirm <span class="muted">${confirmPlaces().length}</span>`]], tab, 'listtab');
function viewLists() {
  const tab = state.listTab;
  if (tab === 'spend') return listTabs(tab) + viewSpend();
  if (tab === 'visited') return listTabs(tab) + viewVisited();
  if (tab === 'confirm') return `
    ${listTabs(tab)}
    <div class="callout c-yellow"><span>💡</span><span>Places we couldn't pin down on Naver. Found one? Search it on the Map tab and tap ＋ Add.</span></div>
    ${confirmPlaces().map(p => stopCard(p, { showDay: true })).join('') || '<p class="muted">All confirmed.</p>'}`;
  const items = state.lists.filter(x => x.list === tab)
    .sort((a, b) => (a.done - b.done) || String(a.id).localeCompare(String(b.id)));
  const done = items.filter(x => x.done).length;
  return `
    ${listTabs(tab)}
    <div class="list-meta"><span>${tab === 'packing' ? 'Packed' : 'Done'} ${done}/${items.length}</span>${progress(done, items.length)}</div>
    <form id="add-item" class="add-row">
      <button type="submit" class="plus" aria-label="Add">＋</button>
      <input id="new-item" placeholder="${tab === 'packing' ? 'Add something to pack' : 'Add a to-do or thing to buy'}" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="add-go">Add</button>
    </form>
    <div class="todo">
      ${items.map(x => `
      <div class="li ${x.done ? 'done' : ''}">
        <button class="check ${x.done ? 'on' : ''}" data-litem="${esc(x.id)}" aria-label="Tick"></button>
        <div class="li-body" data-ledit="${esc(x.id)}">
          <div class="li-text">${esc(x.text)}</div>
          ${x.note ? `<div class="li-note">${esc(x.note)}</div>` : ''}
          ${x.done && x.by ? `<div class="by">${esc(x.by)}</div>` : ''}
        </div>
      </div>`).join('') || '<p class="muted">Nothing here yet.</p>'}
    </div>
    <p class="muted small">Tap an item to edit or delete it. With a sheet connected, both phones see the same lists.</p>`;
}

// ---------- ⭐ Visited: everywhere you've ticked off, with your ratings and notes ----------
const seoulDate = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(iso ? new Date(iso) : new Date());
const dayLabel = ymd => new Date(ymd + 'T12:00:00+09:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Seoul' });
function viewVisited() {
  const done = visitedPlaces().map(p => ({ p, st: state.status[p.key] })).sort((a, b) => String(b.st.updated).localeCompare(String(a.st.updated)));
  if (!done.length) return `<div class="callout c-gray"><span>⭐</span><span>Places you tick off show up here, with your ❤️ / 👍 / 👎 and notes. Tap Done on any place, then rate it.</span></div>`;
  const n = r => done.filter(x => x.st.rating === r).length;
  const groups = {};
  for (const x of done) (groups[seoulDate(x.st.updated)] ||= []).push(x);
  return `
    <div class="list-meta"><span>${done.length} visited · ❤️ ${n('love')} · 👍 ${n('good')} · 👎 ${n('meh')}</span></div>
    ${Object.entries(groups).map(([d, xs]) => `
      <h3 class="h small-h">${esc(dayLabel(d))}</h3>
      <div class="vis">${xs.map(({ p, st }) => `
        <button class="vis-row" data-open="${esc(p.key)}">
          <span class="vis-r">${ratingIcon(st.rating) || '☑️'}</span>
          <span class="vis-m"><span class="vis-t">${esc(p.name)}</span>
            <span class="vis-s">${esc([p.type, areaLabel(p.area || '')].filter(Boolean).join(' · '))}</span>
            ${st.note ? `<span class="vis-n">“${esc(st.note)}”</span>` : ''}</span>
        </button>`).join('')}</div>`).join('')}
    <p class="muted small">Tap a place to change its rating or note.</p>`;
}

// ---------- 💸 Spend: shared log in KRW, shown in SGD, split between the two of you ----------
const SPEND_CATS = [['food', '🍽️', 'Food'], ['cafe', '☕', 'Café'], ['shop', '🛍️', 'Shopping'], ['transport', '🚇', 'Transport'], ['fun', '🎟️', 'Activities'], ['other', '📦', 'Other']];
const PAYERS = ['Alex', 'Sam'];
const catIcon = c => (SPEND_CATS.find(x => x[0] === c) || SPEND_CATS[5])[1];
const sgd = krw => state.fx ? fmtSGD(krw / state.fx.krw) : '';
function mergeSpend(server) {
  const byId = Object.fromEntries(server.map(x => [x.id, x]));
  for (const x of Object.values(store.get('pendingSpend', {}))) byId[x.id] = x;
  return Object.values(byId).filter(x => !x.deleted);
}
function saveSpend(item) {
  const next = { ...item, by: who() || item.by || '', updated: new Date().toISOString() };
  state.spend = state.spend.filter(x => x.id !== next.id).concat(next.deleted ? [] : [next]);
  const pending = store.get('pendingSpend', {}); pending[next.id] = next; store.set('pendingSpend', pending);
  render();
  flushSpend();
}
async function flushSpend() {
  const pending = store.get('pendingSpend', {});
  if (!CONFIG.api || !Object.keys(pending).length) return;
  for (const item of Object.values(pending)) {
    try {
      const r = await fetchJSON(CONFIG.api, { method: 'POST', body: JSON.stringify({ t: CONFIG.token, op: 'spend', item }) });
      if (!r.ok) continue;
      const left = store.get('pendingSpend', {});
      if (left[item.id]?.updated === item.updated) delete left[item.id];
      store.set('pendingSpend', left);
      state.spend = mergeSpend(r.spend);
    } catch { return; }
  }
  if (state.view === 'lists' && state.listTab === 'spend') render();
}
function viewSpend() {
  const xs = [...state.spend].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.updated).localeCompare(String(a.updated)));
  const total = xs.reduce((t, x) => t + (+x.krw || 0), 0), today = seoulDate();
  const todayT = xs.filter(x => x.date === today).reduce((t, x) => t + (+x.krw || 0), 0);
  const paid = Object.fromEntries(PAYERS.map(p => [p, xs.filter(x => x.paidBy === p).reduce((t, x) => t + (+x.krw || 0), 0)]));
  const diff = (paid.Alex - paid.Sam) / 2;
  const settle = Math.abs(diff) < 1 ? 'All square' : `${diff > 0 ? 'Sam owes Alex' : 'Alex owes Sam'} ${fmtKRW(Math.abs(diff))}${sgd(Math.abs(diff)) ? ` (${sgd(Math.abs(diff))})` : ''} to split 50/50`;
  const byCat = SPEND_CATS.map(([k, i]) => [i, xs.filter(x => (x.cat || 'other') === k).reduce((t, x) => t + (+x.krw || 0), 0)]).filter(x => x[1]);
  const groups = {};
  for (const x of xs) (groups[x.date || today] ||= []).push(x);
  return `
    <div class="spend-sum">
      <div class="ss-main"><div class="ss-k">Total</div><div class="ss-v">${fmtKRW(total)}</div><div class="ss-s">${sgd(total) || '&nbsp;'}</div></div>
      <div class="ss-main"><div class="ss-k">Today</div><div class="ss-v">${fmtKRW(todayT)}</div><div class="ss-s">${sgd(todayT) || '&nbsp;'}</div></div>
    </div>
    ${total ? `<div class="props">${PAYERS.map(p => `<div class="prop-row"><div class="pk">${p} paid</div><div class="pv">${fmtKRW(paid[p])} ${sgd(paid[p]) ? `<span class="muted">· ${sgd(paid[p])}</span>` : ''}</div></div>`).join('')}
      <div class="prop-row"><div class="pk">Split</div><div class="pv"><b>${esc(settle)}</b></div></div></div>
      <div class="cat-line">${byCat.map(([i, v]) => `<span>${i} ${fmtKRW(v)}</span>`).join('')}</div>` : ''}
    <button class="btn primary wide" data-spendnew>＋ Add spending</button>
    ${Object.entries(groups).map(([d, ys]) => `
      <h3 class="h small-h">${esc(dayLabel(d))} <span class="count">${fmtKRW(ys.reduce((t, x) => t + (+x.krw || 0), 0))}</span></h3>
      <div class="spend-list">${ys.map(x => `
        <button class="sp-row" data-spend="${esc(x.id)}">
          <span class="sp-i">${catIcon(x.cat)}</span>
          <span class="sp-m"><span class="sp-t">${esc(x.what || 'Spending')}</span><span class="sp-s">Paid by ${esc(x.paidBy || '—')}</span></span>
          <span class="sp-a"><b>${fmtKRW(+x.krw || 0)}</b><span>${sgd(+x.krw || 0)}</span></span>
        </button>`).join('')}</div>`).join('') || '<p class="muted">Nothing logged yet. Add your first spend above.</p>'}
    <p class="muted small">With a sheet connected, both phones see the same log. Tap an entry to edit or delete it.</p>`;
}
let SPEND_EDIT = null;
function spendForm(id) {
  const x = id ? state.spend.find(y => y.id === id) : null;
  SPEND_EDIT = x ? x.id : 'n' + Date.now().toString(36);
  const payer = x?.paidBy || store.get('payer', PAYERS[0]), cat = x?.cat || store.get('spendCat', 'food');
  openModal(`<div class="sh-grab"></div>
    <div class="nav-bar"><button class="nav-btn" data-addcancel>Cancel</button><div class="nav-title">${x ? 'Edit spending' : 'Add spending'}</div><button class="nav-btn bold" data-spendsave>Save</button></div>
    <div class="sh-scroll"><form id="spend-form" class="ios-form">
      <div class="ios-group">
        <label class="f-row big"><span>₩</span><input id="sf-krw" inputmode="numeric" placeholder="0" value="${x ? (+x.krw).toLocaleString('en-US') : ''}" autocomplete="off"><em id="sf-sgd" class="sf-sgd">${x ? sgd(+x.krw) : ''}</em><button type="button" class="scan-b" data-scan>📷 Scan</button></label>
        <label class="f-row"><span>What</span><input id="sf-what" placeholder="e.g. Olive Young, dinner" value="${esc(x?.what || '')}" autocomplete="off"></label>
        <label class="f-row"><span>Date</span><input id="sf-date" type="date" value="${esc(x?.date || seoulDate())}"></label>
      </div>
      <div id="scan-tip" class="scan-tip" hidden>
        <div class="scan-opt"><b>Option A · copy from a photo</b> (works on every iPhone)
          <ol><li>Take a photo of the receipt → open it in Photos</li><li>Press and hold the <b>total</b> → <b>Copy</b></li><li>Come back here and tap <b>📋 Paste total</b></li></ol>
          <button type="button" class="btn primary wide" data-pastetotal>📋 Paste total</button></div>
        <div class="scan-opt"><b>Option B · scan live</b> (if your iPhone offers it)
          <input id="sf-scan" class="scan-in" placeholder="Tap here, then tap again for Scan Text" enterkeyhint="done">
          <p class="muted small">Tap inside the box, tap again to open the menu and look for <b>Scan Text</b> (sometimes under AutoFill). Point at the total, tap Insert – the amount moves into ₩ by itself.</p></div>
      </div>
      <details class="scan-help"><summary>📷 Which number on a Korean receipt?</summary>
        <div class="sh-t"><div><b>Pick</b></div><div></div>
          <div>합계 · 총액</div><div>Total</div>
          <div>결제금액 · 받을금액</div><div>Amount paid (after discounts)</div>
          <div>승인금액</div><div>Card slip: amount charged</div>
          <div class="sh-skip"><b>Skip</b></div><div></div>
          <div>부가세</div><div>VAT (already in the total)</div>
          <div>공급가액 · 과세물품가액</div><div>Price before VAT</div>
          <div>할인</div><div>Discount</div>
          <div>받은금액 · 거스름돈</div><div>Cash handed over · change</div>
        </div>
        <p class="muted small">No signal needed – Scan Text runs on the iPhone. You can also scan the shop name into the What box.</p>
      </details>
      <div class="sr-h">Category</div>
      <div class="cat-pick">${SPEND_CATS.map(([k, i, l]) => `<button type="button" data-scat="${k}" class="${cat === k ? 'on' : ''}">${i}<span>${l}</span></button>`).join('')}</div>
      <div class="sr-h">Paid by</div>
      <div class="ios-seg" id="sf-payer">${PAYERS.map(p => `<button type="button" data-spayer="${p}" class="${payer === p ? 'on' : ''}">${p}</button>`).join('')}</div>
      ${x ? '<div class="ios-group"><button type="button" class="ios-row danger" data-spenddel><span class="r-main"><b>Delete</b></span></button></div>' : ''}
    </form></div>
    <div class="sh-foot"><button class="ios-cta" data-spendsave>Save</button></div>`);
  if (!x) setTimeout(() => $('#sf-krw')?.focus(), 300);
}
function submitSpend(del) {
  const krw = +String($('#sf-krw').value).replace(/[^\d]/g, '');
  if (!del && !krw) return toast('Enter an amount in ₩');
  const cat = document.querySelector('[data-scat].on')?.dataset.scat || 'other', payer = document.querySelector('[data-spayer].on')?.dataset.spayer || PAYERS[0];
  store.set('payer', payer); store.set('spendCat', cat);
  const old = state.spend.find(y => y.id === SPEND_EDIT) || {};
  saveSpend({ ...old, id: SPEND_EDIT, krw, what: $('#sf-what').value.trim(), date: $('#sf-date').value || seoulDate(), cat, paidBy: payer, deleted: !!del });
  closeModal();
  toast(del ? 'Deleted' : `Saved ${fmtKRW(krw)}${sgd(krw) ? ' · ' + sgd(krw) : ''}`);
}

// ---------- 🗣️ Korean phrases: tap for a full-screen card to show staff ----------
const PHRASES = [
  { id: 'tax', icon: '🧾', label: 'Instant tax refund', kr: '택스프리 즉시 환급 되나요?\n여권 여기 있어요.', en: 'Can I get the instant tax refund? Here’s my passport.' },
  { id: 'veg', icon: '🥬', label: 'Anything without meat?', kr: '고기가 안 들어간 메뉴 있어요?', en: 'Do you have anything without meat?' },
  { id: 'spicy', icon: '🌶️', label: 'Not spicy, please', kr: '안 맵게 해 주세요.', en: 'Not spicy, please.' },
  { id: 'lessspicy', icon: '🌶️', label: 'A little less spicy', kr: '조금 덜 맵게 해 주세요.', en: 'A little less spicy, please.' },
  { id: 'card', icon: '💳', label: 'Can I pay by card?', kr: '카드 결제 되나요?', en: 'Can I pay by card?' },
  { id: 'two', icon: '✌️', label: 'Table for two', kr: '두 명이에요.', en: 'Two people, please.' },
  { id: 'wait', icon: '⏳', label: 'How long is the wait?', kr: '얼마나 기다려야 해요?', en: 'How long is the wait?' },
  { id: 'takeaway', icon: '🥡', label: 'Take away', kr: '포장해 주세요.', en: 'To take away, please.' },
  { id: 'water', icon: '💧', label: 'Water, please', kr: '물 좀 주세요.', en: 'Water, please.' },
  { id: 'bill', icon: '🧾', label: 'We’d like to pay', kr: '계산할게요.', en: 'We’d like to pay, please.' },
  { id: 'size', icon: '👕', label: 'Another size?', kr: '이거 다른 사이즈 있어요?', en: 'Do you have this in another size?' },
  { id: 'toilet', icon: '🚻', label: 'Where’s the toilet?', kr: '화장실 어디예요?', en: 'Where’s the toilet?' },
  { id: 'photo', icon: '📸', label: 'Take a photo of us?', kr: '사진 좀 찍어 주실 수 있어요?', en: 'Could you take a photo of us?' },
  { id: 'thanks', icon: '🙏', label: 'Thank you', kr: '감사합니다!', en: 'Thank you!' },
];
function phraseSection() {
  return section('🗣️', 'Korean phrases', `
    <div class="phr">${PHRASES.map(x => `<button class="phr-b ${x.alert ? 'alert' : ''}" data-phrase="${x.id}"><span>${x.icon}</span>${esc(x.label)}</button>`).join('')}</div>
    <p class="muted small">Tap one to show it full screen. 🔊 reads it out in Korean.</p>`, 'tap to show');
}
function showPhrase(id) {
  const x = PHRASES.find(y => y.id === id); if (!x) return;
  const box = $('#phrase');
  box.innerHTML = `<button class="xbtn ph-x" data-phraseclose aria-label="Close">✕</button>
    <div class="ph-kr ${x.alert ? 'alert' : ''}">${esc(x.kr).replace(/\n/g, '<br>')}</div>
    <div class="ph-en">${esc(x.en)}</div>
    ${'speechSynthesis' in window ? `<button class="btn primary ph-say" data-say="${x.id}">🔊 Play in Korean</button>` : ''}`;
  box.hidden = false;
}
function say(id) {
  const x = PHRASES.find(y => y.id === id); if (!x || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(x.kr.replace(/\n/g, ' ')); u.lang = 'ko-KR'; u.rate = 0.9;
  speechSynthesis.speak(u);
}

async function editItem(id) {
  const x = state.lists.find(i => i.id === id);
  if (!x) return;
  const d = $('#item'); $('#item-text').value = x.text; $('#item-note').value = x.note || '';
  d.showModal();
  await new Promise(res => d.addEventListener('close', res, { once: true }));
  if (d.returnValue === 'delete') return saveItem({ ...x, deleted: true });
  if (d.returnValue === 'save' && $('#item-text').value.trim()) saveItem({ ...x, text: $('#item-text').value.trim(), note: $('#item-note').value.trim() });
}

// ---------- map (Apple Maps style: full-screen map, floating filter bar, bottom sheet) ----------
let map, layer, meMarker, storeLayer;
const SHEET = { mode: 'list', key: null, detent: 'peek' };
function toggleIn(list, x) { return !x ? [] : list.includes(x) ? list.filter(y => y !== x) : [...list, x]; }
const passes = p => p.lat != null && (!state.mapAreas.length || state.mapAreas.includes(p.area)) && (!state.mapWhos.length || state.mapWhos.includes(p.by)) && typeOk(p) && openOk(p);
const hotelPlace = () => ({ key: '__hotel', name: state.hotel?.name || 'Hotel', kr: state.hotel?.kr || '', type: 'Hotel', addr: state.hotel?.addr,
  link: state.hotel?.link, lat: HOTEL_POS.lat, lng: HOTEL_POS.lng, photos: [], notes: state.hotel?.stations || '', by: '' });
const findPlace = key => key === '__hotel' ? hotelPlace() : state.places.find(p => p.key === key);
// Where distances are measured from: you (when you're in Seoul), else the map centre / hotel
function origin() {
  if (state.pos && kmBetween(state.pos, HOTEL_POS) < 60) return { ...state.pos, label: 'you' };
  if (map && state.view === 'map') { const c = map.getCenter(); return { lat: c.lat, lng: c.lng, label: 'map centre' }; }
  return { ...HOTEL_POS, label: 'the hotel' };
}

// Filter bar: three pills; each opens a checklist sheet
function filterBar() {
  const A = state.mapAreas, W = state.mapWhos;
  const areaTxt = !A.length ? 'All areas' : areaLabel(A[0]).split(' · ')[0] + (A.length > 1 ? ` +${A.length - 1}` : '');
  const whoTxt = !W.length ? 'Everyone' : W.join(', ');
  const stTxt = state.showStores ? (state.storeBrands.length ? `Stores · ${state.storeBrands.length}` : 'Stores') : 'Stores';
  const chev = '<svg viewBox="0 0 12 12" class="chev"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const T = state.types;
  const typeTxt = !T.length ? 'Type' : T.length === 1 ? TYPES.find(x => x[0] === T[0])?.slice(1, 3).join(' ') || 'Other' : `Type · ${T.length}`;
  $('#map-top').innerHTML = `
    <button class="pill ${state.openNow ? 'on' : ''}" data-opennow>🕒 Open now</button>
    <button class="pill ${T.length ? 'on' : ''}" data-fsheet="type">${esc(typeTxt)}${chev}</button>
    <button class="pill ${A.length ? 'on' : ''}" data-fsheet="area">${esc(areaTxt)}${chev}</button>
    <button class="pill ${W.length ? 'on' : ''}" data-fsheet="who">${esc(whoTxt)}${chev}</button>
    <button class="pill ${state.showStores ? 'on' : ''}" data-fsheet="stores">🏪 ${esc(stTxt)}${chev}</button>`;
}

function pinIcon(p, done) {
  const letter = p.by === 'AI' ? '✨' : esc((p.by || '?')[0].toUpperCase());
  return L.divIcon({
    className: '', iconSize: [28, 28], iconAnchor: [14, 14],
    html: `<div class="pin${done ? ' done' : ''}${SHEET.key === p.key ? ' sel' : ''}" style="background:${whoColor(p.by)}">${letter}</div>`,
  });
}
async function loadStores() {
  if (state.stores) return state.stores;
  try { state.stores = Object.entries(await fetchJSON('stores.json')).map(([id, s]) => ({ id, ...s })); }
  catch { state.stores = []; toast('Store list needs a connection the first time'); }
  return state.stores;
}
function storeIcon(s) {
  const v = BRANDS[s.b];
  return L.divIcon({ className: '', iconSize: [24, 20], iconAnchor: [12, 10],
    html: `<div class="spin" style="background:${v.bg};color:${v.ink || '#fff'}">${v.code}</div>` });
}
// Draws only the stores inside the visible map, and only when zoomed in enough to be useful
function drawStores() {
  if (!map || !storeLayer) return;
  storeLayer.clearLayers();
  const hint = state.showStores && state.stores && map.getZoom() < 14;
  $('#store-hint').hidden = !hint;
  if (!state.showStores || !state.stores || hint) return;
  const bounds = map.getBounds().pad(0.2), B = state.storeBrands;
  for (const s of state.stores) {
    if ((B.length && !B.includes(s.b)) || !bounds.contains([s.lat, s.lng])) continue;
    L.marker([s.lat, s.lng], { icon: storeIcon(s), zIndexOffset: -500 }).on('click', () => openStore(s)).addTo(storeLayer);
  }
}

function renderMap() {
  filterBar();
  if (!window.L) { $('#map').innerHTML = '<p class="muted" style="padding:16px">Map needs a connection the first time it loads.</p>'; return; }
  if (!map) {
    map = L.map('map', { zoomControl: false, attributionControl: false }).setView([HOTEL_POS.lat, HOTEL_POS.lng], 12);
    // Standard OSM tiles, muted with a CSS filter (style.css); keyless basemaps are scarce
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, crossOrigin: true }).addTo(map);
    L.control.attribution({ position: 'topright', prefix: false }).addAttribution('© OpenStreetMap').addTo(map);
    layer = L.layerGroup().addTo(map);
    storeLayer = L.layerGroup().addTo(map);
    let t;
    map.on('moveend', () => { drawStores(); clearTimeout(t); t = setTimeout(() => { if (SHEET.mode === 'list' && !searching()) renderSheet(); }, 150); });
    map.on('click', () => { if (SHEET.mode !== 'list') backToList(); });
    initSheetDrag();
  }
  if (state.showStores) loadStores().then(drawStores); else drawStores();
  const A = state.mapAreas, pts = drawPins();
  if (!A.length) pts.push([HOTEL_POS.lat, HOTEL_POS.lng]);
  const refit = state.fitKey !== A.join('|');
  state.fitKey = A.join('|');
  setTimeout(() => {
    map.invalidateSize();
    setDetent(SHEET.detent, false);
    if (refit) {
      // "All areas" stays on the city; fitting every pin would zoom out to the day trips
      const pad = { paddingTopLeft: [30, 70], paddingBottomRight: [30, sheetHeight() + 20], maxZoom: 15 };
      if (!A.length) map.setView([HOTEL_POS.lat, HOTEL_POS.lng], 12);
      else if (pts.length > 1) map.fitBounds(pts, pad);
      else if (pts.length) map.setView(pts[0], 15);
    }
    renderSheet();
  }, 0);
  watchMe();
}

// While searching, only the matching places keep their pins
function drawPins() {
  layer.clearLayers();
  const pts = [];
  for (const p of state.places) {
    if (!passes(p) || (searching() && !matches(p, SEARCH.q))) continue;
    L.marker([p.lat, p.lng], { icon: pinIcon(p, state.status[p.key]?.done), zIndexOffset: SHEET.key === p.key ? 800 : 0 })
      .on('click', () => openOnMap(p.key)).addTo(layer);
    pts.push([p.lat, p.lng]);
  }
  L.marker([HOTEL_POS.lat, HOTEL_POS.lng], { icon: L.divIcon({ className: 'hotel-pin', html: '🏨', iconSize: [28, 28], iconAnchor: [14, 14] }) })
    .on('click', () => openOnMap('__hotel')).addTo(layer);
  return pts;
}

// ---------- bottom sheet ----------
function detentPx(d) {
  const h = $('#map-wrap').clientHeight;
  return d === 'full' ? h - 64 : d === 'half' ? Math.round(h * 0.46) : 104;
}
const sheetHeight = () => $('#msheet').getBoundingClientRect().height || detentPx(SHEET.detent);
function setDetent(d, animate = true) {
  SHEET.detent = d;
  const el = $('#msheet');
  el.classList.toggle('anim', animate);
  el.style.height = detentPx(d) + 'px';
  el.dataset.detent = d;
}
function initSheetDrag() {
  const el = $('#msheet'), handle = $('#msheet-handle');
  let y0, h0, t0, moved;
  handle.addEventListener('pointerdown', e => { y0 = e.clientY; h0 = el.getBoundingClientRect().height; t0 = Date.now(); moved = false; el.classList.remove('anim'); handle.setPointerCapture(e.pointerId); });
  handle.addEventListener('pointermove', e => {
    if (y0 == null) return;
    const dy = y0 - e.clientY; if (Math.abs(dy) > 4) moved = true;
    el.style.height = Math.max(70, Math.min(detentPx('full'), h0 + dy)) + 'px';
  });
  handle.addEventListener('pointerup', e => {
    if (y0 == null) return;
    const h = el.getBoundingClientRect().height, v = (y0 - e.clientY) / Math.max(1, Date.now() - t0);
    y0 = null;
    if (!moved) return setDetent(SHEET.detent === 'peek' ? 'half' : SHEET.detent === 'half' ? 'full' : 'half');
    const order = ['peek', 'half', 'full'];
    let d = order.reduce((a, b) => Math.abs(detentPx(b) - h) < Math.abs(detentPx(a) - h) ? b : a);
    if (Math.abs(v) > 0.5) d = order[Math.max(0, Math.min(2, order.indexOf(SHEET.detent) + (v > 0 ? 1 : -1)))];
    setDetent(d);
  });
}
function placeRow(p, d, attrs = '') {
  const sub = [foodLabel(p) || p.type, whoLabel(p.by)].filter(Boolean).map(esc).join(' · ');
  const os = openBadge(p);
  const thumb = p.photos?.[0] ? `<img class="r-thumb" src="${photoUrl(p.photos[0], 'f120_120')}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'r-glyph',textContent:'${placeIcon(p)}'}))">`
    : `<span class="r-glyph">${placeIcon(p)}</span>`;
  return `<button class="ios-row ${state.status[p.key]?.done ? 'done' : ''}" data-open="${esc(p.key)}" ${attrs}>
    <span class="r-who" style="background:${whoColor(p.by)}"></span>${thumb}
    <span class="r-main"><span class="r-title">${esc(p.name)}</span><span class="r-sub">${os}${os && sub ? ' · ' : ''}${sub}</span></span>
    <span class="r-dist">${d != null ? fmtDist(d) : ''}</span></button>`;
}
function renderSheet() {
  const body = $('#msheet-body');
  if (!body || !map) return;
  if (SHEET.mode === 'place') { body.innerHTML = placeCard(findPlace(SHEET.key)); return; }
  if (SHEET.mode === 'store' || SHEET.mode === 'naver') return;
  if (searching()) { body.innerHTML = `<div data-sr>${searchResults()}</div>`; return; }
  const o = origin(), b = map.getBounds();
  const all = state.places.filter(passes);
  const inView = all.filter(p => b.contains([p.lat, p.lng])).map(p => ({ p, d: kmBetween(o, p) })).sort((x, y) => x.d - y.d);
  body.innerHTML = `
    <div class="sh-head"><div class="sh-title">${inView.length} places here</div>
      <div class="sh-sub">${all.length} match your filters · nearest to ${o.label} first</div></div>
    <div class="ios-group">${inView.slice(0, 60).map(x => placeRow(x.p, x.d)).join('') || '<div class="ios-empty">Move or zoom the map to see places.</div>'}</div>`;
}
function placeCard(p, modal = false) {
  if (!p) return '';
  const st = state.status[p.key] || {};
  const d = kmBetween(origin(), p);
  const rows = [
    ['Hours', `${openBadge(p) ? openBadge(p) + '<br>' : ''}${esc(p.hours || '—')}`], p.watch && ['Heads-up', `<span class="warn-t">⚠️ ${esc(p.watch)}</span>`],
    p.by && ['Added by', esc(whoLabel(p.by))], p.planned && ['Plan', esc(p.planned)],
    p.notes && ['Notes', esc(p.notes)], p.addr && ['Address', esc(p.addr)],
    p.match === '📱 Saving…' && ['Sync', 'Saved on this phone – reaches the sheet when you have signal'],
  ].filter(Boolean);
  const removable = p.raw?.startsWith('Added on phone');
  return `
    <div class="pc">
      <div class="pc-head">
        <div class="pc-titles"><div class="pc-title">${esc(p.name)}</div>
          <div class="pc-sub">${esc([p.kr, foodTags(p).map(f => `${f[1]} ${f[2]}`).join(', ') || p.type, fmtDist(d)].filter(Boolean).join(' · '))}</div></div>
        <button class="xbtn" data-close-card="${modal ? 'modal' : 'sheet'}" aria-label="Close">✕</button>
      </div>
      <div class="pc-actions">
        ${p.lat != null ? `<a class="ios-btn primary" href="${goUrl(p)}"><b>🧭 Directions</b><span>from here</span></a>` : ''}
        <a class="ios-btn" href="${infoUrl(p)}"><b>🗺️ Naver</b><span>place info</span></a>
        ${p.key !== '__hotel' ? `<button class="ios-btn ${st.done ? 'untick' : ''}" data-done="${esc(p.key)}"><b>${st.done ? '✕ Untick' : '☑️ Done'}</b><span>${st.done ? `done${st.by ? ' by ' + esc(st.by) : ''}` : 'tick off'}</span></button>` : ''}
      </div>
      ${ratingBlock(p)}
      ${p.photos?.length ? `<div class="pc-photos">${p.photos.map((u, i) => `<img src="${photoUrl(u, 'f300_300')}" data-photo="${esc(p.key)}" data-i="${i}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="this.remove()">`).join('')}</div>` : ''}
      <div class="ios-group">${rows.map(([k, v]) => `<div class="kv-row"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('')}</div>
      ${removable ? `<button class="ios-row danger" data-remove="${esc(p.key)}"><span class="r-main"><b>Remove from list</b></span></button>` : ''}
    </div>`;
}
let CARD_AT = 0;   // when a place card last opened; taps on Done right after are treated as accidental
function openOnMap(key) {
  const p = findPlace(key);
  if (!p) return;
  CARD_AT = Date.now();
  SHEET.mode = 'place'; SHEET.key = key;
  if (SHEET.detent === 'peek') setDetent('half');
  renderSheet(); renderMap();
  // Keep the pin visible above the sheet
  const pt = map.project([p.lat, p.lng]).add([0, sheetHeight() / 2 - 30]);
  map.panTo(map.unproject(pt), { animate: true });
}
function openStore(s) {
  SHEET.mode = 'store'; SHEET.key = null;
  const p = { name: s.n, kr: '', lat: s.lat, lng: s.lng, link: `https://map.naver.com/p/entry/place/${s.id}` };
  const v = BRANDS[s.b];
  $('#msheet-body').innerHTML = `<div class="pc">
    <div class="pc-head"><div class="pc-titles"><div class="pc-title"><span class="sq" style="background:${v.bg};color:${v.ink || '#fff'}">${v.code}</span> ${esc(s.n)}</div>
      <div class="pc-sub">${esc(v.label)} · ${fmtDist(kmBetween(origin(), p))}</div></div>
      <button class="xbtn" data-close-card="sheet" aria-label="Close">✕</button></div>
    <div class="pc-actions"><a class="ios-btn primary" href="${goUrl(p)}"><b>🧭 Directions</b><span>from here</span></a>
      <a class="ios-btn" href="${infoUrl(p)}"><b>🗺️ Naver</b><span>hours &amp; info</span></a></div></div>`;
  if (SHEET.detent === 'peek') setDetent('half');
}
function backToList() { SHEET.mode = 'list'; SHEET.key = null; if (tempMarker) { tempMarker.remove(); tempMarker = null; } renderMap(); }

// ---------- modal sheet (filters, and place details from Nearby) ----------
function openModal(html) {
  $('#fsheet-body').innerHTML = html;
  $('#fsheet').hidden = false;
  requestAnimationFrame(() => $('#fsheet').classList.add('open'));
}
function closeModal() {
  $('#fsheet').classList.remove('open');
  setTimeout(() => { $('#fsheet').hidden = true; }, 220);
}
let FSHEET = null;
function renderFilterSheet() {
  const k = FSHEET;
  const check = on => `<span class="tick">${on ? '✓' : ''}</span>`;
  let title, rows, count;
  if (k === 'type') {
    title = 'Type';
    const n = t => state.places.filter(p => p.lat != null && placeTypes(p).includes(t)).length;
    rows = [...TYPES.map(([t, i, label]) => [t, i, label]), ['other', '📍', 'Other / not sure']].map(([t, i, label]) => `<button class="ios-row opt" data-fopt="${t}"><span class="r-glyph sm">${i}</span><span class="r-main"><span class="r-title">${label}</span></span><span class="r-dist">${n(t)}</span>${check(state.types.includes(t))}</button>`).join('');
  } else if (k === 'area') {
    title = 'Area';
    const n = a => state.places.filter(p => p.lat != null && p.area === a && (!state.mapWhos.length || state.mapWhos.includes(p.by))).length;
    rows = mapAreas().map(a => `<button class="ios-row opt" data-fopt="${esc(a)}"><span class="r-main"><span class="r-title">${esc(areaLabel(a))}</span></span><span class="r-dist">${n(a)}</span>${check(state.mapAreas.includes(a))}</button>`).join('');
  } else if (k === 'who') {
    title = 'Added by';
    const n = w => state.places.filter(p => p.lat != null && p.by === w && (!state.mapAreas.length || state.mapAreas.includes(p.area))).length;
    rows = whoList().map(w => `<button class="ios-row opt" data-fopt="${esc(w)}"><span class="r-who big" style="background:${whoColor(w)}">${w === 'AI' ? '✨' : esc(w[0])}</span><span class="r-main"><span class="r-title">${esc(whoLabel(w))}</span></span><span class="r-dist">${n(w)}</span>${check(state.mapWhos.includes(w))}</button>`).join('');
  } else {
    title = 'Stores';
    rows = `<button class="ios-row opt" data-fopt="__toggle"><span class="r-main"><span class="r-title">Show stores on the map</span><span class="r-sub">Zoom in to see them</span></span><span class="switch ${state.showStores ? 'on' : ''}"></span></button>`
      + Object.entries(BRANDS).map(([b, v]) => `<button class="ios-row opt ${state.showStores ? '' : 'off'}" data-fopt="${b}"><span class="sq" style="background:${v.bg};color:${v.ink || '#fff'}">${v.code}</span><span class="r-main"><span class="r-title">${v.label}</span></span>${check(state.storeBrands.includes(b))}</button>`).join('');
  }
  count = state.places.filter(passes).length;
  openModal(`
    <div class="sh-grab"></div>
    <div class="nav-bar"><button class="nav-btn" data-fclear>Clear</button><div class="nav-title">${title}</div><button class="nav-btn bold" data-fdone>Done</button></div>
    <div class="sh-scroll"><div class="ios-group">${rows}</div>
    ${k === 'type' ? '<p class="ios-foot">Sorted from each place\'s Naver category. Nothing ticked = show all.</p>' : k !== 'stores' ? '<p class="ios-foot">Tick as many as you like. Nothing ticked = show all.</p>' : '<p class="ios-foot">Stores are pre-loaded around every area on your list.</p>'}</div>
    <div class="sh-foot"><button class="ios-cta" data-fdone>Show ${count} places</button></div>`);
}
function filterOption(v) {
  if (FSHEET === 'type') { state.types = toggleIn(state.types, v); store.set('types', state.types); }
  else if (FSHEET === 'area') { state.mapAreas = toggleIn(state.mapAreas, v); store.set('mapAreas', state.mapAreas); }
  else if (FSHEET === 'who') { state.mapWhos = toggleIn(state.mapWhos, v); store.set('mapWhos', state.mapWhos); }
  else if (v === '__toggle') { state.showStores = !state.showStores; store.set('showStores', state.showStores); }
  else { state.storeBrands = toggleIn(state.storeBrands, v); state.showStores = true; store.set('storeBrands', state.storeBrands); store.set('showStores', true); }
  renderFilterSheet();
}
function clearFilter() {
  if (FSHEET === 'type') state.types = [];
  else if (FSHEET === 'area') state.mapAreas = [];
  else if (FSHEET === 'who') state.mapWhos = [];
  else { state.storeBrands = []; state.showStores = false; }
  store.set('mapAreas', state.mapAreas); store.set('mapWhos', state.mapWhos); store.set('storeBrands', state.storeBrands); store.set('showStores', state.showStores); store.set('types', state.types);
  renderFilterSheet();
}
function finishFilter() {
  const wasStores = FSHEET === 'stores';
  FSHEET = null; closeModal();
  SHEET.mode = 'list'; SHEET.key = null;
  if (wasStores && state.showStores && map && map.getZoom() < 14) map.setView(state.pos && kmBetween(state.pos, HOTEL_POS) < 60 ? [state.pos.lat, state.pos.lng] : map.getCenter(), 15);
  renderMap();
}

// Live blue dot: watches GPS while the app is open on the Map; ◎ re-centres on you.
let watchId = null, meCircle, followMe = false;
function drawMe() {
  if (!map || !window.L || !state.pos) return;
  const ll = [state.pos.lat, state.pos.lng];
  if (meMarker) { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(state.acc || 0); return; }
  meCircle = L.circle(ll, { radius: state.acc || 0, color: '#2383E2', weight: 1, fillColor: '#2383E2', fillOpacity: .1, interactive: false }).addTo(map);
  meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-pin"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), zIndexOffset: 1000, interactive: false }).addTo(map);
}
function watchMe() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(pos => {
    const first = !state.pos;
    state.pos = { lat: pos.coords.latitude, lng: pos.coords.longitude }; state.acc = pos.coords.accuracy;
    store.set('locOK', true);
    drawMe();
    // Jump to you on the first fix only if you're actually in Seoul (not while planning from home)
    if (map && state.view === 'map' && (followMe || (first && kmBetween(state.pos, HOTEL_POS) < 60))) {
      map.setView([state.pos.lat, state.pos.lng], Math.max(map.getZoom(), 15)); followMe = false;
    }
  }, err => {
    watchId = null;
    if (followMe || err.code === 1) toast('Allow location for Safari in Settings › Privacy › Location Services');
    followMe = false;
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 });
}
function stopWatch() { if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null; }
function locate() {
  if (!navigator.geolocation) return toast('Location not available');
  if (state.view === 'map' && state.pos && map) map.setView([state.pos.lat, state.pos.lng], Math.max(map.getZoom(), 15));
  else followMe = true;
  if (state.view === 'nearby') {
    navigator.geolocation.getCurrentPosition(pos => {
      state.pos = { lat: pos.coords.latitude, lng: pos.coords.longitude }; state.acc = pos.coords.accuracy;
      store.set('locOK', true); render();
    }, () => toast('Allow location for Safari in Settings › Privacy › Location Services'), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    return;
  }
  stopWatch(); watchMe();
}


// ---------- search (Map + Nearby) and adding places on the go ----------
// Typing filters your own places instantly. "Search Naver" expects a small server at api/naver, which the demo leaves out.
const SEARCH = { q: '', nv: null };            // nv: { q, loading, results, error }
const fold = t => String(t || '').toLowerCase().replace(/\s+/g, '');
function matches(p, q) {
  const hay = fold([p.name, p.kr, p.type, p.area, p.notes, whoLabel(p.by), p.addr, ...foodTags(p).map(f => f[2] + ' ' + f[4])].join(' '));
  return q.trim().split(/\s+/).every(w => hay.includes(fold(w)));
}
const searching = () => SEARCH.q.trim().length > 0;
function localHits() {
  const o = origin();
  return state.places.filter(p => p.lat != null && matches(p, SEARCH.q)).map(p => ({ p, d: kmBetween(o, p) })).sort((a, b) => a.d - b.d);
}
const listedIds = () => new Set(state.places.map(placeId).filter(Boolean));
function naverRow(r, i) {
  const mine = state.places.find(p => placeId(p) === r.id);
  const d = kmBetween(origin(), r);
  return `<button class="ios-row" ${mine ? `data-open="${esc(mine.key)}"` : `data-nres="${i}"`}>
    <span class="r-glyph">${mine ? '✅' : placeIcon({ type: r.type, name: r.name, notes: '' })}</span>
    <span class="r-main"><span class="r-title">${esc(r.name)}</span><span class="r-sub">${esc(mine ? 'Already on your list' : [r.type, r.addr].filter(Boolean).join(' · '))}</span></span>
    <span class="r-dist">${fmtDist(d)}</span></button>`;
}
function searchResults() {
  const q = SEARCH.q.trim(), hits = localHits(), nv = SEARCH.nv && SEARCH.nv.q === q ? SEARCH.nv : null;
  const isLink = /https?:\/\//.test(q);
  const where = state.view === 'map' ? 'at the map centre' : 'where you are now';
  let naver;
  if (!nv) naver = `<button class="ios-row" data-nsearch><span class="r-glyph">🔎</span><span class="r-main"><span class="r-title">${isLink ? 'Look up this Naver link' : `Search Naver for “${esc(q)}”`}</span><span class="r-sub">Find any place in Korea and add it</span></span></button>`;
  else if (nv.loading) naver = `<div class="ios-empty">Searching Naver…</div>`;
  else if (nv.error) naver = `<div class="ios-empty">${esc(nv.error)}</div><button class="ios-row" data-nsearch><span class="r-glyph">↻</span><span class="r-main"><span class="r-title">Try again</span></span></button>`;
  else naver = nv.results.map(naverRow).join('') || `<div class="ios-empty">Naver found nothing for “${esc(q)}”. Try the Korean name.</div>`;
  return `
    ${isLink ? '' : `<div class="sr-h">On your list · ${hits.length}</div>
    <div class="ios-group">${hits.slice(0, 40).map(x => placeRow(x.p, x.d)).join('') || '<div class="ios-empty">None of your places match.</div>'}</div>`}
    <div class="sr-h">Naver</div>
    <div class="ios-group">${naver}</div>
    <div class="ios-group"><button class="ios-row" data-pinadd><span class="r-glyph">📍</span><span class="r-main"><span class="r-title">Add “${esc(isLink ? 'new place' : q)}” as a pin</span><span class="r-sub">Pinned ${where} – for spots Naver can't find</span></span></button></div>`;
}
function redrawSearch() {
  const box = document.querySelector('[data-sr]');
  if (box) box.innerHTML = searchResults();
  if (state.view === 'map' && map) { drawPins(); }
}
async function naverSearch() {
  const q = SEARCH.q.trim();
  if (!q) return;
  SEARCH.nv = { q, loading: true, results: [] }; redrawSearch();
  const o = origin();
  try {
    const r = await fetchJSON(`api/naver?q=${enc(q)}&lat=${o.lat}&lng=${o.lng}`, {}, 15000);
    if (!r.results) throw new Error();
    SEARCH.nv = { q, results: r.results };
    // A pasted link opens straight away
    if (/https?:\/\//.test(q) && r.results.length === 1) { redrawSearch(); return openNaver(0); }
  } catch {
    SEARCH.nv = { q, error: navigator.onLine ? "Naver search isn't part of this demo. Add it as a pin instead." : "You're offline. Add it as a pin and it'll sync later." };
  }
  redrawSearch();
}
function setQuery(q) { SEARCH.q = q; if (!q.trim()) SEARCH.nv = null; }
function clearSearch() {
  setQuery('');
  for (const id of ['q-map', 'q-near']) { const el = document.getElementById(id); if (el) { el.value = ''; el.blur(); } }
  $('#q-cancel').hidden = true;
  if (tempMarker) { tempMarker.remove(); tempMarker = null; }
  if (state.view === 'map') { SHEET.mode = 'list'; SHEET.key = null; setDetent('half'); renderMap(); } else render();
}

// A Naver result that isn't on the list yet: preview card with Directions / Naver / Add
let tempMarker = null, NV_PICK = null;
function naverCard(r, modal) {
  const p = { lat: r.lat, lng: r.lng, name: r.name, kr: r.name, link: `https://map.naver.com/p/entry/place/${r.id}` };
  return `<div class="pc">
    <div class="pc-head"><div class="pc-titles"><div class="pc-title">${esc(r.name)}</div>
      <div class="pc-sub">${esc([r.type, fmtDist(kmBetween(origin(), r))].filter(Boolean).join(' · '))}</div></div>
      <button class="xbtn" data-close-card="${modal ? 'modal' : 'sheet'}" aria-label="Close">✕</button></div>
    <div class="pc-actions">
      <a class="ios-btn" href="${goUrl(p)}"><b>🧭 Directions</b><span>from here</span></a>
      <a class="ios-btn" href="${infoUrl(p)}"><b>🗺️ Naver</b><span>place info</span></a>
      <button class="ios-btn primary" data-addform><b>＋ Add</b><span>to our list</span></button>
    </div>
    <div class="ios-group">${r.addr ? `<div class="kv-row"><div class="k">Address</div><div class="v">${esc(r.addr)}</div></div>` : ''}
      <div class="kv-row"><div class="k">Not on your list yet</div><div class="v">Add it to see it on the map, in Nearby and on both phones.</div></div></div></div>`;
}
function openNaver(i) {
  const r = SEARCH.nv?.results?.[i];
  if (!r) return;
  NV_PICK = { name: r.name, kr: r.name, type: r.type, id: r.id, addr: r.addr, lat: r.lat, lng: r.lng };
  if (state.view === 'map' && map) {
    SHEET.mode = 'naver'; SHEET.key = null;
    if (tempMarker) tempMarker.remove();
    tempMarker = L.marker([r.lat, r.lng], { icon: L.divIcon({ className: '', html: '<div class="pin temp">＋</div>', iconSize: [28, 28], iconAnchor: [14, 14] }), zIndexOffset: 900 }).addTo(map);
    $('#msheet-body').innerHTML = naverCard(r, false);
    setDetent('half', false);
    const z = Math.max(map.getZoom(), 15), pt = map.project([r.lat, r.lng], z).add([0, detentPx('half') / 2 - 30]);
    map.setView(map.unproject(pt, z), z);
  } else {
    openModal(`<div class="sh-grab"></div><div class="sh-scroll">${naverCard(r, true)}</div>`);
  }
}

// Add form: whose pick, a note, optionally a day of the itinerary
function addForm(pick) {
  NV_PICK = pick;
  const by = store.get('addBy', 'Alex');
  const days = state.days.map(d => `<option value="D${d.n} ${esc(d.date)}">D${d.n} · ${esc(d.date)}</option>`).join('');
  openModal(`<div class="sh-grab"></div>
    <div class="nav-bar"><button class="nav-btn" data-addcancel>Cancel</button><div class="nav-title">Add to list</div><button class="nav-btn bold" data-addsave>Add</button></div>
    <div class="sh-scroll"><form id="add-form" class="ios-form">
      <div class="ios-group">
        <label class="f-row"><span>Name</span><input id="af-name" value="${esc(pick.name)}" autocomplete="off" required></label>
        <label class="f-row"><span>Note</span><input id="af-note" placeholder="Optional – why we want to go" autocomplete="off"></label>
        <label class="f-row"><span>Day</span><select id="af-day"><option value="">Not planned</option>${days}</select></label>
      </div>
      <div class="sr-h">Whose pick</div>
      <div class="ios-seg" id="af-by">${[['Alex', "Alex's pick"], ['Sam', "Sam's pick"]].map(([v, t]) => `<button type="button" data-afby="${v}" class="${by === v ? 'on' : ''}">${t}</button>`).join('')}</div>
      <p class="ios-foot">${pick.id ? `From Naver · ${esc(pick.addr || '')}` : `Your own pin at ${pick.lat.toFixed(5)}, ${pick.lng.toFixed(5)} – Directions will take you there.`}</p>
    </form></div>
    <div class="sh-foot"><button class="ios-cta" data-addsave>Add to list</button></div>`);
}
function nearestArea(pt) {
  let best = null;
  for (const p of state.places) {
    if (p.lat == null || ['Many branches', 'To confirm', 'Day trip', 'Further out (in Seoul area)'].includes(p.area) || p.raw.startsWith('Added on phone')) continue;
    const d = kmBetween(pt, p); if (!best || d < best.d) best = { d, area: p.area };
  }
  return best && best.d <= 1.2 ? best.area : 'Further out (in Seoul area)';
}
async function saveAdd() {
  const pick = NV_PICK; if (!pick) return;
  const name = $('#af-name').value.trim(); if (!name) return toast('Give it a name');
  const by = $('#af-by .on')?.dataset.afby || 'Alex'; store.set('addBy', by);
  const note = $('#af-note').value.trim(), planned = $('#af-day').value;
  closeModal();
  let d = {};
  if (pick.id) { toast('Adding…'); try { d = await fetchJSON(`api/naver?id=${pick.id}`, {}, 12000); if (d.error) d = {}; } catch { d = {}; } }
  const lat = d.lat || pick.lat, lng = d.lng || pick.lng, area = nearestArea({ lat, lng });
  const place = { name, kr: d.name || pick.kr || '', type: d.type || pick.type || '', link: pick.id ? `https://map.naver.com/p/entry/place/${pick.id}` : '',
    addr: d.addr || pick.addr || '', lat, lng, hours: d.hours || '', watch: d.watch || '', notes: note, by, planned, area,
    photos: d.photos || [], fromHotel: `${kmBetween(HOTEL_POS, { lat, lng }).toFixed(1)} km` };
  const row = { Area: area, Place: name, 'Naver name (KR)': place.kr, Type: place.type, 'Naver link': place.link, 'Address (KR)': place.addr,
    Match: '📱 Saving…', Notes: note, 'Raw row': 'Added on phone', Lat: lat, Lng: lng, 'Hours (Naver)': place.hours, 'Watch out': place.watch,
    'Planned day': planned, 'Added by': by, Photos: place.photos.join(' ') };
  const key = `${name}|${area}`;
  const pending = store.get('pendingPlaces', []).filter(x => x.key !== key); pending.push({ key, place, row }); store.set('pendingPlaces', pending);
  state.places.push(placeFromRow(row));
  if (tempMarker) { tempMarker.remove(); tempMarker = null; }
  setQuery(''); for (const id of ['q-map', 'q-near']) { const el = document.getElementById(id); if (el) el.value = ''; }
  $('#q-cancel').hidden = true;
  if (state.view === 'map') { SHEET.mode = 'place'; SHEET.key = key; renderMap(); openOnMap(key); } else render();
  toast(`Added ${name}${planned ? ` to ${planned.split(' ')[0]}` : ''}`);
  flushPlaces();
}
async function flushPlaces() {
  const pending = store.get('pendingPlaces', []);
  if (!CONFIG.api || !pending.length) return;
  for (const x of pending) {
    try {
      const r = await fetchJSON(CONFIG.api, { method: 'POST', body: JSON.stringify({ t: CONFIG.token, op: 'addPlace', place: x.place }) }, 20000);
      if (!r.ok) continue;
      store.set('pendingPlaces', store.get('pendingPlaces', []).filter(y => y.key !== x.key));
      const cached = store.get('data', null); if (cached) { cached.places = r.places; store.set('data', cached); }
      setPlaces(r.places);
    } catch { return; }
  }
  if (state.view === 'map') renderMap(); else render();
}
// Only places added from a phone can be removed from a phone; everything else lives in the sheet
let removeArmed = null;
async function removePlace(key) {
  if (removeArmed !== key) { removeArmed = key; const b = document.querySelector(`[data-remove="${CSS.escape(key)}"] b`); if (b) b.textContent = 'Tap again to remove'; return; }
  removeArmed = null;
  const pending = store.get('pendingPlaces', []);
  if (pending.some(x => x.key === key)) store.set('pendingPlaces', pending.filter(x => x.key !== key));
  else {
    try {
      const r = await fetchJSON(CONFIG.api, { method: 'POST', body: JSON.stringify({ t: CONFIG.token, op: 'removePlace', key }) }, 20000);
      if (!r.ok) throw new Error();
      const cached = store.get('data', null); if (cached) { cached.places = r.places; store.set('data', cached); }
    } catch { return toast('Needs a connection to remove'); }
  }
  state.places = state.places.filter(p => p.key !== key);
  MODAL_KEY = null; closeModal();
  if (state.view === 'map') backToList(); else render();
  toast('Removed');
}
// "＋" on the map: pin a spot that isn't on Naver (map centre or where you are)
function pinChooser() {
  openModal(`<div class="sh-grab"></div><div class="nav-bar"><span></span><div class="nav-title">Add a place</div><button class="nav-btn bold" data-addcancel>Close</button></div>
    <div class="sh-scroll"><div class="ios-group">
      <button class="ios-row" data-pinfocus><span class="r-glyph">🔎</span><span class="r-main"><span class="r-title">Search Naver</span><span class="r-sub">Type a name, or paste a Naver share link</span></span></button>
      <button class="ios-row" data-pinat="centre"><span class="r-glyph">✛</span><span class="r-main"><span class="r-title">Pin the centre of the map</span><span class="r-sub">Move the map so the spot is in the middle first</span></span></button>
      <button class="ios-row" data-pinat="me"><span class="r-glyph">📍</span><span class="r-main"><span class="r-title">Pin where I am now</span><span class="r-sub">Uses your phone's location</span></span></button>
    </div></div>`);
}
function pinAt(where, name = '') {
  if (where === 'me') {
    if (state.pos) return addForm({ name, lat: state.pos.lat, lng: state.pos.lng });
    if (!navigator.geolocation) return toast('Location not available');
    navigator.geolocation.getCurrentPosition(pos => addForm({ name, lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => toast('Allow location for Safari in Settings › Privacy › Location Services'), { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
    return;
  }
  const c = map ? map.getCenter() : HOTEL_POS;
  addForm({ name, lat: c.lat, lng: c.lng });
}

// ---------- shell ----------
const PAGES = { today: ['🗓️', 'Plan'], map: ['🗺️', 'Map'], nearby: ['📍', 'Nearby'], lists: ['☑️', 'Lists'], trip: ['ℹ️', 'Info'] };
function syncLabel() {
  if (state.source === 'live') return `Live from the sheet · ${new Date(state.at).toLocaleString()}`;
  if (state.source === 'saved') return `Saved copy${state.at ? ' · ' + new Date(state.at).toLocaleString() : ''}`;
  return CONFIG.api ? 'Built-in copy (not synced yet)' : 'Demo data, changes stay on this device';
}
function render() {
  const isMap = state.view === 'map';
  $('#map-wrap').hidden = !isMap; $('#main').hidden = isMap;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
  const [icon, title] = PAGES[state.view];
  $('#title').textContent = title; $('#crumb').textContent = title; $('#page-icon').textContent = icon;
  document.body.classList.toggle('is-map', isMap);
  document.body.classList.toggle('ios-page', state.view === 'nearby');
  $('#sync').innerHTML = state.source === 'live' ? '<span class="dotlive"></span>Live'
    : state.source === 'saved' ? 'Saved copy' : CONFIG.api ? '<span class="thinking"><i></i><i></i><i></i></span>Syncing' : 'Demo data';
  if (isMap) return renderMap();
  stopWatch();
  // Nearby uses your location automatically once you've allowed it on this phone
  if (state.view === 'nearby' && !state.pos && store.get('locOK', false) && !render.asked) { render.asked = true; locate(); }
  // Don't redraw the Lists tab under someone's thumb while they're typing a new item
  if (state.view === 'lists' && document.activeElement?.id === 'new-item' && $('#new-item').value) return;
  if (state.view === 'nearby' && document.activeElement?.id === 'q-near') return;
  if (state.view === 'trip' && document.activeElement?.closest?.('.fx')) return;
  if (document.activeElement?.dataset?.rnote != null) return;
  $('#main').innerHTML = state.view === 'today' ? viewToday() : state.view === 'nearby' ? viewNearby() : state.view === 'lists' ? viewLists() : viewTrip();
  // Keep the selected view tab (e.g. today's day, or Optional at the end) visible in its scroll row
  const on = document.querySelector('.vtabs .vtab.on'); if (on) on.parentNode.scrollLeft = on.offsetLeft - 16;
}

let MODAL_KEY = null;
document.addEventListener('click', async e => {
  if (e.target.closest('#lightbox')) { $('#lightbox').hidden = true; return; }
  if (e.target.closest('[data-dlgclose]')) { e.target.closest('dialog').close('cancel'); return; }
  if (e.target.tagName === 'DIALOG') {   // tap on the dimmed area around the box
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close('cancel');
    return;
  }
  if (e.target.id === 'fsheet') { FSHEET = null; MODAL_KEY = null; if (state.view === 'map') renderMap(); return closeModal(); }
  const le = e.target.closest('[data-ledit]');
  if (le) return editItem(le.dataset.ledit);
  const ph = e.target.closest('img[data-photo]');
  if (ph) return openPhoto(ph.dataset.photo, +ph.dataset.i);
  const t = e.target.closest('button, a');
  if (!t) return;
  if (t.dataset.view) { state.view = t.dataset.view; store.set('view', state.view); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.day != null) {
    state.day = t.dataset.day === 'opt' ? 'opt' : +t.dataset.day; render();
    return;
  }
  if (t.dataset.fsheet) { FSHEET = t.dataset.fsheet; renderFilterSheet(); return; }
  if (t.dataset.rate) { await rate(t.dataset.rkey, { rating: state.status[t.dataset.rkey]?.rating === t.dataset.rate ? '' : t.dataset.rate }); if (MODAL_KEY) $('#fsheet-body .sh-scroll').innerHTML = placeCard(findPlace(MODAL_KEY), true); return; }
  if (t.dataset.spendnew != null) return spendForm(null);
  if (t.dataset.scan != null) { const tip = $('#scan-tip'); tip.hidden = !tip.hidden; $('#sf-scan').value = ''; return; }
  if (t.dataset.pastetotal != null) {
    try { $('#sf-scan').value = await navigator.clipboard.readText(); applyScan(); if (!$('#scan-tip').hidden) toast('No amount found in what you copied'); }
    catch { toast('Paste was blocked – press and hold the ₩ box and choose Paste instead'); }
    return;
  }
  if (t.dataset.spend) return spendForm(t.dataset.spend);
  if (t.dataset.spendsave != null) return submitSpend(false);
  if (t.dataset.spenddel != null) return submitSpend(true);
  if (t.dataset.scat) { document.querySelectorAll('[data-scat]').forEach(b => b.classList.toggle('on', b === t)); return; }
  if (t.dataset.spayer) { document.querySelectorAll('[data-spayer]').forEach(b => b.classList.toggle('on', b === t)); return; }
  if (t.dataset.phrase) return showPhrase(t.dataset.phrase);
  if (t.dataset.say) return say(t.dataset.say);
  if (t.dataset.phraseclose != null) { $('#phrase').hidden = true; if ('speechSynthesis' in window) speechSynthesis.cancel(); return; }
  if (t.dataset.opennow != null) { state.openNow = !state.openNow; store.set('openNow', state.openNow); if (state.view === 'map') { SHEET.mode = 'list'; SHEET.key = null; renderMap(); } else render(); return; }
  if (t.dataset.tchip) { state.types = toggleIn(state.types, t.dataset.tchip); store.set('types', state.types); render(); return; }
  if (t.dataset.nsearch != null) return naverSearch();
  if (t.dataset.nres != null) return openNaver(+t.dataset.nres);
  if (t.dataset.addform != null) return addForm(NV_PICK);
  if (t.dataset.addsave != null) return saveAdd();
  if (t.dataset.addcancel != null) return closeModal();
  if (t.dataset.afby) { document.querySelectorAll('#af-by button').forEach(b => b.classList.toggle('on', b === t)); return; }
  if (t.dataset.pinadd != null) return pinAt(state.view === 'map' ? 'centre' : 'me', /https?:/.test(SEARCH.q) ? '' : SEARCH.q.trim());
  if (t.dataset.pinat) { closeModal(); return setTimeout(() => pinAt(t.dataset.pinat), 250); }
  if (t.dataset.pinfocus != null) { closeModal(); setDetent('full'); return $('#q-map').focus(); }
  if (t.dataset.remove) return removePlace(t.dataset.remove);
  if (t.id === 'q-cancel') return clearSearch();
  if (t.id === 'add-pin') return pinChooser();
  if (t.dataset.fopt != null) return filterOption(t.dataset.fopt);
  if (t.dataset.fclear != null) return clearFilter();
  if (t.dataset.fdone != null) return finishFilter();
  if (t.dataset.open) {
    if (state.view === 'map') return openOnMap(t.dataset.open);
    MODAL_KEY = t.dataset.open; CARD_AT = Date.now(); return openModal(`<div class="sh-grab"></div><div class="sh-scroll">${placeCard(findPlace(t.dataset.open), true)}</div>`);
  }
  if (t.dataset.closeCard === 'modal') { MODAL_KEY = null; return closeModal(); }
  if (t.dataset.closeCard === 'sheet') return backToList();
  if (t.dataset.listtab) { state.listTab = t.dataset.listtab; store.set('listTab', state.listTab); render(); return; }
  if (t.dataset.litem) { const x = state.lists.find(i => i.id === t.dataset.litem); if (x) saveItem({ ...x, done: !x.done }); return; }
  if (t.dataset.done) {
    if (Date.now() - CARD_AT < 700 && t.closest('.pc')) return;
    const key = t.dataset.done, redraw = () => { if (MODAL_KEY) $('#fsheet-body .sh-scroll').innerHTML = placeCard(findPlace(MODAL_KEY), true); };
    if (!await toggleDone(key)) return;   // name box closed with ✕: nothing ticked, nothing to undo
    redraw();
    const now = state.status[key]?.done, p = findPlace(key);
    toast(`${now ? '✅ Done' : 'Unticked'}: ${p?.name || ''}`, now ? '✕ Undo' : 'Undo', async () => { await toggleDone(key); redraw(); });
    return;
  }
  if (t.dataset.filter) { state.nearbyFilter = t.dataset.filter; render(); return; }
  if (t.id === 'use-loc' || t.id === 'locate') return locate();
  if (t.id === 'refresh') return load(true);
  if (t.id === 'set-who') { await askWho(); render(); return; }
  if (t.id === 'copy-addr') {
    try { await navigator.clipboard.writeText(`${state.hotel.kr} ${state.hotel.addr}`); toast('Address copied'); }
    catch { toast('Copy failed – long-press the address instead'); }
  }
});
// Search boxes: results update as you type; Search on the keyboard also asks Naver when none of ours match
document.addEventListener('input', e => {
  if (e.target.id !== 'q-map' && e.target.id !== 'q-near') return;
  setQuery(e.target.value);
  $('#q-cancel').hidden = !SEARCH.q;
  if (e.target.id === 'q-near') {
    if (!searching()) return render();
    if (!document.querySelector('[data-sr]')) { const v = e.target.value; $('#main').innerHTML = viewNearby(); const el = $('#q-near'); el.focus(); el.setSelectionRange(v.length, v.length); return; }
    return redrawSearch();
  }
  if (SHEET.mode !== 'list') { SHEET.mode = 'list'; SHEET.key = null; if (tempMarker) { tempMarker.remove(); tempMarker = null; } }
  renderSheet(); drawPins();
});
document.addEventListener('change', e => {
  if (e.target.dataset?.rnote != null) rate(e.target.dataset.rnote, { note: e.target.value.trim() });
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset?.rnote != null) e.target.blur(); });
// Scan box: iOS shows a live preview while the camera is up, so wait until the text settles (or the box is left)
function applyScan() {
  const box = $('#sf-scan'); if (!box) return;
  const nums = (box.value.match(/\d{1,3}(?:,\d{3})+|\d+/g) || []).map(v => +v.replace(/,/g, '')).filter(n => n >= 100);
  if (!nums.length) return;
  const n = Math.max(...nums);
  $('#sf-krw').value = n.toLocaleString('en-US'); $('#sf-sgd').textContent = sgd(n);
  toast(nums.length > 1 ? `Scanned ${nums.length} numbers – kept ${fmtKRW(n)}. Check it's the total.` : `Scanned ${fmtKRW(n)}`);
  box.value = ''; $('#scan-tip').hidden = true; box.blur();
}
let scanTimer;
document.addEventListener('input', e => { if (e.target.id === 'sf-scan') { clearTimeout(scanTimer); scanTimer = setTimeout(applyScan, 1500); } });
document.addEventListener('change', e => { if (e.target.id === 'sf-scan') { clearTimeout(scanTimer); applyScan(); } });
document.addEventListener('input', e => {
  if (e.target.id !== 'sf-krw') return;
  const nums = (e.target.value.match(/\d{1,3}(?:,\d{3})+|\d+/g) || []).map(v => +v.replace(/,/g, ''));
  const n = nums.length > 1 ? Math.max(...nums) : nums[0] || 0;
  if (nums.length > 1) toast(`Scanned ${nums.length} numbers – kept ${fmtKRW(n)}. Check it's the total.`);
  e.target.value = n ? n.toLocaleString('en-US') : '';
  $('#sf-sgd').textContent = n ? sgd(n) : '';
});
// Money converter: typing in one box fills the other
document.addEventListener('input', e => {
  if (e.target.id !== 'fx-krw' && e.target.id !== 'fx-sgd' || !state.fx) return;
  const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
  const other = $(e.target.id === 'fx-krw' ? '#fx-sgd' : '#fx-krw');
  if (isNaN(v)) { other.value = ''; return; }
  other.value = e.target.id === 'fx-krw' ? (v / state.fx.krw).toFixed(2) : Math.round(v * state.fx.krw).toLocaleString('en-US');
});
document.addEventListener('focusin', e => { if (e.target.id === 'q-map' && SHEET.detent !== 'full') setDetent('full'); });
document.addEventListener('submit', e => {
  if (e.target.matches('[data-sform]')) {
    e.preventDefault();
    const hits = localHits();
    document.activeElement?.blur();
    if (!hits.length || /https?:\/\//.test(SEARCH.q)) return naverSearch();
    if (state.view === 'map' && map) {
      setDetent('half');
      const pts = hits.map(x => [x.p.lat, x.p.lng]);
      if (pts.length > 1) map.fitBounds(pts, { paddingTopLeft: [30, 70], paddingBottomRight: [30, detentPx('half') + 20], maxZoom: 16 });
      else map.setView(pts[0], 16);
    }
    return;
  }
  if (e.target.id === 'add-form') { e.preventDefault(); return saveAdd(); }
  if (e.target.id === 'spend-form') { e.preventDefault(); return submitSpend(false); }
  if (e.target.id !== 'add-item') return;
  e.preventDefault();
  const text = $('#new-item').value.trim();
  if (!text) return;
  $('#new-item').value = '';
  saveItem({ id: 'u' + Date.now().toString(36), list: state.listTab, text, note: '', done: false });
  const input = $('#new-item'); if (input) input.focus();
});
window.addEventListener('online', () => { flushPending(); flushLists(); flushPlaces(); flushSpend(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(true).catch(() => {}); });

state.day = seoulToday() || 1;
state.view = new URLSearchParams(location.search).get('view') || store.get('view', 'today');
state.mapAreas = store.get('mapAreas', []); state.mapWhos = store.get('mapWhos', []);
state.openNow = store.get('openNow', false); state.types = store.get('types', []);
state.showStores = store.get('showStores', false); state.storeBrands = store.get('storeBrands', []); state.listTab = store.get('listTab', 'todo');
load().catch(() => toast('Could not load the plan')).then(loadPhotos);
loadWeather(); loadRate();
// Open/closed labels move with the clock: refresh the visible list once a minute (never under someone typing)
setInterval(() => {
  if (document.visibilityState !== 'visible' || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (state.view === 'nearby' && !$('#fsheet').classList.contains('open')) render();
  else if (state.view === 'map' && SHEET.mode === 'list' && !searching()) { if (state.openNow) drawPins(); renderSheet(); }
}, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
