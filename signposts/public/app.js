// Signposts: Sunlit's dataset, as tables. Sign in with Sunlit HQ (OAuth with PKCE); reads go to the hub's
// dataset tools; every edit goes through dataset_change, signed with the person's one dataset key, which the
// hub holds for them. Edits say the version they were based on, so nobody overwrites anyone. Plain on purpose.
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

/** One change to the dataset, signed with the person's key by the hub. A conflict comes back as an Error with .detail. */
async function change(message, changes) {
  const tok = await access();
  if (!tok) { render(); throw new Error('signed out'); }
  const r = await fetch(`${HUB}/api/tools/dataset_change`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message, changes }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `saving failed (${r.status})`); e.detail = j.detail; throw e; }
  return j;
}

// ---- state and screens -------------------------------------------------------------------------------------

const state = { me: null, schema: null, table: null, rows: [], loading: false, q: '', who: '', since: '', sort: 'changed', desc: true, open: null, tab: 'tables', error: '' };

function setTab(t) { state.tab = t; location.hash = t === 'tables' ? (state.table ? `#t/${state.table}` : '') : `#${t}`; render(); }

async function boot() {
  try { await finishSignIn(); } catch (e) { state.error = e.message; }
  const h = location.hash.slice(1);
  if (h.startsWith('t/')) state.table = decodeURIComponent(h.slice(2));
  else if (['activity', 'keys', 'about'].includes(h)) state.tab = h;
  else if (h.startsWith('give/')) { state.tab = 'give'; state.give = h.slice(5); }
  render();
  if (!store.tokens) return;
  try {
    state.me = await tool('dataset_me');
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
  if (state.tab === 'give') root.append(giveView());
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
    state.me?.can_edit ? el('button', { class: 'link', onclick: () => editTable(null) }, '+ New table') : null);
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
    state.me?.can_edit ? el('button', { onclick: () => openRow(null) }, '+ Row') : null,
    state.me?.can_edit ? el('button', { onclick: () => editTable(t) }, 'Columns') : null));
  if (t.description) main.append(el('p', { class: 'muted desc' }, t.description));
  if (!state.me?.can_edit) main.append(el('p', { class: 'note' }, state.me?.why || 'You can read but not edit.'));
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

/** A refused edit: if the row changed since it was opened, show its newer version and say so. */
async function conflict(e, msg) {
  if (e.detail?.code === 'row_changed' && state.open) {
    state.flash = `This row changed since you opened it (it is at version ${e.detail.version} now). Here is the newer version; make your change again.`;
    await loadTable();
    return;
  }
  msg.textContent = e.message;
}

/** One row: its columns (editable when you can edit), and its history. id null makes a new row. */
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
  if (!state.me?.can_edit) for (const n of form.querySelectorAll('input,textarea,select')) n.disabled = true;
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
      msg.textContent = 'Saving...';
      const op = id ? { op: 'put', record: id, base: row.version, fields } : { op: 'put', type: t.name, fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null)) };
      await change(reason.value.trim(), [op]);
      msg.textContent = 'Saved.';
      if (id) state.flash = 'Saved.'; else close();
      await loadTable();
    } catch (e) { await conflict(e, msg); }
  };
  const del = async () => {
    if (!reason.value.trim()) { msg.textContent = 'Say why, for the log.'; reason.focus(); return; }
    try { msg.textContent = 'Deleting...'; await change(reason.value.trim(), [{ op: 'delete', record: id, base: row.version }]); close(); await loadTable(); } catch (e) { await conflict(e, msg); }
  };
  panel.append(head, form);
  if (state.me?.can_edit) panel.append(el('div', { class: 'actions' }, reason, el('button', { class: 'primary', onclick: save }, id ? 'Save' : 'Add row'), id ? el('button', { class: 'link danger', onclick: del }, 'Delete row') : null), msg);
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
      msg.textContent = 'Saving...';
      await change(reason.value.trim(), changes);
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

