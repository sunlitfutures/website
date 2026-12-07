// Signposts: Sunlit's dataset, as tables. Sign in with Sunlit HQ (OAuth with PKCE); reads go to the hub's
// dataset tools; every edit is signed in this browser by its own dataset key (WebCrypto Ed25519, never
// exportable), registered to the person signed in. Plain on purpose: the look comes later.
'use strict';

const HUB = localStorage.getItem('sp.hub') || 'https://hq.sunlitfutures.com';
const CLIENT = 'hubc_signposts';
const REDIRECT = location.origin + '/';
const $ = (s, r = document) => r.querySelector(s);

// ---- small helpers -----------------------------------------------------------------------------------------

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const when = (iso) => { const d = new Date(iso); return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' }); };

/** The hub's canonical JSON: sorted keys, no spaces (what every signature covers). */
function canon(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('numbers must be finite');
  return JSON.stringify(v);
}

function show(v) {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ---- sign-in (OAuth with PKCE against the hub) -------------------------------------------------------------

const store = {
  get tokens() { try { return JSON.parse(localStorage.getItem('sp.tokens') || 'null'); } catch { return null; } },
  set tokens(t) { if (t) localStorage.setItem('sp.tokens', JSON.stringify(t)); else localStorage.removeItem('sp.tokens'); },
};

async function signIn() {
  const verifier = rand(48);
  const challenge = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = rand(16);
  sessionStorage.setItem('sp.pkce', JSON.stringify({ verifier, state }));
  const q = new URLSearchParams({ response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'hub' });
  location.assign(`${HUB}/oauth/authorize?${q}`);
}

async function tokenCall(form) {
  const r = await fetch(`${HUB}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `sign-in failed (${r.status})`);
  store.tokens = { access: j.access_token, refresh: j.refresh_token, until: Date.now() + (j.expires_in - 60) * 1000 };
}

async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', location.pathname + location.hash);
  if (q.has('error')) throw new Error(q.get('error_description') || q.get('error'));
  const p = JSON.parse(sessionStorage.getItem('sp.pkce') || 'null');
  sessionStorage.removeItem('sp.pkce');
  if (!p || p.state !== q.get('state')) throw new Error('sign-in did not match; try again');
  await tokenCall({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: p.verifier });
}

async function access() {
  const t = store.tokens;
  if (!t) return null;
  if (Date.now() < t.until) return t.access;
  try { await tokenCall({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: CLIENT }); } catch { store.tokens = null; return null; }
  return store.tokens.access;
}

function signOut() {
  const t = store.tokens;
  store.tokens = null;
  if (t?.refresh) fetch(`${HUB}/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh, client_id: CLIENT }) }).catch(() => {});
  render();
}

