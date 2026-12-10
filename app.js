/* Wardrobe · Cloth Tracker
 * Static, offline-first web app. Data is kept on the device (localStorage + IndexedDB)
 * and synced to the user's Google Drive (folder "Cloth Tracker": clothes.json + one JPEG per item).
 */
'use strict';

// ---------- Constants ----------
const LOCS = {
  uttara: { label: 'Uttara', house: true },
  panthopath: { label: 'Panthopath', house: true },
  bag: { label: 'In bag', house: false },
  laundry: { label: 'Laundry', house: false },
};
const HOUSES = ['uttara', 'panthopath'];
const PLACES = ['uttara', 'panthopath', 'bag']; // where an item physically is; laundry is a status on top
const DEFAULT_CATEGORIES = ['Shirt', 'T-shirt', 'Panjabi', 'Pants', 'Jeans', 'Jacket', 'Sweater', 'Shoes', 'Sleepwear', 'Accessories', 'Other'];
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// OAuth Web client for https://masudulux.github.io (Google Cloud project: wardrobe-517313). Not a secret.
const DEFAULT_CLIENT_ID = '936577635609-beg8rmdfk8tcqjuc54l2cuv86o93frm1.apps.googleusercontent.com';
const FOLDER_NAME = 'Cloth Tracker';
const DATA_FILE = 'clothes.json';
const HISTORY_MAX = 20;

const ICON = {
  shirt: '<svg viewBox="0 0 24 24"><path d="M8 3 4 5.5 2.5 10l3 1.2V21h13V11.2l3-1.2L20 5.5 16 3a4 4 0 0 1-8 0z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m20 16-5-5-8 8"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
};

// ---------- Helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + now().toString(36));
const other = (h) => (h === 'uttara' ? 'panthopath' : 'uttara');
const clone = (o) => JSON.parse(JSON.stringify(o));

function ago(ts) {
  if (!ts) return '';
  const d = Math.floor((now() - ts) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 30) return d + ' days ago';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' +
    new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// ---------- Local storage ----------
const K_DATA = 'ct.data', K_SET = 'ct.settings', K_TOKEN = 'ct.token';

function loadData() {
  try {
    const d = JSON.parse(localStorage.getItem(K_DATA));
    if (d && Array.isArray(d.items)) return d;
  } catch (e) { /* ignore */ }
  return { version: 1, items: [], categories: DEFAULT_CATEGORIES.slice(), categoriesUpdatedAt: 0 };
}
function loadSettings() {
  const def = { here: 'uttara', clientId: '', signedIn: false, folderId: null, fileId: null, pendingDeletes: [], lastSync: 0 };
  try { return Object.assign(def, JSON.parse(localStorage.getItem(K_SET)) || {}); } catch (e) { return def; }
}
let data = loadData();
let settings = loadSettings();
if (!settings.clientId && location.hostname === 'masudulux.github.io') settings.clientId = DEFAULT_CLIENT_ID;
// v1 stored laundry as a location; it is now a status that keeps the house
function migrate(d) {
  for (const i of d.items) if (i.location === 'laundry') { i.location = settings.here || 'uttara'; i.inLaundry = true; }
  return d;
}
migrate(data);
function saveData() { try { localStorage.setItem(K_DATA, JSON.stringify(data)); } catch (e) { /* storage unavailable */ } }
function saveSettings() { try { localStorage.setItem(K_SET, JSON.stringify(settings)); } catch (e) { /* storage unavailable */ } }

// IndexedDB for photos (Blob per item id)
const photoDB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('cloth-tracker', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('photos', mode);
      const req = fn(t.objectStore('photos'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  };
  const mem = new Map(); // fallback when IndexedDB is unavailable
  const safe = (fn, alt) => async (...a) => { try { return await fn(...a); } catch (e) { return alt(...a); } };
  return {
    get: safe((k) => tx('readonly', (s) => s.get(k)).then((v) => v || mem.get(k)), (k) => mem.get(k)),
    set: safe((k, v) => { mem.set(k, v); return tx('readwrite', (s) => s.put(v, k)); }, (k, v) => { mem.set(k, v); }),
    del: safe((k) => { mem.delete(k); return tx('readwrite', (s) => s.delete(k)); }, (k) => { mem.delete(k); }),
  };
})();

const urlCache = new Map(); // id -> objectURL
async function photoURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const blob = await photoDB.get(id);
  if (!blob) return null;
  const u = URL.createObjectURL(blob);
  urlCache.set(id, u);
  return u;
}
function dropPhotoURL(id) {
  const u = urlCache.get(id);
  if (u) URL.revokeObjectURL(u);
  urlCache.delete(id);
}

