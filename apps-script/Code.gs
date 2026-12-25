// Optional backend: reads and writes one Google Sheet by ID. Deploy as a web app that runs as you.
// GET  ?t=TOKEN            -> { places, itinerary, status, lists, spend, at }
// POST {t, key, done, note, by, rating} -> saves one tick (+ rating/note) to the `_status` tab, returns fresh status
// POST {t, op:'spend', item:{id, date, what, krw, paidBy, cat, by, deleted}} -> upserts one row in `Spend`, returns fresh spend
// POST {t, op:'list', item:{id, list, text, note, done, deleted, by}} -> upserts one row in `Lists`, returns fresh lists
// POST {t, op:'addPlace', place:{...}}  -> appends one row to `Places` (skips a Naver id already there), returns fresh places
// POST {t, op:'removePlace', key}       -> deletes a row the phone added (Raw row "Added on phone"), returns fresh places

const SHEET_ID = 'YOUR_SHEET_ID';
const TOKEN = 'CHANGE_ME';   // use a long random value; the same one goes in web/app.js
const STATUS_TAB = '_status';
const STATUS_HEADERS = ['key', 'done', 'note', 'by', 'updated', 'rating'];
const LISTS_TAB = 'Lists';
const LIST_HEADERS = ['id', 'list', 'text', 'note', 'done', 'by', 'updated', 'deleted'];
const SPEND_TAB = 'Spend';
const SPEND_HEADERS = ['id', 'date', 'what', 'krw', 'paidBy', 'cat', 'by', 'updated', 'deleted'];

function doGet(e) {
  if ((e.parameter.t || '') !== TOKEN) return json_({ error: 'forbidden' });
  const ss = SpreadsheetApp.openById(SHEET_ID);
  return json_({
    places: table_(ss.getSheetByName('Places')),
    itinerary: ss.getSheetByName('Itinerary').getDataRange().getDisplayValues(),
    status: status_(ss),
    lists: lists_(ss),
    spend: spend_(ss),
    at: new Date().toISOString(),
  });
}

function doPost(e) {
  const body = JSON.parse(e.postData.contents || '{}');
  if (body.t !== TOKEN) return json_({ error: 'forbidden' });
  if (body.op === 'list') return saveListItem_(body.item || {});
  if (body.op === 'spend') return saveSpend_(body.item || {});
  if (body.op === 'addPlace') return addPlace_(body.place || {});
  if (body.op === 'removePlace') return removePlace_(String(body.key || ''));
  if (!body.key) return json_({ error: 'missing key' });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = statusSheet_(ss);
    const keys = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => r[0]);
    const row = [body.key, !!body.done, body.note || '', body.by || '', new Date(), body.rating || ''];
    const i = keys.indexOf(body.key);
    if (i > 0) sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return json_({ ok: true, status: status_(ss) });
  } finally {
    lock.releaseLock();
  }
}

function table_(sh) {
  const values = sh.getDataRange().getValues();
  const head = values.shift().map(String);
  return values
    .filter(r => r[1] !== '')
    .map(r => Object.fromEntries(head.map((h, i) => [h, r[i] instanceof Date ? r[i].toISOString() : r[i]])));
}

function status_(ss) {
  const sh = statusSheet_(ss);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, STATUS_HEADERS.length).getValues()
    .map(r => ({ key: r[0], done: r[1] === true, note: r[2], by: r[3], updated: r[4] instanceof Date ? r[4].toISOString() : r[4], rating: r[5] || '' }));
}

function statusSheet_(ss) {
  let sh = ss.getSheetByName(STATUS_TAB);
  if (!sh) {
    sh = ss.insertSheet(STATUS_TAB);
    sh.appendRow(STATUS_HEADERS);
  } else if (sh.getRange(1, STATUS_HEADERS.length).getValue() === '') {
    sh.getRange(1, STATUS_HEADERS.length).setValue(STATUS_HEADERS[STATUS_HEADERS.length - 1]);   // older tab: add the rating column
  }
  return sh;
}

// Shared spend log: one row per purchase, soft-deleted like the lists
function saveSpend_(item) {
  if (!item.id) return json_({ error: 'missing id' });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = spendSheet_(ss);
    const ids = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => String(r[0]));
    const row = [item.id, item.date || '', item.what || '', +item.krw || 0, item.paidBy || '', item.cat || '', item.by || '', new Date(), !!item.deleted];
    const i = ids.indexOf(String(item.id));
    if (i > 0) sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return json_({ ok: true, spend: spend_(ss) });
  } finally {
    lock.releaseLock();
  }
}