/** A dataset tool, as the person signed in. */
async function tool(name, args = {}) {
  const tok = await access();
  if (!tok) { render(); throw new Error('signed out'); }
  const r = await fetch(`${HUB}/api/tools/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { store.tokens = null; render(); throw new Error('signed out'); }
  if (!r.ok) throw new Error(j.error || `${name} failed (${r.status})`);
  return j;
}

// ---- this browser's dataset key ----------------------------------------------------------------------------

function idb() {
  return new Promise((res, rej) => {
    const o = indexedDB.open('sunlit-dataset', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('keys');
    o.onsuccess = () => res(o.result);
    o.onerror = () => rej(o.error);
  });
}
async function idbGet(k) { const d = await idb(); return new Promise((res, rej) => { const r = d.transaction('keys').objectStore('keys').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbPut(k, v) { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('keys', 'readwrite'); t.objectStore('keys').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }

async function deviceKey(person) { const k = await idbGet(`device:${person}`); return k || null; }

async function signWith(k, text) { return b64u(await crypto.subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(text))); }

/** Make this browser's key (unexportable) and register it to the person signed in, under their full name. */
async function setUpKey(name) {
  const me = state.me;
  if (!name.trim()) throw new Error('Type your full name: every change you make shows it.');
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
  const x = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  const k = { person: me.you, x, privateKey: pair.privateKey, publicKey: pair.publicKey };
  const label = `Signposts on ${navigator.platform || 'a browser'}`;
  const registration = canon({ v: 1, person: me.you, name: name.trim(), public_key: x, label, at: new Date().toISOString() });
  const line = 'sunlit-dataset-key:' + b64u(new TextEncoder().encode(JSON.stringify({ registration, sig: await signWith(k, registration) })));
  await tool('dataset_key_register', { line });
  await idbPut(`device:${me.you}`, k);
  state.key = k;
}

async function post(path, body) {
  const r = await fetch(`${HUB}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
}

/** One signed write from this browser: sign the request, check the commit the hub prepared is ours, sign it. */
async function signedWrite(action, args) {
  const k = state.key;
  if (!k) throw new Error('set up editing on this browser first');
  const request = canon({ v: 1, action, args, public_key: k.x, at: new Date().toISOString(), nonce: rand(16) });
  const prep = await post('/api/dataset/prepare', { request, sig: await signWith(k, request) });
  const h = JSON.parse(prep.header);
  if (h.author?.person !== k.person) throw new Error('the hub prepared a change that is not yours; nothing was signed');
  return post('/api/dataset/commit', { token: prep.token, sig: await signWith(k, prep.header) });
}

// ---- state and screens -------------------------------------------------------------------------------------

const state = { me: null, key: null, schema: null, table: null, rows: [], loading: false, q: '', who: '', since: '', sort: 'changed', desc: true, open: null, tab: 'tables', error: '' };

function setTab(t) { state.tab = t; location.hash = t === 'tables' ? (state.table ? `#t/${state.table}` : '') : `#${t}`; render(); }

async function boot() {
  try { await finishSignIn(); } catch (e) { state.error = e.message; }
  const h = location.hash.slice(1);
  if (h.startsWith('t/')) state.table = decodeURIComponent(h.slice(2));
  else if (['activity', 'keys', 'about'].includes(h)) state.tab = h;
  render();
  if (!store.tokens) return;
  try {
    state.me = await tool('dataset_keys');
    state.key = await deviceKey(state.me.you);
    if (state.key && !state.me.keys.some((x) => x.public_key === state.key.x && !x.revoked)) state.key = null;
    state.schema = await tool('dataset_schema');
    if (!state.table && state.schema.types.length) state.table = state.schema.types[0].name;
    render();
    if (state.table) await loadTable();
  } catch (e) { if (e.message !== 'signed out') { state.error = e.message; render(); } }
}

async function loadTable() {
  state.loading = true; state.rows = []; render();
  try {
    let offset = 0;
    for (;;) {
      const page = await tool('dataset_list', { type: state.table, limit: 1000, offset });
      state.rows.push(...page.rows);
      if (page.next_offset === null || state.rows.length >= 10000) break;
      offset = page.next_offset;
    }
  } catch (e) { state.error = e.message; }
  state.loading = false;
  render();
}

function spec() { return state.schema?.types.find((t) => t.name === state.table) || null; }

function render() {
  const root = $('#app');
  root.replaceChildren();
  if (state.error) root.append(el('p', { class: 'err' }, state.error, ' ', el('button', { class: 'link', onclick: () => { state.error = ''; render(); } }, 'Dismiss')));
  if (!store.tokens) {
    root.append(el('section', { class: 'intro' },
      el('h1', {}, 'Dataset'),
      el('p', {}, "Sunlit's shared dataset: plain tables, where every change is signed by the person who made it and nothing is ever erased. It is private for now."),
      el('button', { class: 'primary', onclick: signIn }, 'Sign in with Sunlit HQ')));
    return;
  }
  const tabs = el('nav', { class: 'tabs' },
    ...[['tables', 'Tables'], ['activity', 'Activity'], ['keys', 'Keys'], ['about', 'About']].map(([t, label]) => el('button', { class: state.tab === t ? 'on' : '', onclick: () => setTab(t) }, label)),
    el('span', { class: 'grow' }),
    state.me ? el('span', { class: 'who' }, state.me.name || state.me.you) : null,
    el('button', { class: 'link', onclick: signOut }, 'Sign out'));
  root.append(tabs);
  if (!state.me) { root.append(el('p', { class: 'muted' }, 'Loading...')); return; }
  if (state.tab === 'tables') root.append(tablesView());
  if (state.tab === 'activity') root.append(activityView());
  if (state.tab === 'keys') root.append(keysView());
  if (state.tab === 'about') root.append(aboutView());
}

// ---- tables ------------------------------------------------------------------------------------------------

function filtered() {
  const q = state.q.trim().toLowerCase();
  const since = state.since ? Date.parse(state.since) : null;
  let rows = state.rows.filter((r) =>
    (!q || Object.values(r.fields).some((v) => show(v).toLowerCase().includes(q)) || r.id.includes(q)) &&
    (!state.who || r.changed.name === state.who) &&
    (!since || Date.parse(r.changed.at) >= since));
  const s = state.sort;
  const key = (r) => (s === 'changed' ? r.changed.at : s === 'id' ? r.id : r.fields[s]);
  rows = rows.slice().sort((a, b) => {
    const x = key(a), y = key(b);
    if (x === undefined || x === null) return 1;
    if (y === undefined || y === null) return -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : show(x).localeCompare(show(y), undefined, { numeric: true });
    return state.desc ? -c : c;
  });
  return rows;
}

function sortBy(col) { if (state.sort === col) state.desc = !state.desc; else { state.sort = col; state.desc = col === 'changed'; } render(); }

function tablesView() {
  const types = state.schema?.types || [];
  const wrap = el('div', { class: 'tables' });
  const side = el('aside', { class: 'side' },
    el('h2', {}, 'Tables'),
    ...types.map((t) => el('button', { class: state.table === t.name ? 'on' : '', onclick: () => { state.table = t.name; state.open = null; location.hash = `#t/${t.name}`; loadTable(); } }, t.name)),
    types.length ? null : el('p', { class: 'muted' }, 'No tables yet.'),
    state.key ? el('button', { class: 'link', onclick: () => editTable(null) }, '+ New table') : null);
  wrap.append(side);
  const t = spec();
  const main = el('div', { class: 'main' });
  wrap.append(main);
  if (!t) { main.append(el('p', { class: 'muted' }, types.length ? 'Pick a table.' : 'Tables appear here as they are added.')); return wrap; }
  const people = [...new Set(state.rows.map((r) => r.changed.name))].sort();
  main.append(el('div', { class: 'bar' },
    el('h2', {}, t.name, el('span', { class: 'muted' }, ` ${state.rows.length} rows`)),
    el('input', { type: 'search', placeholder: 'Search any value', value: state.q, oninput: (e) => { state.q = e.target.value; renderGrid(); } }),
    el('select', { onchange: (e) => { state.who = e.target.value; renderGrid(); } }, el('option', { value: '' }, 'Changed by anyone'), ...people.map((p) => el('option', { value: p, selected: state.who === p }, `Changed by ${p}`))),
    el('label', { class: 'since' }, 'Changed since ', el('input', { type: 'date', value: state.since, onchange: (e) => { state.since = e.target.value; renderGrid(); } })),
    state.key ? el('button', { onclick: () => openRow(null) }, '+ Row') : null,
    state.key ? el('button', { onclick: () => editTable(t) }, 'Columns') : null));
  if (t.description) main.append(el('p', { class: 'muted desc' }, t.description));
  if (!state.key) main.append(el('p', { class: 'note' }, 'To edit here, set up this browser on the Keys tab.'));
  main.append(el('div', { id: 'grid' }));
  queueMicrotask(renderGrid);
  if (state.open !== undefined && state.open !== null && !state.loading) queueMicrotask(() => rowPanel(state.open));
  return wrap;
}

function renderGrid() {
  const g = $('#grid');
  if (!g) return;
  const t = spec();
  if (state.loading) { g.replaceChildren(el('p', { class: 'muted' }, 'Loading rows...')); return; }
  const cols = t.fields.map((f) => f.name);
  const arrow = (c) => (state.sort === c ? (state.desc ? ' ↓' : ' ↑') : '');
  const rows = filtered();
  g.replaceChildren(...[el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, ...cols.map((c) => el('th', { onclick: () => sortBy(c) }, c + arrow(c))), el('th', { onclick: () => sortBy('changed') }, 'Last change' + arrow('changed')))),
    el('tbody', {}, ...rows.slice(0, 2000).map((r) => el('tr', { onclick: () => openRow(r.id) },
      ...cols.map((c) => el('td', {}, show(r.fields[c]).slice(0, 200))),
      el('td', { class: 'muted' }, `${r.changed.name}, ${when(r.changed.at)}`)))))),
  rows.length > 2000 ? el('p', { class: 'muted' }, `Showing 2,000 of ${rows.length}; search to narrow.`) : null,
  rows.length ? null : el('p', { class: 'muted' }, state.rows.length ? 'No rows match.' : 'No rows yet.')].filter(Boolean));
}