// Resize an image file to max 1000px JPEG
function resizeImage(file, max = 1000, quality = 0.82) {
  return new Promise((res, rej) => {
    const img = new Image();
    const u = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob((b) => (b ? res(b) : rej(new Error('Could not read image'))), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Could not read image')); };
    img.src = u;
  });
}

// ---------- State ----------
const ui = {
  loc: 'all',
  cat: 'all',
  q: '',
  selecting: false,
  selected: new Set(),
  sheet: null, // {type, id}
};

const live = () => data.items.filter((i) => !i.deleted);
const byId = (id) => data.items.find((i) => i.id === id);

function filtered() {
  const q = ui.q.trim().toLowerCase();
  return live()
    .filter((i) => ui.loc === 'all' || (ui.loc === 'laundry' ? i.inLaundry : i.location === ui.loc))
    .filter((i) => ui.cat === 'all' || i.category === ui.cat)
    .filter((i) => !q || (i.name + ' ' + i.category + ' ' + (i.note || '') + ' ' + LOCS[i.location].label + (i.inLaundry ? ' laundry' : '')).toLowerCase().includes(q))
    .sort((a, b) => (b.movedAt || b.createdAt) - (a.movedAt || a.createdAt));
}

// ---------- Mutations ----------
function touch(item) { item.updatedAt = now(); }

function moveItems(ids, to, { silent } = {}) {
  const before = ids.map((id) => clone(byId(id)));
  let n = 0;
  for (const id of ids) {
    const it = byId(id);
    if (!it) continue;
    let h;
    if (to === 'laundry') {
      if (it.inLaundry) continue;
      if (it.location === 'bag') it.location = settings.here;
      h = { from: it.location, to: 'laundry' };
      it.inLaundry = true;
    } else if (to === 'clean') {
      if (!it.inLaundry) continue;
      h = { from: 'laundry', to: it.location };
      it.inLaundry = false;
    } else {
      if (it.location === to) continue;
      h = { from: it.location, to };
      it.location = to;
    }
    it.history = [{ ...h, at: now() }, ...(it.history || [])].slice(0, HISTORY_MAX);
    it.movedAt = now();
    touch(it);
    n++;
  }
  commit();
  if (!silent && n) {
    const label = to === 'clean' ? 'clean' : LOCS[to].label;
    const msg = n === 1 ? `${byId(ids[0]).name} → ${label}` : `${n} items → ${label}`;
    toast(msg, () => restore(before));
  }
  return n;
}

function restore(snapshots) {
  for (const s of snapshots) {
    const idx = data.items.findIndex((i) => i.id === s.id);
    if (idx >= 0) { data.items[idx] = s; touch(data.items[idx]); }
  }
  commit();
}

function deleteItem(id) {
  const it = byId(id);
  if (!it) return;
  const snap = clone(it);
  it.deleted = true;
  touch(it);
  commit();
  toast(`Deleted ${snap.name}`, () => restore([snap]));
}

function commit() {
  saveData();
  render();
  scheduleSync();
}

// ---------- Rendering ----------
const badgeCls = (i) => (i.inLaundry ? 'laundry' : i.location);
const badgeText = (i) => (i.inLaundry ? `Laundry · ${LOCS[i.location].label}` : LOCS[i.location].label);

function render() {
  document.body.classList.toggle('selecting', ui.selecting);
  renderHere();
  renderTabs();
  renderChips();
  renderGrid();
  renderBulk();
  renderSync();
}

function renderHere() {
  const items = live();
  $('#summary').textContent = items.length ? `${items.length} item${items.length > 1 ? 's' : ''} across 2 homes` : 'Your clothes, in two homes';
  $('#houses').innerHTML = HOUSES.map((h) => {
    const at = items.filter((i) => i.location === h);
    const dirty = at.filter((i) => i.inLaundry).length;
    const isHere = settings.here === h;
    return `<div class="house h-${h} ${isHere ? 'here' : ''}" data-here="${h}" role="button" tabindex="0" aria-pressed="${isHere}" aria-label="${LOCS[h].label}: ${at.length} items. ${isHere ? "You're here" : "Tap if you're here now"}">
      <div class="house-top">${isHere
        ? `<span class="pin"><svg viewBox="0 0 24 24"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z"/><circle cx="12" cy="10" r="2.3"/></svg>You're here</span>`
        : `<span class="set-here">Tap if you're here</span>`}</div>
      <div class="house-count">${at.length}</div>
      <div class="house-name">${LOCS[h].label}</div>
      <div class="house-sub">${dirty ? `${dirty} in laundry` : at.length ? 'All clean' : 'Nothing yet'}</div>
    </div>`;
  }).join('');
}

function renderTabs() {
  const items = live();
  const count = (l) => items.filter((i) => (l === 'laundry' ? i.inLaundry : i.location === l)).length;
  const tabs = [['all', 'All', items.length], ...Object.keys(LOCS).map((l) => [l, LOCS[l].label, count(l)])]
    .filter(([k, , n]) => LOCS[k]?.house !== false || n > 0 || ui.loc === k);
  $('#locTabs').innerHTML = tabs.map(([k, label, n]) =>
    `<button type="button" class="loc-tab ${ui.loc === k ? 'on' : ''}" data-loc="${k}">${label}<span class="n">${n}</span></button>`).join('');
}

function renderChips() {
  const used = new Set(live().map((i) => i.category));
  const cats = data.categories.filter((c) => used.has(c));
  for (const c of used) if (!cats.includes(c)) cats.push(c);
  if (ui.cat !== 'all' && !cats.includes(ui.cat)) ui.cat = 'all';
  $('#catChips').hidden = cats.length < 2;
  $('#catChips').innerHTML = ['all', ...cats].map((c) =>
    `<button type="button" class="chip ${ui.cat === c ? 'on' : ''}" data-cat="${esc(c)}">${c === 'all' ? 'All types' : esc(c)}</button>`).join('');
}

function renderGrid() {
  const list = filtered();
  const grid = $('#grid');
  grid.innerHTML = list.map((i, n) => `
    <button type="button" class="card ${ui.selected.has(i.id) ? 'sel' : ''}" data-id="${i.id}" style="--i:${Math.min(n, 12)}">
      <div class="ph" data-photo="${i.hasPhoto ? i.id : ''}">${ICON.shirt}</div>
      <span class="badge l-${badgeCls(i)}">${badgeText(i)}</span>
      <span class="check">${ICON.check}</span>
      <div class="meta"><div class="name">${esc(i.name)}</div><div class="cat">${esc(i.category)} · ${ago(i.movedAt || i.createdAt)}</div></div>
    </button>`).join('');
  hydratePhotos(grid);

  // Banner for bag / laundry
  const banner = $('#banner');
  const here = settings.here;
  if ((ui.loc === 'bag' || ui.loc === 'laundry') && list.length && !ui.selecting) {
    banner.className = `banner bg-${ui.loc}`;
    if (ui.loc === 'bag') {
      banner.innerHTML = `<span>${list.length} item${list.length > 1 ? 's' : ''} in your bag</span>
        <button type="button" class="btn sm ${here}" data-unpack="${here}">Unpack all to ${LOCS[here].label}</button>`;
    } else {
      const per = HOUSES.map((h) => [h, list.filter((i) => i.location === h).length]).filter(([, n]) => n)
        .map(([h, n]) => `<b class="l-${h}">${n} at ${LOCS[h].label}</b>`).join(', ');
      banner.innerHTML = `<span>In laundry: ${per || list.length}</span>
        <button type="button" class="btn sm laundry" data-unpack="clean">Mark all clean</button>`;
    }
    banner.hidden = false;
  } else banner.hidden = true;

  // Empty states
  const empty = $('#empty');
  if (list.length) { empty.hidden = true; return; }
  empty.hidden = false;
  if (!live().length) {
    empty.innerHTML = `${ICON.shirt}<h2>Start your wardrobe</h2><p>Snap a photo of a piece of clothing and say which house it's in.</p>
      <button type="button" class="btn" data-act="add">${ICON.camera} Add first item</button>`;
  } else if (ui.q) {
    empty.innerHTML = `${ICON.search}<h2>No match for “${esc(ui.q)}”</h2><p>Try another word, or clear the filters.</p>
      <button type="button" class="btn ghost" data-act="clear">Clear search and filters</button>`;
  } else {
    empty.innerHTML = `${ICON.shirt}<h2>Nothing here</h2><p>No items match this filter.</p>
      <button type="button" class="btn ghost" data-act="clear">Show everything</button>`;
  }
}

async function hydratePhotos(root) {
  for (const el of root.querySelectorAll('[data-photo]')) {
    const id = el.dataset.photo;
    if (!id) continue;
    let u = await photoURL(id);
    if (!u) { fetchRemotePhoto(id); continue; }
    if (el.isConnected) el.innerHTML = `<img src="${u}" alt="" loading="lazy">`;
  }
}

function renderBulk() {
  const bar = $('#bulkbar');
  $('#selectBtn').classList.toggle('on', ui.selecting);
  if (!ui.selecting) { bar.hidden = true; return; }
  bar.hidden = false;
  const n = ui.selected.size;
  $('#bulkCount').textContent = n ? `${n} selected` : 'Tap items to select';
  const vis = filtered();
  $('#bulkAll').textContent = vis.length && vis.every((i) => ui.selected.has(i.id)) ? 'Select none' : 'Select all';
  const order = [settings.here, other(settings.here), 'bag', ui.loc === 'laundry' ? 'clean' : 'laundry'];
  const txt = { bag: 'Pack in bag', laundry: 'To laundry', clean: 'Mark clean' };
  $('#bulkActions').innerHTML = order.map((l) =>
    `<button type="button" class="btn ${l === 'clean' ? 'laundry' : l}" data-bulk="${l}" ${n ? '' : 'disabled'}>${txt[l] || 'Move to ' + LOCS[l].label}</button>`).join('');
}

// ---------- Sheets ----------
function openSheet(html, state) {
  ui.sheet = state;
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#scrim').hidden = false;
  $('#sheet').scrollTop = 0;
  document.body.style.overflow = 'hidden';
  document.body.classList.add('sheet-open');
}
function closeSheet() {
  ui.sheet = null;
  $('#sheet').hidden = true;
  $('#scrim').hidden = true;
  document.body.style.overflow = '';
  document.body.classList.remove('sheet-open');
  pendingPhoto = null;
}

function showDetail(id) {
  const it = byId(id);
  if (!it || it.deleted) return closeSheet();
  const here = settings.here;
  let primary, primaryText;
  if (it.inLaundry) { primary = 'clean'; primaryText = `Mark clean · stays at ${LOCS[it.location].label}`; }
  else { primary = LOCS[it.location].house ? other(it.location) : here; primaryText = `Move to ${LOCS[primary].label}`; }
  const hist = (it.history || []).map((h) =>
    `<li><span><span class="l-${h.from}">${LOCS[h.from].label}</span> → <span class="l-${h.to}">${LOCS[h.to].label}</span></span><span>${fmtDate(h.at)}</span></li>`).join('');
  openSheet(`
    <div class="sheet-head"><span></span><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></div>
    <div class="detail-photo" data-photo="${it.hasPhoto ? it.id : ''}">${ICON.shirt}</div>
    <div class="detail-title">${esc(it.name)}</div>
    <div class="detail-sub"><span class="badge l-${badgeCls(it)}">${badgeText(it)}</span><span>·</span><span>${esc(it.category)}</span><span>·</span><span>since ${ago(it.movedAt || it.createdAt)}</span></div>
    ${it.note ? `<div class="note">${esc(it.note)}</div>` : ''}
    <button type="button" class="btn block move-main ${primary === 'clean' ? 'laundry' : primary}" data-move="${primary}">${primaryText}</button>
    <div class="move-row">${PLACES.map((l) =>
      `<button type="button" class="bg-${l} l-${l}" data-move="${l}" ${it.location === l ? 'disabled' : ''}>${LOCS[l].label}</button>`).join('')}
      <button type="button" class="bg-laundry l-laundry" data-move="${it.inLaundry ? 'clean' : 'laundry'}">${it.inLaundry ? 'Clean' : 'Laundry'}</button></div>
    ${hist ? `<div class="section-label">History</div><ul class="history">${hist}</ul>` : ''}
    <div class="row-actions">
      <button type="button" class="btn ghost" data-act="edit">Edit</button>
      <button type="button" class="btn danger" data-act="delete">Delete</button>
    </div>`, { type: 'detail', id });
  hydrateDetailPhoto();
}
async function hydrateDetailPhoto() {
  const el = $('#sheetBody .detail-photo[data-photo]');
  if (!el || !el.dataset.photo) return;
  const u = await photoURL(el.dataset.photo);
  if (u) {
    const img = document.createElement('img');
    img.className = 'detail-photo';
    img.src = u; img.alt = '';
    el.replaceWith(img);
  } else fetchRemotePhoto(el.dataset.photo);
}

let pendingPhoto = null; // Blob chosen in form
function showForm(id) {
  const it = id ? byId(id) : null;
  const f = it ? clone(it) : { name: '', category: '', location: settings.here, note: '', inLaundry: false };
  pendingPhoto = null;
  openSheet(`
    <div class="sheet-head"><h2>${it ? 'Edit item' : 'Add item'}</h2><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></div>
    <div class="photo-pick" id="photoPick">
      <div class="pick-btns">
        <button type="button" class="btn sm" data-act="camera">${ICON.camera} Camera</button>
        <button type="button" class="btn sm ghost" data-act="gallery">${ICON.image} Gallery</button>
      </div>
      <span class="hint">Add a photo so you can spot it fast</span>
    </div>
    <div class="field"><label for="fName">Name</label>
      <input type="text" id="fName" value="${esc(f.name)}" placeholder="e.g. Blue Eid panjabi" autocomplete="off" maxlength="80"></div>
    <div class="field"><label>Category</label>
      <div class="pick" id="fCat">${data.categories.map((c) =>
        `<button type="button" class="chip ${f.category === c ? 'on' : ''}" data-val="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
    <div class="field"><label>Where is it now?</label>
      <div class="pick" id="fLoc">${PLACES.map((l) =>
        `<button type="button" class="chip ${l} ${f.location === l ? 'on' : ''}" data-val="${l}">${LOCS[l].label}</button>`).join('')}</div>
      <div class="pick" style="margin-top:8px"><button type="button" id="fLaundry" class="chip laundry ${f.inLaundry ? 'on' : ''}" aria-pressed="${!!f.inLaundry}">In laundry</button></div></div>
    <div class="field"><label for="fNote">Note (optional)</label>
      <textarea id="fNote" rows="2" placeholder="e.g. needs ironing, lent to brother" maxlength="300">${esc(f.note || '')}</textarea></div>
    <div class="form-actions">
      ${it ? '' : '<button type="button" class="btn ghost" data-act="save-another">Save & add another</button>'}
      <button type="button" class="btn" data-act="save">Save</button>
    </div>`, { type: 'form', id: id || null });
  if (it && it.hasPhoto) photoURL(it.id).then((u) => u && setPickPreview(u));
  validateForm();
  if (!it) setTimeout(() => { if (!$('#fName').value) $('#fName').focus({ preventScroll: true }); }, 50);
}
function setPickPreview(url) {
  const p = $('#photoPick');
  if (!p) return;
  p.classList.add('has');
  let img = p.querySelector('img');
  if (!img) { img = document.createElement('img'); img.alt = ''; p.prepend(img); }
  img.src = url;
}
function validateForm() {
  const name = $('#fName')?.value.trim();
  const cat = $('#fCat .chip.on');
  const ok = !!name && !!cat;
  document.querySelectorAll('[data-act="save"],[data-act="save-another"]').forEach((b) => (b.disabled = !ok));
}
async function saveForm(another) {
  const name = $('#fName').value.trim();
  const category = $('#fCat .chip.on')?.dataset.val;
  const location = $('#fLoc .chip.on')?.dataset.val || settings.here;
  const note = $('#fNote').value.trim();
  const inLaundry = $('#fLaundry').classList.contains('on');
  if (!name || !category) return;
  const editingId = ui.sheet.id;
  let it;
  if (editingId) {
    it = byId(editingId);
    if (it.location !== location) {
      it.history = [{ from: it.location, to: location, at: now() }, ...(it.history || [])].slice(0, HISTORY_MAX);
      it.movedAt = now();
    }
    if (!!it.inLaundry !== inLaundry) {
      it.history = [{ from: inLaundry ? location : 'laundry', to: inLaundry ? 'laundry' : location, at: now() }, ...(it.history || [])].slice(0, HISTORY_MAX);
    }
    Object.assign(it, { name, category, location, note, inLaundry });
  } else {
    it = { id: uid(), name, category, location, note, inLaundry, hasPhoto: false, photoId: null, createdAt: now(), movedAt: now(), history: [] };
    data.items.push(it);
  }
  if (pendingPhoto) {
    await photoDB.set(it.id, pendingPhoto);
    dropPhotoURL(it.id);
    if (it.photoId) { settings.pendingDeletes.push(it.photoId); saveSettings(); }
    it.hasPhoto = true;
    it.photoId = null; // needs upload
  }
  touch(it);
  pendingPhoto = null;
  commit();
  if (another) {
    toast(`Saved ${name}`);
    const keepCat = category, keepLoc = location;
    showForm(null);
    $('#fCat').querySelector(`[data-val="${CSS.escape(keepCat)}"]`)?.classList.add('on');
    $('#fLoc .chip.on')?.classList.remove('on');
    $('#fLoc').querySelector(`[data-val="${keepLoc}"]`)?.classList.add('on');
    validateForm();
  } else if (editingId) showDetail(editingId);
  else { closeSheet(); toast(`Added ${name}`); }
}

function showSettings() {
  const signed = settings.signedIn;
  openSheet(`
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></div>
    <div class="section-label">Google Drive sync</div>
    <div class="set-card">
      ${window.WARDROBE_DEMO
        ? `<p>This is the demo. Items are saved in this browser only, and Google Drive sync is switched off here. Install the full version (see README) to sync across your phone and laptop.</p>`
        : signed
        ? `<p>Signed in. Your wardrobe is saved to the <b>${FOLDER_NAME}</b> folder in your Google Drive.${settings.lastSync ? ' Last synced ' + fmtDate(settings.lastSync) + '.' : ''}</p>
           <div class="btn-row"><button type="button" class="btn sm" data-act="sync">Sync now</button>
           <button type="button" class="btn sm ghost" data-act="signout">Sign out</button></div>`
        : `<p>Sign in to save everything to your Google Drive and use the same wardrobe on your phone and laptop. Until then, items stay on this device only.</p>
           <input type="text" id="sClient" placeholder="Google OAuth client ID (…apps.googleusercontent.com)" value="${esc(settings.clientId)}" autocomplete="off" spellcheck="false">
           <div class="btn-row"><button type="button" class="btn sm" data-act="signin">Sign in with Google</button></div>
           <p class="small" style="margin-top:10px">Need a client ID? See README.md for the 10-minute setup.</p>`}
    </div>
    <div class="section-label">Categories</div>
    <div class="set-card">
      <div class="cat-list" id="catList">${data.categories.map((c, i) => `
        <div class="cat-item"><input type="text" value="${esc(c)}" data-cat-idx="${i}" maxlength="30">
        <button type="button" data-cat-del="${i}" aria-label="Remove ${esc(c)}">${ICON.trash}</button></div>`).join('')}
        <div class="cat-item"><input type="text" id="newCat" placeholder="Add a category" maxlength="30">
        <button type="button" data-act="addcat" aria-label="Add category">${ICON.plus}</button></div>
      </div>
    </div>
    <div class="section-label">Backup</div>
    <div class="set-card">
      <p>Export a copy of your list (names, categories, locations, history). Photos stay in Drive.</p>
      <div class="btn-row"><button type="button" class="btn sm ghost" data-act="export">Export JSON</button>
      <button type="button" class="btn sm ghost" data-act="import">Import JSON</button></div>
    </div>
    <p class="small" style="text-align:center">${live().length} items · Wardrobe v1</p>`, { type: 'settings' });
}

// ---------- Toast ----------
let toastTimer = null, toastUndo = null;
function toast(text, undo) {
  $('#toastText').textContent = text;
  $('#toastUndo').hidden = !undo;
  toastUndo = undo || null;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; toastUndo = null; }, undo ? 5000 : 2200);
}

// ---------- Events ----------
function bind() {
  $('#houses').addEventListener('click', (e) => {
    // Tapping anywhere on a house card means "I'm here now"
    const t = e.target.closest('[data-here]');
    if (!t || settings.here === t.dataset.here) return;
    settings.here = t.dataset.here;
    saveSettings();
    render();
    toast(`You're at ${LOCS[settings.here].label} now`);
  });
  $('#houses').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.house')) { e.preventDefault(); e.target.click(); }
  });
  $('#locTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-loc]');
    if (!b) return;
    ui.loc = b.dataset.loc;
    render();
  });
  $('#catChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    ui.cat = b.dataset.cat;
    render();
  });
  $('#search').addEventListener('input', (e) => { ui.q = e.target.value; renderGrid(); renderBulk(); });
  $('#fab').addEventListener('click', () => showForm(null));
  $('#settingsBtn').addEventListener('click', showSettings);
  $('#selectBtn').addEventListener('click', () => setSelecting(!ui.selecting));
  $('#syncPill').addEventListener('click', onSyncPill);
  $('#scrim').addEventListener('click', closeSheet);
  $('#toastUndo').addEventListener('click', () => {
    const u = toastUndo; toastUndo = null; $('#toast').hidden = true;
    if (u) { u(); if (ui.sheet?.type === 'detail') showDetail(ui.sheet.id); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (ui.sheet) closeSheet(); else if (ui.selecting) setSelecting(false); }
  });

  // Main area: cards, banner, empty-state actions
  const main = $('#main');
  let pressTimer = null, pressed = null, longFired = false, startXY = null;
  main.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    longFired = false; pressed = card; startXY = [e.clientX, e.clientY];
    pressTimer = setTimeout(() => {
      longFired = true;
      if (navigator.vibrate) navigator.vibrate(15);
      if (!ui.selecting) setSelecting(true);
      toggleSel(card.dataset.id);
    }, 450);
  });
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  main.addEventListener('pointermove', (e) => {
    if (startXY && Math.hypot(e.clientX - startXY[0], e.clientY - startXY[1]) > 10) cancelPress();
  });
  main.addEventListener('pointerup', cancelPress);
  main.addEventListener('pointercancel', cancelPress);
  main.addEventListener('contextmenu', (e) => { if (e.target.closest('.card')) e.preventDefault(); });
  main.addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (card) {
      if (longFired) { longFired = false; return; }
      if (ui.selecting) toggleSel(card.dataset.id);
      else showDetail(card.dataset.id);
      return;
    }
    const unpack = e.target.closest('[data-unpack]');
    if (unpack) { moveItems(filtered().map((i) => i.id), unpack.dataset.unpack); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'add') showForm(null);
    if (act === 'clear') { ui.q = ''; $('#search').value = ''; ui.loc = 'all'; ui.cat = 'all'; render(); }
  });

  // Bulk bar
  $('#bulkCancel').addEventListener('click', () => setSelecting(false));
  $('#bulkAll').addEventListener('click', () => {
    const vis = filtered();
    if (vis.every((i) => ui.selected.has(i.id))) ui.selected.clear();
    else vis.forEach((i) => ui.selected.add(i.id));
    renderGrid(); renderBulk();
  });
  $('#bulkActions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-bulk]');
    if (!b || !ui.selected.size) return;
    const ids = [...ui.selected];
    ui.selecting = false; ui.selected.clear();
    moveItems(ids, b.dataset.bulk);
  });

  // Sheet
  $('#sheetBody').addEventListener('click', onSheetClick);
  $('#sheetBody').addEventListener('input', (e) => { if (e.target.id === 'fName') validateForm(); });
  $('#sheetBody').addEventListener('change', onSheetChange);
  $('#sheetBody').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'newCat') { e.preventDefault(); addCategory(); }
    if (e.key === 'Enter' && e.target.id === 'fName') { e.preventDefault(); e.target.blur(); }
  });

  for (const id of ['fileCamera', 'fileGallery']) {
    $('#' + id).addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        pendingPhoto = await resizeImage(file);
        setPickPreview(URL.createObjectURL(pendingPhoto));
      } catch (err) { toast(err.message); }
    });
  }
  $('#fileImport').addEventListener('change', importJSON);

  window.addEventListener('online', () => scheduleSync(100));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(500); });
}