/** The hub checks the whole chain by itself after changes and each night; this is its newest result. */
function checkedLine(c) {
  if (!c) return el('p', { class: 'muted' }, 'Not checked yet.');
  const d = new Date(c.at);
  const t = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : when(c.at);
  const n = `${c.commits} change${c.commits === 1 ? '' : 's'}`;
  return c.ok ? el('p', {}, `Last checked ${t}: ${n}, nothing altered.`)
    : el('p', { class: 'err' }, `Last checked ${t}: something was altered. ${c.problems[0] || ''}`);
}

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
      if (!list.childElementCount) box.insertBefore(checkedLine(r.checked?.last), list);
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
  const box = el('section', { class: 'keys' }, el('h2', {}, 'Your key'));
  if (!me.can_edit) { box.append(el('p', {}, me.why || 'You can read but not edit.')); return box; }
  const msg = el('p', { class: 'muted' });
  box.append(
    el('p', {}, `Every change you make is signed with your one dataset key and shows your full name, ${me.name}. The hub holds the key for you, so editing here works whenever you are signed in. Your agents use the same key; you give it to a machine by opening the link its dataset client prints.`),
    el('p', { class: 'mono small' }, `Key ${me.key}, public half ${me.public_key}`),
    el('h3', {}, 'Rotate'),
    el('p', { class: 'muted' }, 'If your key may have been lost or seen, rotate it: a new key replaces it at once, the old one signs nothing more, and everything it signed stays valid. Machines with the old key need the new one (run its connect again).'),
    el('button', { class: 'danger', onclick: async () => {
      if (!confirm('Replace your dataset key with a new one? Your agents\' machines will need the new key.')) return;
      msg.textContent = 'Rotating...';
      try { await tool('dataset_key_rotate'); state.me = await tool('dataset_me'); render(); } catch (e) { msg.textContent = e.message; }
    } }, 'Rotate my key'), msg);
  const list = el('div', {});
  box.append(el('h3', {}, 'All keys'), list);
  tool('dataset_keys').then((r) => list.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...['Key', 'Person', 'Registered', 'Status'].map((x) => el('th', {}, x)))),
    el('tbody', {}, ...r.keys.map((k) => el('tr', {}, el('td', { class: 'mono' }, k.id), el('td', {}, k.name), el('td', {}, when(k.registered)), el('td', {}, k.revoked ? `revoked ${when(k.revoked)}${k.revoked_why ? `: ${k.revoked_why}` : ''}` : 'live'))))))).catch((e) => list.replaceChildren(el('p', { class: 'err' }, e.message)));
  return box;
}

/** A machine asking for your key (the link its dataset client printed). */
function giveView() {
  const box = el('section', { class: 'keys' }, el('h2', {}, 'Give your key to a machine'));
  const msg = el('p', { class: 'muted' }, 'Loading...');
  box.append(msg);
  tool('dataset_key_give', { handoff: state.give }).then((h) => {
    if (h.given) { msg.textContent = 'This machine already has your key.'; return; }
    msg.replaceChildren(
      el('p', {}, `"${h.label}" asked for your dataset key ${when(h.made)}. With it, that machine's agents write as you, ${state.me?.name || 'under your name'}.`),
      el('p', { class: 'muted' }, 'Only do this for a machine you set up yourself, just now. The key travels sealed to that machine and is never shown.'),
      el('div', { class: 'actions' },
        el('button', { class: 'primary', onclick: async () => { try { await tool('dataset_key_give', { handoff: state.give, give: true }); msg.replaceChildren(el('p', {}, 'Done: that machine has your key now.')); } catch (e) { msg.textContent = e.message; } } }, 'Give'),
        el('button', { class: 'link', onclick: () => setTab('keys') }, 'Not now')));
  }).catch((e) => { msg.textContent = e.message; });
  return box;
}

function aboutView() {
  return el('section', { class: 'about' },
    el('h2', {}, 'What is always true'),
    el('ul', {},
      el('li', {}, 'Nothing is ever erased. A change, a delete, an undo: each is a new version, and every old version stays readable.'),
      el('li', {}, 'Every change is a commit that says who made it, when, and why. A person\'s agents write as that person.'),
      el('li', {}, 'Every commit is signed by its author\'s one dataset key and shows the full name on their Sunlit account. Only Sunlit\'s people can write, signed in here.'),
      el('li', {}, 'An edit says which version of a row it was based on; if someone changed the row since, nothing is overwritten.'),
      el('li', {}, 'Each commit carries the hash of the one before it, so changing anything in the past breaks every hash after it. The hub checks all of it, every signature included, after changes and again each night.'),
      el('li', {}, 'A table change that existing rows would not fit is refused. Renames keep old names working; columns are only hidden, never removed.'),
      el('li', {}, 'Redaction blanks content but keeps the record that it happened: by whom, when and why.'),
      el('li', {}, 'It is private to Sunlit for now.')),
    el('h2', {}, 'How to connect'),
    el('p', {}, 'Read: any Sunlit agent connected to Sunlit HQ has the dataset tools (dataset_schema, dataset_list, dataset_get, dataset_history, dataset_log and more). dataset_skills has the guides.'),
    el('p', {}, 'Write: here, signed in. Or from an agent\'s machine with the dataset client (scripts/dataset.ts in the hub\'s code): "node dataset.ts connect --person <you>" prints a link; open it here and tap Give, and the machine has your key. Then "node dataset.ts change --message ... --file changes.json".'));
}

boot();
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (h.startsWith('t/')) { const t = decodeURIComponent(h.slice(2)); state.tab = 'tables'; if (t !== state.table) { state.table = t; loadTable(); } else render(); }
  else if (['activity', 'keys', 'about'].includes(h)) { state.tab = h; render(); }
  else if (h.startsWith('give/')) { state.tab = 'give'; state.give = h.slice(5); render(); }
});