function input(f, v) {
  const name = f.name;
  switch (f.datatype) {
    case 'boolean': return el('input', { type: 'checkbox', name, checked: v === true });
    case 'number': case 'integer': return el('input', { type: 'number', name, step: f.datatype === 'integer' ? '1' : 'any', value: v ?? '' });
    case 'date': return el('input', { type: 'date', name, value: v ?? '' });
    case 'enum': return el('select', { name }, el('option', { value: '' }, ''), ...(f.options || []).map((o) => el('option', { value: o, selected: v === o }, o)));
    case 'list': return el('textarea', { name, rows: 3, placeholder: 'One per line' }, (v || []).join('\n'));
    case 'json': return el('textarea', { name, rows: 4, class: 'mono' }, v === undefined ? '' : JSON.stringify(v, null, 2));
    case 'ref': return el('input', { name, value: v ?? '', placeholder: 'Row id', class: 'mono' });
    default: return show(v).length > 60 || f.datatype === 'text' ? el('textarea', { name, rows: Math.min(8, Math.max(2, Math.ceil(show(v).length / 60))) }, v ?? '') : el('input', { name, value: v ?? '' });
  }
}

function read(f, node) {
  const raw = node.type === 'checkbox' ? node.checked : node.value;
  switch (f.datatype) {
    case 'boolean': return raw;
    case 'number': case 'integer': return raw === '' ? null : Number(raw);
    case 'list': { const l = raw.split('\n').map((s) => s.trim()).filter(Boolean); return l.length ? l : null; }
    case 'json': if (!raw.trim()) return null; try { return JSON.parse(raw); } catch { throw new Error(`${f.name} is not valid JSON`); }
    default: return raw === '' ? null : raw;
  }
}