function setSelecting(on) {
  ui.selecting = on;
  ui.selected.clear();
  render();
}
function toggleSel(id) {
  if (ui.selected.has(id)) ui.selected.delete(id); else ui.selected.add(id);
  document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.classList.toggle('sel', ui.selected.has(id));
  renderBulk();
}

function onSheetClick(e) {
  const t = e.target;
  if (t.closest('#fLaundry')) {
    const b = $('#fLaundry'); b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
    return;
  }
  const chip = t.closest('.pick .chip');
  if (chip) {
    chip.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
    validateForm();
    return;
  }
  const mv = t.closest('[data-move]');
  if (mv && ui.sheet?.type === 'detail') {
    const id = ui.sheet.id;
    moveItems([id], mv.dataset.move);
    closeSheet();
    return;
  }
  const delCat = t.closest('[data-cat-del]');
  if (delCat) {
    data.categories.splice(+delCat.dataset.catDel, 1);
    data.categoriesUpdatedAt = now();
    commit(); showSettings();
    return;
  }
  const btn = t.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  switch (act) {
    case 'close': closeSheet(); break;
    case 'edit': showForm(ui.sheet.id); break;
    case 'delete':
      if (!btn.classList.contains('armed')) { btn.classList.add('armed'); btn.textContent = 'Tap again to delete'; setTimeout(() => { if (btn.isConnected) { btn.classList.remove('armed'); btn.textContent = 'Delete'; } }, 3000); }
      else { const id = ui.sheet.id; closeSheet(); deleteItem(id); }
      break;
    case 'camera': $('#fileCamera').click(); break;
    case 'gallery': $('#fileGallery').click(); break;
    case 'save': saveForm(false); break;
    case 'save-another': saveForm(true); break;
    case 'signin': {
      const cid = $('#sClient')?.value.trim();
      if (!cid) { toast('Paste your Google client ID first'); $('#sClient').focus(); return; }
      settings.clientId = cid; saveSettings();
      signIn(true);
      break;
    }
    case 'signout': signOut(); showSettings(); break;
    case 'sync': sync(true); break;
    case 'addcat': addCategory(); break;
    case 'export': exportJSON(); break;
    case 'import': $('#fileImport').click(); break;
  }
}
function onSheetChange(e) {
  const idx = e.target.dataset.catIdx;
  if (idx === undefined) return;
  const oldName = data.categories[+idx];
  const newName = e.target.value.trim();
  if (!newName || newName === oldName) { e.target.value = oldName; return; }
  if (data.categories.includes(newName)) { toast('That category already exists'); e.target.value = oldName; return; }
  data.categories[+idx] = newName;
  data.categoriesUpdatedAt = now();
  for (const it of data.items) if (it.category === oldName) { it.category = newName; touch(it); }
  commit();
  toast(`Renamed to ${newName}`);
}
function addCategory() {
  const inp = $('#newCat');
  const v = inp?.value.trim();
  if (!v) return;
  if (!data.categories.includes(v)) { data.categories.push(v); data.categoriesUpdatedAt = now(); commit(); }
  showSettings();
  $('#newCat')?.focus();
}