function spend_(ss) {
  const sh = spendSheet_(ss);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, SPEND_HEADERS.length).getValues()
    .filter(r => r[0] !== '' && r[8] !== true)
    .map(r => ({ id: String(r[0]), date: r[1] instanceof Date ? Utilities.formatDate(r[1], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[1]),
      what: r[2], krw: +r[3] || 0, paidBy: r[4], cat: r[5], by: r[6], updated: r[7] instanceof Date ? r[7].toISOString() : r[7] }));
}

function spendSheet_(ss) {
  let sh = ss.getSheetByName(SPEND_TAB);
  if (!sh) {
    sh = ss.insertSheet(SPEND_TAB);
    sh.appendRow(SPEND_HEADERS);
    sh.getRange('B:B').setNumberFormat('@');   // keep dates as typed (yyyy-mm-dd)
  }
  return sh;
}

// To-do / shopping and packing lists: one row per item, soft-deleted so both phones converge.
function saveListItem_(item) {
  if (!item.id || !item.list) return json_({ error: 'missing id or list' });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = listsSheet_(ss);
    const ids = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => String(r[0]));
    const row = [item.id, item.list, item.text || '', item.note || '', !!item.done, item.by || '', new Date(), !!item.deleted];
    const i = ids.indexOf(String(item.id));
    if (i > 0) sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return json_({ ok: true, lists: lists_(ss) });
  } finally {
    lock.releaseLock();
  }
}

function lists_(ss) {
  const sh = listsSheet_(ss);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, LIST_HEADERS.length).getValues()
    .filter(r => r[0] !== '' && r[7] !== true)
    .map(r => ({ id: String(r[0]), list: r[1], text: r[2], note: r[3], done: r[4] === true, by: r[5],
      updated: r[6] instanceof Date ? r[6].toISOString() : r[6] }));
}

function listsSheet_(ss) {
  let sh = ss.getSheetByName(LISTS_TAB);
  if (!sh) {
    sh = ss.insertSheet(LISTS_TAB);
    sh.appendRow(LIST_HEADERS);
  }
  return sh;
}

// Places added from a phone during the trip. Columns follow the Places header row by name, so column order can change.
const PHONE_TAG = 'Added on phone';
function addPlace_(p) {
  if (!p.name || p.lat == null || p.lng == null) return json_({ error: 'missing name or location' });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Places');
    let head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    if (!head.includes('Photos')) { sh.getRange(1, head.length + 1).setValue('Photos'); head.push('Photos'); }
    const rows = sh.getDataRange().getValues();
    const linkCol = head.findIndex(h => h.startsWith('Naver link'));
    if (p.link && /place\/\d+/.test(p.link)) {
      const id = p.link.match(/place\/(\d+)/)[1];
      if (rows.some(r => String(r[linkCol]).match(/place\/(\d+)/)?.[1] === id)) return json_({ ok: true, existing: true, places: table_(sh) });
    }
    const v = {
      'Area': p.area || '', 'Place': p.name, 'Naver name': p.kr || '', 'Type': p.type || '', 'Naver link': p.link || '',
      'Address': p.addr || '', 'Match': p.link ? '📱 Added on phone' : '📱 Added on phone (own pin)', 'Notes': p.notes || '',
      'Raw row': PHONE_TAG + ' · ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'd MMM HH:mm'),
      'Lat': +p.lat, 'Lng': +p.lng, 'Hours': p.hours || '', 'Watch out': p.watch || '', 'Weekend crowd': '—',
      'Planned day': p.planned || '', 'From hotel': p.fromHotel || '', 'Stop': '', 'Added by': p.by || '', 'Photos': (p.photos || []).join(' '),
    };
    const row = head.map(h => { const k = Object.keys(v).find(k => h.startsWith(k)); return k ? v[k] : ''; });
    sh.appendRow(row);
    return json_({ ok: true, places: table_(sh) });
  } finally {
    lock.releaseLock();
  }
}

function removePlace_(key) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Places');
    const rows = sh.getDataRange().getValues(), head = rows[0].map(String);
    const c = name => head.findIndex(h => h.startsWith(name));
    for (let i = rows.length - 1; i > 0; i--) {
      const r = rows[i];
      if (`${r[c('Place')]}|${r[c('Area')]}` === key && String(r[c('Raw row')]).startsWith(PHONE_TAG)) { sh.deleteRow(i + 1); break; }
    }
    return json_({ ok: true, places: table_(sh) });
  } finally {
    lock.releaseLock();
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Run once from the editor to grant the sheet permission (web apps can't prompt anonymous visitors).
function authorize() {
  Logger.log('OK: ' + SpreadsheetApp.openById(SHEET_ID).getName());
}