/** One row: its columns (editable with a key), and its history. id null makes a new row. */
async function openRow(id) {
  state.open = id;
  rowPanel(id);
}

async function rowPanel(id) {
  const t = spec();
  document.querySelector('.panel')?.remove();
  const panel = el('div', { class: 'panel' });
  document.body.append(panel);
  const close = () => { state.open = null; panel.remove(); };
  const row = id ? state.rows.find((r) => r.id === id) : { id: null, fields: {} };
  const head = el('div', { class: 'phead' }, el('h3', {}, id ? `${t.name} ${id}` : `New ${t.name}`), el('button', { class: 'link', onclick: close }, 'Close'));
  const form = el('form', { class: 'fields', onsubmit: (e) => e.preventDefault() },
    ...t.fields.map((f) => el('label', {}, el('span', {}, f.name, f.required ? ' *' : '', el('em', {}, ` ${f.datatype}`)), input(f, row?.fields[f.name]))));
  if (!state.key) for (const n of form.querySelectorAll('input,textarea,select')) n.disabled = true;
  const reason = el('input', { placeholder: 'Why (for the log)', class: 'reason' });
  const msg = el('p', { class: 'muted' }, state.flash || '');
  state.flash = '';
  const save = async () => {
    try {
      const fields = {};
      for (const f of t.fields) {
        const node = form.querySelector(`[name="${CSS.escape(f.name)}"]`);
        const v = read(f, node);
        const was = row?.fields[f.name];
        if (canon(v ?? null) !== canon(was ?? null)) fields[f.name] = v;
      }
      if (!Object.keys(fields).length) { msg.textContent = 'Nothing changed.'; return; }
      if (!reason.value.trim()) { msg.textContent = 'Say why, for the log.'; reason.focus(); return; }
      msg.textContent = 'Signing and saving...';
      const change = id ? { op: 'put', record: id, fields } : { op: 'put', type: t.name, fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null)) };
      await signedWrite('change', { message: reason.value.trim(), changes: [change] });
      msg.textContent = 'Saved.';
      if (id) state.flash = 'Saved.'; else close();
      await loadTable();
    } catch (e) { msg.textContent = e.message; }
  };
  const del = async () => {
    if (!reason.value.trim()) { msg.textContent = 'Say why, for the log.'; reason.focus(); return; }
    try { msg.textContent = 'Signing...'; await signedWrite('change', { message: reason.value.trim(), changes: [{ op: 'delete', record: id }] }); close(); await loadTable(); } catch (e) { msg.textContent = e.message; }
  };
  panel.append(head, form);
  if (state.key) panel.append(el('div', { class: 'actions' }, reason, el('button', { class: 'primary', onclick: save }, id ? 'Save' : 'Add row'), id ? el('button', { class: 'link danger', onclick: del }, 'Delete row') : null), msg);
  if (id) {
    const hist = el('div', { class: 'history' }, el('h4', {}, 'History'), el('p', { class: 'muted' }, 'Loading...'));
    panel.append(hist);
    try {
      const h = await tool('dataset_history', { record: id, limit: 50 });
      hist.replaceChildren(el('h4', {}, 'History'), ...h.versions.map((v) => el('div', { class: 'ver' },
        el('div', {}, el('b', {}, `v${v.version}`), ` ${v.op === 'delete' ? 'deleted' : (v.changed || []).join(', ') || 'made'}`),
        el('div', { class: 'muted' }, `${v.commit.name}, ${when(v.commit.at)}: ${v.commit.message}`))));
    } catch (e) { hist.replaceChildren(el('h4', {}, 'History'), el('p', { class: 'err' }, e.message)); }
  }
}