function exportJSON() {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wardrobe-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importJSON(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const incoming = JSON.parse(await file.text());
    if (!incoming || !Array.isArray(incoming.items)) throw new Error('Not a wardrobe backup');
    data = migrate(merge(data, incoming));
    commit();
    toast(`Imported ${incoming.items.filter((i) => !i.deleted).length} items`);
    closeSheet();
  } catch (err) { toast('Import failed: ' + err.message); }
}

// ---------- Google Drive sync ----------
let token = null; // {access_token, expires_at}
try { if (window.WARDROBE_DEMO) throw 0; const t = JSON.parse(localStorage.getItem(K_TOKEN)); if (t && t.expires_at > now() + 60000) token = t; } catch (e) { /* ignore */ }
let tokenClient = null, gisLoading = null;
let syncState = 'idle'; // idle | busy | ok | error | auth | local
let syncTimer = null, syncing = false, syncAgain = false;

function loadGIS() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoading) return gisLoading;
  gisLoading = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = res;
    s.onerror = () => { gisLoading = null; rej(new Error('Could not load Google sign-in (offline?)')); };
    document.head.appendChild(s);
  });
  return gisLoading;
}

async function signIn(interactive) {
  if (!settings.clientId) { showSettings(); return; }
  try {
    await loadGIS();
  } catch (err) { toast(err.message); return; }
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: settings.clientId,
    scope: DRIVE_SCOPE,
    callback: (resp) => {
      if (resp.error) { toast('Sign-in failed: ' + resp.error); syncState = 'auth'; renderSync(); return; }
      token = { access_token: resp.access_token, expires_at: now() + (resp.expires_in - 60) * 1000 };
      localStorage.setItem(K_TOKEN, JSON.stringify(token));
      const first = !settings.signedIn;
      settings.signedIn = true; saveSettings();
      if (ui.sheet?.type === 'settings') showSettings();
      if (first) toast('Connected to Google Drive');
      sync(true);
    },
    error_callback: (err) => { toast('Sign-in closed' + (err?.type ? ' (' + err.type + ')' : '')); },
  });
  tokenClient.requestAccessToken({ prompt: settings.signedIn ? '' : 'consent' });
}
function signOut() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token.access_token, () => {});
  token = null;
  localStorage.removeItem(K_TOKEN);
  Object.assign(settings, { signedIn: false, folderId: null, fileId: null });
  saveSettings();
  syncState = 'local';
  renderSync();
  toast('Signed out. Items stay on this device.');
}
const haveToken = () => token && token.expires_at > now();