/** A table's columns: add one, rename, retype, require or hide. t null makes a new table. */
function editTable(t) {
  document.querySelector('.panel')?.remove();
  const panel = el('div', { class: 'panel' });
  document.body.append(panel);
  const msg = el('p', { class: 'muted' });
  const reason = el('input', { placeholder: 'Why (for the log)', class: 'reason' });
  const types = ['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'url', 'enum', 'list', 'json', 'ref'];
  const tname = el('input', { value: t?.name ?? '', placeholder: 'table_name' });
  const rows = el('div', { class: 'cols' });
  const addCol = (f) => rows.append(el('div', { class: 'col', 'data-name': f?.name ?? '' },
    el('input', { class: 'cname', value: f?.name ?? '', placeholder: 'column_name' }),
    el('select', { class: 'ctype', disabled: !!f && f.datatype === 'ref' }, ...types.map((x) => el('option', { value: x, selected: (f?.datatype ?? 'text') === x }, x))),
    el('label', {}, el('input', { type: 'checkbox', class: 'creq', checked: f?.required }), ' required'),
    f ? el('label', {}, el('input', { type: 'checkbox', class: 'chid' }), ' hide') : null,
    el('input', { class: 'cto', placeholder: 'ref: table', value: '' })));
  for (const f of t?.fields ?? []) addCol(f);
  if (!t) addCol(null);
  const save = async () => {
    if (!reason.value.trim()) { msg.textContent = 'Say why, for the log.'; return; }
    const changes = [];
    const cols = [...rows.querySelectorAll('.col')].map((c) => ({ was: c.dataset.name, name: c.querySelector('.cname').value.trim(), datatype: c.querySelector('.ctype').value, required: c.querySelector('.creq').checked, hidden: c.querySelector('.chid')?.checked, to: c.querySelector('.cto').value.trim() || undefined }));
    if (!t) {
      changes.push({ op: 'type_add', name: tname.value.trim(), fields: cols.filter((c) => c.name).map((c) => ({ name: c.name, datatype: c.datatype, required: c.required, to: c.datatype === 'ref' ? c.to : undefined })) });
    } else {
      if (tname.value.trim() !== t.name) changes.push({ op: 'type_edit', type: t.name, name: tname.value.trim() });
      for (const c of cols) {
        const f = t.fields.find((x) => x.name === c.was);
        if (!f) { if (c.name) changes.push({ op: 'field_add', type: t.name, name: c.name, datatype: c.datatype, required: c.required, to: c.datatype === 'ref' ? c.to : undefined }); continue; }
        const e = { op: 'field_edit', type: t.name, field: f.name };
        if (c.name !== f.name) e.name = c.name;
        if (c.datatype !== f.datatype) e.datatype = c.datatype;
        if (c.required !== f.required) e.required = c.required;
        if (c.hidden) e.hidden = true;
        if (Object.keys(e).length > 3) changes.push(e);
      }
    }
    if (!changes.length) { msg.textContent = 'Nothing changed.'; return; }
    try {
      msg.textContent = 'Signing and saving...';
      await signedWrite('change', { message: reason.value.trim(), changes });
      state.schema = await tool('dataset_schema');
      state.table = changes[0].op === 'type_add' ? changes[0].name : (changes.find((c) => c.op === 'type_edit')?.name ?? t.name);
      panel.remove();
      await loadTable();
    } catch (e) { msg.textContent = e.message; }
  };
  panel.append(el('div', { class: 'phead' }, el('h3', {}, t ? `Columns of ${t.name}` : 'New table'), el('button', { class: 'link', onclick: () => panel.remove() }, 'Close')),
    el('label', { class: 'tname' }, 'Table ', tname), rows,
    el('button', { class: 'link', onclick: () => addCol(null) }, '+ Column'),
    el('p', { class: 'muted' }, 'A rename keeps the old name working. A column is never removed, only hidden, and its values stay. A change that existing rows would not fit is refused.'),
    el('div', { class: 'actions' }, reason, el('button', { class: 'primary', onclick: save }, 'Save')), msg);
}

// ---- activity, keys, about ---------------------------------------------------------------------------------

function activityView() {
  const box = el('section', { class: 'activity' }, el('h2', {}, 'Activity'), el('p', { class: 'muted' }, 'Every change, newest first: who, when and why.'));
  const list = el('div', {});
  const more = el('button', { class: 'link' }, 'Older');
  box.append(list, more);
  let before;
  const load = async () => {
    more.disabled = true;
    try {
      const r = await tool('dataset_log', { limit: 50, before });
      if (!list.childElementCount && r.head) box.insertBefore(el('p', { class: 'mono small' }, `Head: commit ${r.head.seq}, ${r.head.hash}`), list);
      for (const c of r.commits) {
        list.append(el('div', { class: 'commit' },
          el('div', {}, el('b', {}, `#${c.seq}`), ` ${c.message}`),
          el('div', { class: 'muted' }, `${c.name}, ${when(c.at)} · ${c.kind}${c.records ? ` · ${c.records} row${c.records === 1 ? '' : 's'}` : ''}${c.types ? ` · ${c.types} table change${c.types === 1 ? '' : 's'}` : ''}${c.sources ? ` · ${c.sources} source${c.sources === 1 ? '' : 's'}` : ''}${c.signed ? ' · signed' : ''}`)));
      }
      before = r.next ?? undefined;
      more.hidden = !r.next;
    } catch (e) { list.append(el('p', { class: 'err' }, e.message)); }
    more.disabled = false;
  };
  more.onclick = load;
  load();
  return box;
}

function keysView() {
  const me = state.me;
  const box = el('section', { class: 'keys' }, el('h2', {}, 'Keys'));
  const msg = el('p', { class: 'muted' });
  box.append(el('p', {}, 'Every change is signed by a dataset key that belongs to a person. A key is good for nothing else. Each machine or browser has its own; revoking one keeps everything it signed.'));
  if (state.key) box.append(el('p', {}, `This browser can edit: its key is registered to you.`));
  else {
    const supported = !!crypto.subtle;
    const known = me.keys.find((k) => k.person === me.you && !k.revoked)?.name || '';
    const name = el('input', { value: known, placeholder: 'Your full name', class: 'fullname' });
    box.append(el('p', {}, 'This browser cannot edit yet. Every change you make shows your full name.'), el('div', { class: 'actions' }, name, el('button', { class: 'primary', disabled: !supported, onclick: async () => {
      msg.textContent = 'Making a key in this browser and registering it to you...';
      try { await setUpKey(name.value); state.me = await tool('dataset_keys'); render(); } catch (e) { msg.textContent = `${e.message}${/Ed25519|not supported|Unrecognized/i.test(e.message) ? ' (this browser cannot make the key; try a current Safari, Chrome or Firefox)' : ''}`; }
    } }, 'Set up editing on this browser')), msg);
  }
  const line = el('textarea', { rows: 3, class: 'mono', placeholder: 'sunlit-dataset-key:...' });
  const lmsg = el('p', { class: 'muted' });
  box.append(el('h3', {}, 'Add a key from the dataset client'),
    el('p', { class: 'muted' }, 'Paste the line the client printed (node dataset.ts keygen). It ties that machine\'s key to you.'), line,
    el('button', { onclick: async () => { try { const r = await tool('dataset_key_register', { line: line.value.trim() }); lmsg.textContent = `Registered ${r.key}.`; state.me = await tool('dataset_keys'); render(); } catch (e) { lmsg.textContent = e.message; } } }, 'Register'), lmsg);
  box.append(el('h3', {}, 'All keys'), el('table', {}, el('thead', {}, el('tr', {}, ...['Key', 'Person', 'Label', 'Registered', 'Status', ''].map((h) => el('th', {}, h)))),
    el('tbody', {}, ...me.keys.map((k) => el('tr', {}, el('td', { class: 'mono' }, k.id), el('td', {}, k.name), el('td', {}, k.label || ''), el('td', {}, when(k.registered)),
      el('td', {}, k.revoked ? `revoked ${when(k.revoked)}` : 'live'),
      el('td', {}, k.person === me.you && !k.revoked ? el('button', { class: 'link danger', onclick: async () => {
        const why = prompt('Why revoke this key? What it signed stays.');
        if (why === null) return;
        try { await tool('dataset_key_revoke', { key: k.id, reason: why || 'no longer used' }); state.me = await tool('dataset_keys'); if (state.key && k.public_key === state.key.x) state.key = null; render(); } catch (e) { alert(e.message); }
      } }, 'Revoke') : ''))))));
  return box;
}

function aboutView() {
  const out = el('p', { class: 'mono small' });
  return el('section', { class: 'about' },
    el('h2', {}, 'What is always true'),
    el('ul', {},
      el('li', {}, 'Nothing is ever erased. A change, a delete, an undo: each is a new version, and every old version stays readable.'),
      el('li', {}, 'Every change is a commit that says who made it, when, and why. A person\'s agents write as that person.'),
      el('li', {}, 'Every commit is signed by its author\'s own dataset key, on their own machine. The server cannot write a change nobody signed.'),
      el('li', {}, 'Each commit carries the hash of the one before it, so changing anything in the past breaks every hash after it. Verify below checks all of it, every signature included.'),
      el('li', {}, 'A table change that existing rows would not fit is refused. Renames keep old names working; columns are only hidden, never removed.'),
      el('li', {}, 'Redaction blanks content but keeps the record that it happened: by whom, when and why.'),
      el('li', {}, 'It is private to Sunlit for now.')),
    el('h2', {}, 'Check it'),
    el('button', { onclick: async () => { out.textContent = 'Checking every commit and signature...'; try { const v = await tool('dataset_verify', {}); out.textContent = v.ok ? `All good: ${v.commits} commits, ${v.signed} signed, head ${v.head}.` : `Problems: ${v.problems.join('; ')}`; } catch (e) { out.textContent = e.message; } } }, 'Verify the whole dataset'), out,
    el('h2', {}, 'How to connect'),
    el('p', {}, 'Read: any Sunlit agent connected to Sunlit HQ has the dataset tools (dataset_schema, dataset_list, dataset_get, dataset_history, dataset_log and more). dataset_skills has the guides.'),
    el('p', {}, 'Write: with the dataset client on your own machine (scripts/dataset.ts in the hub\'s code). Make a key with "node dataset.ts keygen --person <you> --name \"<full name>\"", paste its line on the Keys tab, then "node dataset.ts change --message ... --file changes.json". Or edit here, once this browser is set up on the Keys tab.'));
}

boot();
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (h.startsWith('t/')) { const t = decodeURIComponent(h.slice(2)); state.tab = 'tables'; if (t !== state.table) { state.table = t; loadTable(); } else render(); }
  else if (['activity', 'keys', 'about'].includes(h)) { state.tab = h; render(); }
});