function renderSync() {
  const p = $('#syncPill');
  let cls = '', text = '';
  if (window.WARDROBE_DEMO) { cls = ''; text = 'Demo'; }
  else if (!settings.signedIn) { cls = ''; text = 'This device only'; }
  else if (!navigator.onLine) { cls = 'warn'; text = 'Offline'; }
  else if (!haveToken()) { cls = 'warn'; text = 'Tap to sync'; }
  else if (syncState === 'busy') { cls = 'busy'; text = 'Syncing'; }
  else if (syncState === 'error') { cls = 'warn'; text = 'Sync failed, retry'; }
  else { cls = 'ok'; text = 'Synced'; }
  p.className = 'sync-pill ' + cls;
  p.innerHTML = `<span class="dot"></span>${text}`;
}
function onSyncPill() {
  if (!settings.signedIn) return showSettings();
  if (!haveToken()) return signIn(true);
  sync(true);
}

function scheduleSync(delay = 1500) {
  if (!settings.signedIn || !haveToken()) { renderSync(); return; }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync(false), delay);
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function gfetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token.access_token, ...(opts.headers || {}) } });
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).error.message; } catch (e) { /* ignore */ }
    throw new HttpError(r.status, msg);
  }
  return r;
}
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

async function findFile(q) {
  const r = await gfetch(`${API}?q=${encodeURIComponent(q + ' and trashed=false')}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&spaces=drive`);
  return (await r.json()).files[0] || null;
}
async function ensureFolder() {
  if (settings.folderId) return settings.folderId;
  let f = await findFile(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder'`);
  if (!f) {
    const r = await gfetch(API + '?fields=id', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
    });
    f = await r.json();
  }
  settings.folderId = f.id; saveSettings();
  return f.id;
}
async function uploadNew(blob, name, mime, folderId) {
  const fd = new FormData();
  fd.append('metadata', new Blob([JSON.stringify({ name, mimeType: mime, parents: [folderId] })], { type: 'application/json' }));
  fd.append('file', blob, name);
  const r = await gfetch(UPLOAD + '?uploadType=multipart&fields=id', { method: 'POST', body: fd });
  return (await r.json()).id;
}

function merge(local, remote) {
  const map = new Map(local.items.map((i) => [i.id, i]));
  for (const r of remote.items || []) {
    const l = map.get(r.id);
    if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) map.set(r.id, r);
  }
  const useRemoteCats = (remote.categoriesUpdatedAt || 0) > (local.categoriesUpdatedAt || 0) && Array.isArray(remote.categories);
  return {
    version: 1,
    items: [...map.values()],
    categories: useRemoteCats ? remote.categories : local.categories,
    categoriesUpdatedAt: Math.max(local.categoriesUpdatedAt || 0, remote.categoriesUpdatedAt || 0),
  };
}

async function sync(manual) {
  if (!settings.signedIn) return;
  if (!haveToken()) { renderSync(); if (manual) signIn(true); return; }
  if (!navigator.onLine) { renderSync(); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; syncState = 'busy'; renderSync();
  try {
    const folderId = await ensureFolder();

    // 1. Upload photos that only exist on this device
    for (const it of data.items) {
      if (it.deleted || !it.hasPhoto || it.photoId) continue;
      const blob = await photoDB.get(it.id);
      if (!blob) continue;
      it.photoId = await uploadNew(blob, `${it.id}.jpg`, 'image/jpeg', folderId);
      touch(it);
      saveData();
    }

    // 2. Pull remote list and merge
    let remote = null;
    if (settings.fileId) {
      try { remote = await (await gfetch(`${API}/${settings.fileId}?alt=media`)).json(); }
      catch (err) { if (err.status === 404) { settings.fileId = null; } else throw err; }
    }
    if (!settings.fileId) {
      const f = await findFile(`name='${DATA_FILE}' and '${folderId}' in parents`);
      if (f) { settings.fileId = f.id; remote = await (await gfetch(`${API}/${f.id}?alt=media`)).json(); }
    }
    if (remote && Array.isArray(remote.items)) data = migrate(merge(data, remote));
    saveData();

    // 3. Push merged list
    const body = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (settings.fileId) await gfetch(`${UPLOAD}/${settings.fileId}?uploadType=media`, { method: 'PATCH', body });
    else settings.fileId = await uploadNew(body, DATA_FILE, 'application/json', folderId);

    // 4. Trash replaced / deleted photos
    const deadPhotos = data.items.filter((i) => i.deleted && i.photoId).map((i) => i.photoId);
    for (const fid of [...settings.pendingDeletes, ...deadPhotos]) {
      try { await gfetch(`${API}/${fid}`, { method: 'DELETE' }); } catch (err) { if (err.status !== 404) console.warn(err); }
    }
    let changed = false;
    for (const it of data.items) if (it.deleted && it.photoId) { it.photoId = null; it.hasPhoto = false; photoDB.del(it.id); changed = true; }
    settings.pendingDeletes = [];
    settings.lastSync = now();
    saveSettings();
    if (changed) { saveData(); syncAgain = true; }
    syncState = 'ok';
    if (manual) toast('Synced with Google Drive');
    render();
    if (ui.sheet?.type === 'detail') showDetail(ui.sheet.id);
  } catch (err) {
    console.error(err);
    if (err.status === 401) { token = null; localStorage.removeItem(K_TOKEN); syncState = 'auth'; }
    else if (err.status === 404 && settings.folderId) { settings.folderId = null; settings.fileId = null; saveSettings(); syncState = 'error'; syncAgain = true; }
    else syncState = 'error';
    if (manual) toast('Sync failed: ' + err.message);
  } finally {
    syncing = false;
    renderSync();
    if (syncAgain) { syncAgain = false; scheduleSync(800); }
  }
}

const fetchingPhotos = new Set();
async function fetchRemotePhoto(id) {
  const it = byId(id);
  if (!it || !it.photoId || !haveToken() || fetchingPhotos.has(id)) return;
  fetchingPhotos.add(id);
  try {
    const blob = await (await gfetch(`${API}/${it.photoId}?alt=media`)).blob();
    await photoDB.set(id, blob);
    dropPhotoURL(id);
    const u = await photoURL(id);
    document.querySelectorAll(`[data-photo="${CSS.escape(id)}"]`).forEach((el) => {
      if (el.classList.contains('detail-photo')) hydrateDetailPhoto();
      else el.innerHTML = `<img src="${u}" alt="" loading="lazy">`;
    });
  } catch (err) { console.warn('photo', err); }
  finally { fetchingPhotos.delete(id); }
}

// ---------- Boot ----------
bind();
render();
if (settings.signedIn && haveToken()) sync(false);
try {
  if (!window.WARDROBE_DEMO && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
} catch (e) { /* not allowed here */ }
