'use strict';

const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'mobdeck.token';
const PAGE_KEY = 'mobdeck.page';

const state = {
  config: null,
  page: localStorage.getItem(PAGE_KEY),
  history: [],
  edit: false,
  ws: null,
  reconnectTimer: null,
  retry: 500,
  reqId: 0,
  pending: new Map(),
  editing: null, // index of the button open in the editor
  editIcon: '', // icon chosen in the editor
};

// ------------------------------------------------------------------ token
let token = new URLSearchParams(location.search).get('t');
if (token) {
  localStorage.setItem(TOKEN_KEY, token);
  history.replaceState(null, '', location.pathname);
} else {
  token = localStorage.getItem(TOKEN_KEY);
}

// ------------------------------------------------------------- connection
function connect() {
  clearTimeout(state.reconnectTimer);
  if (!token) { $('#notoken').hidden = false; return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws?t=${encodeURIComponent(token)}`);
  state.ws = ws;

  ws.onopen = () => { state.retry = 500; setStatus(true); };
  ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  ws.onclose = (e) => {
    if (state.ws !== ws) return;
    state.ws = null;
    setStatus(false);
    if (e.code === 4001) {
      localStorage.removeItem(TOKEN_KEY);
      token = null;
      $('#notoken').hidden = false;
      return;
    }
    state.reconnectTimer = setTimeout(connect, state.retry);
    state.retry = Math.min(state.retry * 1.6, 5000);
  };
}

function send(msg) {
  if (state.ws?.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify(msg));
  return true;
}

// How this page reaches the PC: USB cable (adb tunnel to localhost) or Wi-Fi (the PC's LAN address).
const viaUsb = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

function setStatus(on) {
  const dot = $('#status');
  dot.classList.toggle('on', on);
  window.MobDeckApp?.status(on); // tell the Android app, which switches USB/Wi-Fi on its own
  $('#connLabel').textContent = on ? (viaUsb() ? 'USB' : 'Wi-Fi') : 'Offline';
  $('#connBtn').title = on ? 'Connected. Tap for connection settings' : 'Not connected. Tap for connection settings';
}

function onMessage(msg) {
  if (msg.type === 'config') {
    state.config = msg.config;
    applyDisplay();
    if (msg.pc) state.pc = msg.pc;
    if ('app' in msg) { state.pcApp = msg.app; showUpdateBadge(); }
    // Over-the-air update: the PC has a newer version of this screen, so load it.
    if (msg.build) {
      if (state.build && state.build !== msg.build) { location.reload(); return; }
      state.build = msg.build;
      send({ type: 'hello', build: state.build, app: appVersion()?.name }); // PC logs the phone's versions
    }
    if (!findPage(state.page)) state.page = state.config.pages[0].id;
    render();
  } else if (msg.type === 'updateInfo') {
    onUpdateInfo(msg);
  } else if (msg.type === 'result') {
    const el = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    if (el) flash(el, msg.ok ? 'ok' : 'err');
    if (!msg.ok) toast(msg.error, true);
    else if (msg.message) toast(msg.message);
  } else if (msg.type === 'systemState') {
    state.system = msg.state;
    applySystemState();
  } else if (msg.type === 'toast') {
    toast(msg.error || msg.message, !!msg.error);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !state.ws && token) connect();
  if (!document.hidden) requestWakeLock();
});

// -------------------------------------------------------------- rendering
const findPage = (id) => state.config?.pages.find((p) => p.id === id);
const currentPage = () => findPage(state.page);

function render() {
  renderTabs();
  renderGrid();
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.replaceChildren(...state.config.pages.map((p) => {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.classList.toggle('active', p.id === state.page);
    b.onclick = () => goPage(p.id);
    return b;
  }));
  tabs.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// ------------------------------------------------------------------ icons
// Icons are Lucide icon names (e.g. "volume-2"). Anything else (an emoji, a letter) is shown as text.
// The icon set is loaded once and placed inside the page, so every <use href="#name"> works.
// (Older Android WebViews don't render icons referenced from a separate SVG file.)
const SPRITE = '';
fetch('vendor/lucide.svg').then((r) => r.text()).then((svg) => {
  const holder = document.createElement('div');
  holder.id = 'sprite';
  holder.setAttribute('aria-hidden', 'true');
  // Symbol ids get an "i-" prefix: one Lucide icon is literally called "grid", which would
  // clash with the page's own elements. About 325 icons are aliases (<use href="#other-icon">),
  // so those internal references get the prefix too.
  holder.innerHTML = svg.replace(/^[\s\S]*?(<svg)/, '$1')
    .replace(/<symbol id="/g, '<symbol id="i-')
    .replace(/href="#/g, 'href="#i-');
  document.body.prepend(holder);
}).catch(() => {});
const DEFAULT_COLOR = '#e5e5e5';
const isIconName = (s) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s || '');

function iconSvg(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `${SPRITE}#i-${name}`);
  svg.append(use);
  return svg;
}

function glyph(icon) {
  const span = document.createElement('span');
  span.className = 'glyph';
  if (isIconName(icon)) span.append(iconSvg(icon));
  else { span.classList.add('text'); span.textContent = icon; }
  return span;
}

// ------------------------------------------------------------------ PC settings state
// System buttons show whether the setting is on (dot) and the brightness level.
function applySystemState() {
  const st = state.system || {};
  for (const el of document.querySelectorAll('.key[data-sys]')) {
    const v = st[el.dataset.sys];
    const badge = el.querySelector('.sys');
    el.classList.toggle('sys-on', v === true);
    el.classList.toggle('sys-off', v === false);
    badge.textContent = typeof v === 'number' ? `${v}%` : '';
  }
}
let sysPoll = 0;
function askSystemState() {
  if (!document.querySelector('.key[data-sys]') || document.hidden) return;
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify({ type: 'systemStatus' }));
}
setInterval(askSystemState, 15000); // catch changes made on the PC itself
document.addEventListener('visibilitychange', askSystemState);

function renderGrid() {
  const page = currentPage();
  const grid = $('#grid');
  applyGridShape(page);
  grid.replaceChildren(...page.buttons.map((b, i) => {
    const el = document.createElement('button');
    el.className = 'key';
    if (!b) {
      el.classList.add('empty');
      el.append(iconSvg('plus'));
    } else {
      el.style.setProperty('--c', b.color || DEFAULT_COLOR);
      el.classList.toggle('pale', isPale(b.color || DEFAULT_COLOR));
      el.classList.toggle('fill', !!b.fill);
      if (b.icon) el.append(glyph(b.icon));
      if (b.label) el.append(Object.assign(document.createElement('span'), { className: 'label', textContent: b.label }));
      if (b.action?.type === 'system') {
        el.dataset.sys = b.action.setting;
        el.append(Object.assign(document.createElement('span'), { className: 'sys' }));
      }
    }
    bindKey(el, i);
    return el;
  }));
  applySystemState();
  clearTimeout(sysPoll);
  sysPoll = setTimeout(askSystemState, 150);
}

// A wide page (e.g. 5x3) flips to tall (3x5) when the phone is upright, so buttons stay square-ish.
// Buttons keep their reading order (left to right, top to bottom).
function applyGridShape(page) {
  const portrait = window.innerHeight > window.innerWidth;
  const flip = portrait ? page.cols > page.rows : page.rows > page.cols;
  const cols = flip ? page.rows : page.cols;
  const rows = flip ? page.cols : page.rows;
  const grid = $('#grid');
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  sizeKeyContent();
}

// Icons and labels scale with the real key size (tiny on a small phone, big on a tablet).
// Older Android WebViews have no CSS container queries, so the key size is measured here.
function sizeKeyContent() {
  requestAnimationFrame(() => {
    const grid = $('#grid');
    const k = grid.firstElementChild;
    if (!k || grid.hidden) return;
    const r = k.getBoundingClientRect();
    if (r.width && r.height) grid.style.setProperty('--k', `${Math.round(Math.min(r.width, r.height))}px`);
  });
}
window.addEventListener('resize', () => { if (currentPage()) applyGridShape(currentPage()); });

function bindKey(el, index) {
  let timer = null;
  let longPressed = false;
  const cancel = () => { clearTimeout(timer); el.classList.remove('down'); };

  el.addEventListener('pointerdown', () => {
    longPressed = false;
    el.classList.add('down');
    timer = setTimeout(() => {
      longPressed = true;
      el.classList.remove('down');
      vibrate(40);
      openEditor(index);
    }, 600);
  });
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', () => {
    if (longPressed) { longPressed = false; return; }
    if (state.edit) openEditor(index);
    else press(index, el);
  });
}

// ---------------------------------------------------------------- actions
// ------------------------------------------------------------------ power
const POWER_ASK = {
  sleep: { title: 'Put the PC to sleep?', text: 'MobDeck disconnects until the PC wakes up.', yes: 'Sleep' },
  restart: { title: 'Restart the PC?', text: 'Restarts in 10 seconds. Save your work first. You can still cancel.', yes: 'Restart' },
  shutdown: { title: 'Shut down the PC?', text: 'Shuts down in 10 seconds. Save your work first. You can still cancel.', yes: 'Shut down' },
};
function confirmBox(title, text, yes, no = 'Cancel') {
  const d = $('#confirmDlg');
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmYes').textContent = yes;
  $('#confirmNo').textContent = no;
  d.returnValue = '';
  d.showModal();
  $('#confirmNo').focus();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true }));
}
// While a shutdown / restart counts down, offer to stop it.
function offerCancel(mode) {
  let left = 10;
  const what = mode === 'restart' ? 'Restarting' : 'Shutting down';
  const tick = setInterval(() => {
    left--;
    if (left <= 0) { clearInterval(tick); if ($('#confirmDlg').open) $('#confirmDlg').close(); return; }
    $('#confirmText').textContent = `${what} in ${left} s.`;
  }, 1000);
  confirmBox(`${what}…`, `${what} in ${left} s.`, `Stop ${mode === 'restart' ? 'restart' : 'shutdown'}`, 'Close').then((stop) => {
    clearInterval(tick);
    if (stop) send({ type: 'test', action: { type: 'system', setting: 'power', mode: 'cancel' } });
  });
}

function press(index, el) {
  const b = currentPage().buttons[index];
  if (!b?.action) return;
  vibrate(15);
  if (b.action.type === 'page') { goPage(b.action.page); return; }
  const power = b.action.type === 'system' && b.action.setting === 'power' && POWER_ASK[b.action.mode];
  if (power && !el.dataset.confirmed) {
    confirmBox(power.title, power.text, power.yes).then((yes) => { if (yes) { el.dataset.confirmed = '1'; press(index, el); delete el.dataset.confirmed; } });
    return;
  }
  if (power && b.action.mode !== 'sleep') setTimeout(() => offerCancel(b.action.mode), 600);
  const id = ++state.reqId;
  if (!send({ type: 'press', id, page: state.page, index })) {
    flash(el, 'err');
    toast('Not connected to PC', true);
    return;
  }
  state.pending.set(id, el);
}

function goPage(id) {
  if (id === 'back') {
    id = state.history.pop() || state.config.pages[0].id;
  } else {
    if (!findPage(id)) { toast(`Page "${id}" no longer exists`, true); return; }
    if (id !== state.page) state.history.push(state.page);
    if (state.history.length > 30) state.history.shift();
  }
  state.page = id;
  localStorage.setItem(PAGE_KEY, id);
  render();
}

function flash(el, cls) {
  el.classList.remove('ok', 'err');
  void el.offsetWidth; // restart animation
  el.classList.add(cls);
}

function vibrate(ms) { try { navigator.vibrate?.(ms); } catch { /* unsupported */ } }

let toastTimer;
function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 4000 : 2200);
}

// ------------------------------------------------------------------ editor
const MEDIA_KEYS = [
  ['playpause', 'Play / Pause'], ['next', 'Next track'], ['prev', 'Previous track'], ['stop', 'Stop'],
  ['volup', 'Volume up'], ['voldown', 'Volume down'], ['mute', 'Mute'],
];
const OBS_OPS = [
  ['scene', 'Switch scene'], ['record', 'Start / stop recording'], ['pauseRecord', 'Pause / resume recording'],
  ['stream', 'Start / stop streaming'], ['mute', 'Mute / unmute a source'], ['virtualcam', 'Virtual camera on / off'],
  ['replay', 'Save replay buffer'],
];
const SYSTEM_SETTINGS = [
  ['brightness', 'Screen brightness'], ['wifi', 'Wi-Fi'], ['bluetooth', 'Bluetooth'],
  ['airplane', 'Airplane mode'], ['nightlight', 'Night light'], ['hotspot', 'Mobile hotspot'],
  ['power', 'Power (sleep, restart, shut down)'],
];
const SYSTEM_MODES = {
  brightness: [['up', 'Brighter (+10%)'], ['down', 'Dimmer (−10%)']],
  power: [['sleep', 'Sleep'], ['restart', 'Restart'], ['shutdown', 'Shut down'], ['cancel', 'Cancel a shutdown / restart']],
  other: [['toggle', 'Turn on / off'], ['on', 'Turn on'], ['off', 'Turn off']],
};
const modesFor = (setting) => SYSTEM_MODES[setting] || SYSTEM_MODES.other;
const FIELDS = {
  hotkey: [{ k: 'keys', label: 'Key combo', ph: 'ctrl+shift+m',
    help: 'Join keys with +, e.g. win+d, ctrl+alt+t, alt+tab, f5, shift+f10' }],
  media: [{ k: 'key', label: 'Media key', options: MEDIA_KEYS }],
  launch: [
    { k: 'target', label: 'App, file, folder or URL', ph: 'notepad, C:\\Games\\game.exe, https://…',
      help: 'Anything you could type into Win+R works: program names, paths, URLs, steam://rungameid/730' },
    { k: 'args', label: 'Arguments (optional)' },
  ],
  command: [
    { k: 'cmd', label: 'Command', textarea: true, ph: 'shutdown /s /t 60' },
    { k: 'shell', label: 'Run with', options: [['cmd', 'Command Prompt (cmd)'], ['powershell', 'PowerShell']] },
  ],
  text: [{ k: 'text', label: 'Text to type', textarea: true, help: 'Typed into whatever window has focus on the PC.' }],
  obs: [
    { k: 'op', label: 'OBS action', options: OBS_OPS },
    { k: 'name', label: 'Scene or source name', help: 'Needed for "Switch scene" and "Mute". Must match OBS exactly.' },
  ],
  system: [
    { k: 'setting', label: 'Setting', options: SYSTEM_SETTINGS },
    { k: 'mode', label: 'Does', options: () => modesFor(form.elements.f_setting?.value || 'brightness'),
      help: 'The button shows a dot when the setting is on, and the brightness level. Brightness works on screens Windows can dim (laptops, most built-in displays).' },
  ],
  page: [{ k: 'page', label: 'Go to page',
    options: () => [['back', 'Back (previous page)'], ...state.config.pages.map((p) => [p.id, p.name])] }],
};

const form = $('#editorForm');

function renderActionFields(type, action = {}) {
  const box = $('#actionFields');
  box.replaceChildren();
  for (const f of FIELDS[type] || []) {
    const label = document.createElement('label');
    label.textContent = f.label;
    let input;
    if (f.options) {
      input = document.createElement('select');
      const opts = typeof f.options === 'function' ? f.options() : f.options;
      for (const [value, text] of opts) input.append(new Option(text, value));
    } else {
      input = document.createElement(f.textarea ? 'textarea' : 'input');
      if (f.ph) input.placeholder = f.ph;
      input.autocomplete = 'off';
      input.spellcheck = false;
    }
    input.name = 'f_' + f.k;
    if (action[f.k] != null) input.value = action[f.k];
    label.append(input);
    box.append(label);
    if (f.help) box.append(Object.assign(document.createElement('p'), { className: 'help', textContent: f.help }));
  }
  // PC settings: the choices under "Does" depend on the setting (brightness: brighter/dimmer...).
  const setting = form.elements.f_setting, mode = form.elements.f_mode;
  if (type === 'system' && setting && mode) {
    const fill = (keep) => {
      const opts = modesFor(setting.value);
      mode.replaceChildren(...opts.map(([v, t]) => new Option(t, v)));
      mode.value = opts.some(([v]) => v === keep) ? keep : opts[0][0];
    };
    fill(action.mode);
    setting.onchange = () => fill(mode.value);
  }
}

function readEditorAction() {
  const type = form.elements.type.value;
  if (!type) return null;
  const action = { type };
  for (const f of FIELDS[type]) {
    const v = form.elements['f_' + f.k]?.value?.trim();
    if (v) action[f.k] = v;
  }
  return action;
}

function openEditor(index) {
  state.editing = index;
  const b = currentPage().buttons[index] || { label: '', icon: '', color: DEFAULT_COLOR, action: null };
  form.elements.label.value = b.label || '';
  setEditorIcon(b.icon || '');
  form.elements.color.value = b.color || DEFAULT_COLOR;
  form.elements.fill.checked = !!b.fill;
  form.elements.type.value = b.action?.type || '';
  renderActionFields(b.action?.type, b.action || {});
  $('#editor').showModal();
}

form.elements.type.addEventListener('change', (e) => renderActionFields(e.target.value));
$('#cancelBtn').onclick = () => $('#editor').close();

$('#testBtn').onclick = () => {
  const action = readEditorAction();
  if (!action) return toast('Pick an action first', true);
  if (action.type === 'page') return toast('Page buttons switch pages on the phone');
  const id = ++state.reqId;
  if (!send({ type: 'test', id, action })) toast('Not connected to PC', true);
  else toast('Sent');
};

$('#deleteBtn').onclick = () => {
  currentPage().buttons[state.editing] = null;
  $('#editor').close();
  saveLayout();
};

form.addEventListener('submit', () => {
  const label = form.elements.label.value.trim();
  const icon = state.editIcon;
  const action = readEditorAction();
  currentPage().buttons[state.editing] = (label || icon || action)
    ? { label, icon, color: form.elements.color.value, fill: form.elements.fill.checked, action }
    : null;
  saveLayout();
});

// ------------------------------------------------------------ icon picker
function setEditorIcon(icon) {
  state.editIcon = icon;
  const btn = $('#iconPickBtn');
  btn.replaceChildren(icon ? glyph(icon) : Object.assign(document.createElement('span'), { textContent: '–' }));
}

let iconIndex = null; // [{ name, words }]
async function loadIconIndex() {
  if (iconIndex) return iconIndex;
  const tags = await (await fetch('vendor/lucide-tags.json')).json();
  iconIndex = Object.entries(tags).map(([name, words]) => ({ name, words: (name + ' ' + words.join(' ')).toLowerCase() }));
  return iconIndex;
}

function renderIconGrid(query) {
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  // Name matches first, then tag matches.
  const hits = iconIndex.filter((ic) => terms.every((t) => ic.words.includes(t)))
    .sort((a, b) => (b.name.includes(q) - a.name.includes(q)) || a.name.localeCompare(b.name));
  const shown = hits.slice(0, 240);
  $('#iconGrid').replaceChildren(...shown.map((ic) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = ic.name;
    b.classList.toggle('sel', ic.name === state.editIcon);
    b.append(iconSvg(ic.name));
    b.onclick = () => { setEditorIcon(ic.name); $('#iconDlg').close(); };
    return b;
  }));
  $('#iconCount').textContent = hits.length > shown.length
    ? `Showing ${shown.length} of ${hits.length}. Type to narrow down.`
    : `${hits.length} icon${hits.length === 1 ? '' : 's'}`;
}

$('#iconPickBtn').onclick = async () => {
  try { await loadIconIndex(); } catch { toast('Could not load icons', true); return; }
  const search = $('#iconSearch');
  search.value = '';
  renderIconGrid('');
  $('#iconDlg').showModal();
};
$('#iconSearch').addEventListener('input', (e) => renderIconGrid(e.target.value));
$('#iconNoneBtn').onclick = () => { setEditorIcon(''); $('#iconDlg').close(); };
$('#iconCancelBtn').onclick = () => $('#iconDlg').close();

function saveLayout() {
  render();
  if (!send({ type: 'save', pages: state.config.pages })) toast('Not connected. Changes are not saved', true);
}

// ------------------------------------------------------ connection screen
// Tap the dot (USB / Wi-Fi / Offline) in the top bar. Shows how the phone reaches the PC.
// In the Android app it can also change how it connects; the app does the actual switching.
const connForm = $('#connForm');
const MODE_HELP = {
  auto: 'Uses the USB cable when plugged in, otherwise Wi-Fi. The PC announces its address on the network, so nothing to type.',
  usb: 'Only connects through the USB cable. Wi-Fi is ignored.',
  wifi: 'Only connects over Wi-Fi. The PC announces its address on the network (UDP port 8766).',
  manual: 'Connects to this address over Wi-Fi. Use it if the PC is not found by itself (for example on another subnet or a VPN).',
};

function appInfo() {
  try { return window.MobDeckApp ? JSON.parse(window.MobDeckApp.info()) : null; } catch { return null; }
}

function showConnFields() {
  const mode = connForm.elements.mode.value;
  $('#hostField').style.display = mode === 'manual' ? '' : 'none';
  $('#connHelp').textContent = MODE_HELP[mode] || '';
}

function openConn() {
  const on = state.ws?.readyState === WebSocket.OPEN;
  const pc = state.pc;
  const app = appInfo();
  const rows = [
    ['Status', on ? `Connected over ${viaUsb() ? 'USB cable' : 'Wi-Fi'}` : 'Not connected'],
    ['Connected to', on ? (viaUsb() ? `USB link (localhost:${location.port})` : location.host) : '-'],
    ['PC name', pc?.name || '-'],
    ['PC network addresses', pc?.addresses?.length ? pc.addresses.join(', ') : '-'],
    ['PC port', pc?.port || '-'],
  ];
  const dl = $('#connInfo');
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  $('#connControls').style.display = app ? '' : 'none';
  connForm.classList.toggle('no-app', !app);
  $('#connOffBtn').style.display = app && on ? '' : 'none';
  $('#connSaveBtn').style.display = app ? '' : 'none';
  if (app) {
    connForm.elements.mode.value = app.mode;
    connForm.elements.host.value = app.manualHost || app.wifiHost || pc?.addresses?.[0] || '';
    connForm.elements.port.value = app.port;
    showConnFields();
  }
  $('#connDlg').showModal();
  $('#connCancelBtn').focus(); // not the mode list: focusing it opens the picker on some phones
}

$('#connBtn').onclick = openConn;
connForm.elements.mode.onchange = showConnFields;
$('#connCancelBtn').onclick = () => $('#connDlg').close();
$('#connOffBtn').onclick = () => { $('#connDlg').close(); window.MobDeckApp?.disconnect(); };
connForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = connForm.elements;
  const err = window.MobDeckApp?.apply(f.mode.value, f.host.value.trim(), String(f.port.value));
  if (err) { toast(err, true); return; }
  $('#connDlg').close();
});

// ---------------------------------------------------------------- updates
// The screen (this page) updates by itself when the PC has a newer one. The Android app is
// updated over the air too: it downloads the new version from the PC and Android asks to install.
function appVersion() {
  try { return window.MobDeckApp?.appVersion ? JSON.parse(window.MobDeckApp.appVersion()) : null; } catch { return null; }
}
const appUpdateReady = () => {
  const mine = appVersion();
  return !!(mine?.code && state.pcApp?.code > mine.code);
};
function showUpdateBadge() { $('#updBtn').classList.toggle('has-update', appUpdateReady()); }
const updStatus = (text) => { $('#updStatus').textContent = text; };
window.onAppUpdateStatus = updStatus; // called by the Android app during an install

function renderUpdates() {
  const mine = appVersion();
  const rows = [
    ['Screen version', state.build || '-'],
    ['Phone app', mine ? `${mine.name} (build ${mine.code})` : 'Not the app (browser)'],
    ['App on the PC', state.pcApp ? `${state.pcApp.name || '?'} (build ${state.pcApp.code})` : 'None built'],
  ];
  const dl = $('#updInfo');
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
  $('#updInstallBtn').style.display = appUpdateReady() ? '' : 'none';
}

function onUpdateInfo(msg) {
  state.pcApp = msg.app;
  showUpdateBadge();
  if (msg.build && msg.build !== state.build) {
    updStatus('New screen version found. Loading it…');
    setTimeout(() => location.reload(), 700);
    return;
  }
  renderUpdates();
  updStatus(appUpdateReady() ? 'A new version of the phone app is ready on your PC. Tap Install app update.' : 'Everything is up to date.');
}

$('#updBtn').onclick = () => {
  $('#clockAfterSel').value = String(clockAfter());
  $('#themeSel').value = localStorage.getItem(THEME_KEY) || 'auto';
  renderWallpaper();
  renderUpdates();
  updStatus(appUpdateReady() ? 'A new version of the phone app is ready on your PC.' : '');
  $('#updDlg').showModal();
  $('#updCloseBtn').focus();
};
$('#updCloseBtn').onclick = () => $('#updDlg').close();
$('#updCheckBtn').onclick = () => {
  if (!send({ type: 'checkUpdate' })) { updStatus('Not connected to the PC.'); return; }
  updStatus('Checking…');
};
$('#updInstallBtn').onclick = () => {
  const r = window.MobDeckApp?.installUpdate?.();
  if (r === 'permission') updStatus('Allow "Install unknown apps" for MobDeck in the screen that opened, come back, then tap Install app update again.');
  else if (r === 'busy') updStatus('An update is already in progress.');
  else if (r) updStatus(r);
};

// ------------------------------------------------------------------ theme
const THEME_KEY = 'mobdeck.theme';
const isNight = () => (window.MobDeckApp?.isNight ? window.MobDeckApp.isNight() : matchMedia('(prefers-color-scheme: dark)').matches);
function applyTheme() {
  const t = localStorage.getItem(THEME_KEY) || 'auto';
  const theme = t === 'auto' ? (isNight() ? 'dark' : 'light') : t;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#f2f2f0' : '#000000';
  window.MobDeckApp?.setLight?.(theme === 'light');
}
// Light colors (white, light grey) need dark ink on the light theme.
function isPale(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.78;
}
$('#themeSel').onchange = (e) => { localStorage.setItem(THEME_KEY, e.target.value); applyTheme(); };
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
window.onSystemTheme = applyTheme; // the app calls this when the phone switches dark mode
applyTheme();

// ------------------------------------------------------------------ clock
// Screensaver: after the phone has been idle for a while, show a dim clock (the screen stays on
// in the app). It drifts a little every minute so it can't burn into the screen. A tap wakes it.
const CLOCK_KEY = 'mobdeck.clockAfter'; // minutes, 0 = off
let clockTimer = null;
let clockMinute = -1;
const clockAfter = () => { const v = localStorage.getItem(CLOCK_KEY); return v === null ? 2 : Number(v); };

function armClock() {
  clearTimeout(clockTimer);
  const m = clockAfter();
  if (m > 0) clockTimer = setTimeout(showClock, m * 60000);
}

function showClock() {
  $('#clock').classList.remove('closing');
  if (document.querySelector('dialog[open]')) { armClock(); return; } // don't cover something being edited
  clockMinute = -1;
  tickClock();
  $('#clock').hidden = false;
  window.MobDeckApp?.dim?.(true);
}

function hideClock() {
  $('#clock').hidden = true;
  window.MobDeckApp?.dim?.(false);
  armClock();
}

function tickClock() {
  const now = new Date();
  $('#clockTime').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#clockDate').textContent = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  const on = state.ws?.readyState === WebSocket.OPEN;
  $('#clockStatus').textContent = on ? `● Connected over ${viaUsb() ? 'USB' : 'Wi-Fi'}` : '● Not connected';
  $('#clockStatus').classList.toggle('on', on);
  if (now.getMinutes() !== clockMinute) { // move a little each minute (screen burn-in)
    clockMinute = now.getMinutes();
    const dx = Math.round((Math.random() - 0.5) * 12), dy = Math.round((Math.random() - 0.5) * 12);
    $('#clockFace').style.transform = `translate(${dx}vmin, ${dy}vmin)`;
  }
}
setInterval(() => { if (!$('#clock').hidden) tickClock(); }, 1000);

// Any touch or key restarts the idle timer.
for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, armClock, { capture: true, passive: true });
// Waking up: swallow the touch so it doesn't press a button underneath (hide on release).
$('#clock').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
// Fade out, but keep covering the screen for a moment: the browser sends its "click" after the
// finger lifts, and it must land on the clock, not on the button that would appear underneath.
$('#clock').addEventListener('pointerup', (e) => {
  e.preventDefault(); e.stopPropagation();
  const c = $('#clock');
  if (c.classList.contains('closing')) return;
  c.classList.add('closing');
  window.MobDeckApp?.dim?.(false);
  setTimeout(() => { c.classList.remove('closing'); hideClock(); }, 450);
});
$('#clock').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });

$('#clockAfterSel').onchange = (e) => { localStorage.setItem(CLOCK_KEY, e.target.value); armClock(); };
$('#clockNowBtn').onclick = () => { $('#updDlg').close(); setTimeout(showClock, 50); };
armClock();

// -------------------------------------------------------------- wallpaper
// Your own photo, stored on the PC and shared by every phone. Shown on the clock and/or behind
// the buttons, darkened so the text stays readable.
const display = () => state.config?.display || { wallpaper: null, onClock: true, onDeck: false, darken: 45 };
const wallUrl = () => {
  const w = display().wallpaper;
  return w ? `/wallpaper?t=${encodeURIComponent(token)}&v=${w.v}` : '';
};

function applyDisplay() {
  const d = display();
  const url = wallUrl();
  const img = url ? `linear-gradient(rgba(0,0,0,${d.darken / 100}), rgba(0,0,0,${d.darken / 100})), url("${url}")` : '';
  document.body.classList.toggle('wall-deck', !!url && d.onDeck);
  document.body.style.backgroundImage = url && d.onDeck ? img : '';
  $('#clock').style.backgroundImage = url && d.onClock ? img : '';
  $('#clock').classList.toggle('has-wall', !!url && d.onClock);
  if ($('#updDlg').open) renderWallpaper();
}

function renderWallpaper() {
  const d = display();
  const url = wallUrl();
  $('#wallPreview').style.backgroundImage = url ? `url("${url}")` : '';
  $('#wallPreview').classList.toggle('has', !!url);
  $('#wallRemove').disabled = !url;
  $('#wallClock').checked = d.onClock;
  $('#wallDeck').checked = d.onDeck;
  $('#wallDark').value = d.darken;
  $('#wallDarkVal').textContent = `${d.darken}%`;
}

function sendDisplay(extra = {}) {
  const d = { onClock: $('#wallClock').checked, onDeck: $('#wallDeck').checked, darken: Number($('#wallDark').value), ...extra };
  state.ws?.send(JSON.stringify({ type: 'display', display: d }));
}

// Shrink the photo on the phone first (max 2560 px, JPEG) so it uploads fast over Wi-Fi.
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const src = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(src);
      const scale = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the image'))), 'image/jpeg', 0.86);
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('Could not read the image')); };
    img.src = src;
  });
}

$('#wallPick').onclick = () => $('#wallFile').click();
$('#wallFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('#wallPick').disabled = true;
  $('#wallPick').textContent = 'Uploading…';
  try {
    const body = await shrinkImage(file);
    const res = await fetch(`/wallpaper?t=${encodeURIComponent(token)}`, { method: 'POST', body, headers: { 'Content-Type': 'image/jpeg' } });
    if (!res.ok) throw new Error(await res.text() || `Upload failed (${res.status})`);
    toast('Wallpaper set');
  } catch (err) {
    toast(err.message, true);
  } finally {
    $('#wallPick').disabled = false;
    $('#wallPick').textContent = 'Choose image';
  }
};
$('#wallRemove').onclick = () => sendDisplay({ removeWallpaper: true });
$('#wallClock').onchange = () => sendDisplay();
$('#wallDeck').onchange = () => sendDisplay();
$('#wallDark').oninput = () => { $('#wallDarkVal').textContent = `${$('#wallDark').value}%`; };
$('#wallDark').onchange = () => sendDisplay();

// ------------------------------------------------------------------ about
// Opens in the phone's browser, not inside MobDeck (the app would otherwise leave the deck).
$('#devLink').onclick = (e) => {
  e.preventDefault();
  const url = e.currentTarget.href;
  if (window.MobDeckApp?.openLink) window.MobDeckApp.openLink(url);
  else if (window.MobDeckApp) toast('Update the MobDeck app to open links');
  else window.open(url, '_blank', 'noopener');
};

// ------------------------------------------------------------ page dialog
const pageForm = $('#pageForm');

$('#pageSettingsBtn').onclick = () => {
  const p = currentPage();
  pageForm.elements.name.value = p.name;
  pageForm.elements.rows.value = p.rows;
  pageForm.elements.cols.value = p.cols;
  $('#pageDlg').showModal();
};
$('#pageCancelBtn').onclick = () => $('#pageDlg').close();

pageForm.addEventListener('submit', () => {
  const p = currentPage();
  const rows = clamp(pageForm.elements.rows.value, 1, 8);
  const cols = clamp(pageForm.elements.cols.value, 1, 10);
  p.name = pageForm.elements.name.value.trim() || p.name;
  if (rows !== p.rows || cols !== p.cols) {
    // Keep each button at its row/column; move any that no longer fit into free slots.
    const next = Array(rows * cols).fill(null);
    const overflow = [];
    p.buttons.forEach((b, i) => {
      if (!b) return;
      const r = Math.floor(i / p.cols), c = i % p.cols;
      if (r < rows && c < cols) next[r * cols + c] = b; else overflow.push(b);
    });
    for (const b of overflow) {
      const free = next.indexOf(null);
      if (free >= 0) next[free] = b;
    }
    const lost = overflow.length - overflow.filter((b) => next.includes(b)).length;
    if (lost) toast(`${lost} button(s) didn't fit and were removed`, true);
    Object.assign(p, { rows, cols, buttons: next });
  }
  saveLayout();
});

$('#deletePageBtn').onclick = () => {
  const pages = state.config.pages;
  if (pages.length === 1) { toast("You can't delete the last page", true); return; }
  state.config.pages = pages.filter((p) => p.id !== state.page);
  state.history = state.history.filter((id) => id !== state.page);
  state.page = state.config.pages[0].id;
  $('#pageDlg').close();
  saveLayout();
};

$('#addPageBtn').onclick = () => {
  const rows = 3, cols = 5;
  const buttons = Array(rows * cols).fill(null);
  buttons[buttons.length - 1] = { label: 'Back', icon: 'arrow-left', color: '#a3a3a3', action: { type: 'page', page: 'back' } };
  const id = 'p' + Date.now().toString(36);
  state.config.pages.push({ id, name: `Page ${state.config.pages.length + 1}`, rows, cols, buttons });
  goPage(id);
  saveLayout();
};

const clamp = (v, min, max) => Math.min(max, Math.max(min, Number.parseInt(v, 10) || min));

// ------------------------------------------------------------- top buttons
$('#editBtn').onclick = () => {
  state.edit = !state.edit;
  document.body.classList.toggle('editing', state.edit);
  if (state.edit) toast('Edit mode: tap a button to change it');
};

$('#fsBtn').onclick = async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      await screen.orientation.lock('landscape').catch(() => {});
    }
  } catch { toast('Fullscreen not available', true); }
  requestWakeLock();
};

// Force landscape/portrait. Android only allows orientation lock in fullscreen,
// and it works even when the phone's auto-rotate is off.
$('#rotateBtn').onclick = async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    const isLandscape = window.innerWidth > window.innerHeight;
    await screen.orientation.lock(isLandscape ? 'portrait' : 'landscape');
  } catch {
    toast('Rotation lock not supported here. Turn on auto-rotate in the phone settings.', true);
  }
  requestWakeLock();
};
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) { try { screen.orientation.unlock(); } catch { /* ignore */ } }
});

// Inside the MobDeck Android app the screen is already fullscreen and locked to landscape.
if (/MobDeckApp/.test(navigator.userAgent)) document.body.classList.add('native-app');

// Keep the phone screen on while the deck is open (secure contexts only).
let wakeLock = null;
async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* not allowed right now */ }
}

// ================================================================ trackpad
const MODE_KEY = 'mobdeck.mode';
const SENS = 1.6;          // pointer speed
const SCROLL_K = 3;        // wheel units per pixel of two-finger swipe
const TAP_MS = 250;        // max duration of a tap
const TAP_SLOP = 8;        // max movement (px) of a tap
const DRAG_GAP_MS = 300;   // tap, then touch again within this time = drag
const PINCH_LOCK = 12;     // two fingers: px of movement before deciding scroll or zoom
const ZOOM_STEP = 45;      // px of pinch per zoom step (Ctrl + one wheel notch)

function setMode(mode) {
  const pad = mode === 'pad';
  document.body.classList.toggle('pad-mode', pad);
  $('#grid').hidden = pad;
  $('#pad').hidden = !pad;
  const btn = $('#modeBtn');
  btn.title = pad ? 'Switch to deck' : 'Switch to trackpad';
  btn.querySelector('use').setAttribute('href', `${SPRITE}#i-${pad ? 'layout-grid' : 'mouse-pointer-2'}`);
  localStorage.setItem(MODE_KEY, mode);
  if (!pad) sizeKeyContent();
  if (pad && state.edit) $('#editBtn').click();
}
$('#modeBtn').onclick = () => setMode(document.body.classList.contains('pad-mode') ? 'deck' : 'pad');

const mouseSend = (msg) => send({ type: 'mouse', ...msg });
const click = (button) => mouseSend({ op: 'button', button, action: 'click' });

// Movement is collected and sent once per animation frame.
const acc = { x: 0, y: 0, sy: 0, sx: 0, queued: false };
function flushMotion() {
  acc.queued = false;
  const dx = Math.trunc(acc.x), dy = Math.trunc(acc.y);
  if (dx || dy) { mouseSend({ op: 'move', dx, dy }); acc.x -= dx; acc.y -= dy; }
  const sy = Math.trunc(acc.sy), sx = Math.trunc(acc.sx);
  if (sy) { mouseSend({ op: 'scroll', delta: sy }); acc.sy -= sy; }
  if (sx) { mouseSend({ op: 'hscroll', delta: sx }); acc.sx -= sx; }
}
const queueMotion = () => { if (!acc.queued) { acc.queued = true; requestAnimationFrame(flushMotion); } };

(() => {
  const surface = $('#padSurface');
  const pts = new Map(); // pointerId -> { x, y }
  let start = 0, moved = 0, maxFingers = 0, lastTapEnd = 0, dragging = false;
  // Two-finger gesture: decided once per gesture. Fingers moving together = scroll,
  // fingers spreading or pinching = zoom.
  let two = null; // { dist, cx, cy, mode: null | 'scroll' | 'zoom' }
  const pair = () => {
    const [a, b] = [...pts.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };

  surface.addEventListener('pointerdown', (e) => {
    surface.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    surface.classList.add('active');
    if (pts.size === 1) {
      start = performance.now();
      moved = 0;
      maxFingers = 1;
      if (start - lastTapEnd < DRAG_GAP_MS) { // tap then touch again: drag
        dragging = true;
        mouseSend({ op: 'button', button: 'left', action: 'down' });
        vibrate(10);
      }
    } else {
      maxFingers = Math.max(maxFingers, pts.size);
    }
    two = pts.size === 2 ? { ...pair(), mode: null } : null;
  });

  surface.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size === 1) {
      // Faster swipes move further (pointer acceleration).
      const f = SENS * (1 + Math.min(2, Math.hypot(dx, dy) / 14));
      acc.x += dx * f;
      acc.y += dy * f;
    } else if (pts.size === 2 && two) {
      const g = pair();
      if (!two.mode) {
        const spread = Math.abs(g.dist - two.dist);
        const pan = Math.hypot(g.cx - two.cx, g.cy - two.cy);
        if (spread > PINCH_LOCK && spread > pan) { two.mode = 'zoom'; two.dist = g.dist; }
        else if (pan > PINCH_LOCK) two.mode = 'scroll';
      }
      if (two.mode === 'scroll') {
        // Natural scrolling, like a laptop touchpad. Each finger contributes half.
        acc.sy += (dy * SCROLL_K) / 2;
        acc.sx -= (dx * SCROLL_K) / 2;
      } else if (two.mode === 'zoom') {
        const steps = Math.trunc((g.dist - two.dist) / ZOOM_STEP); // spread = zoom in
        if (steps) {
          mouseSend({ op: 'zoom', steps });
          two.dist += steps * ZOOM_STEP;
          vibrate(5);
        }
      }
    }
    queueMotion();
  });

  const end = (e) => {
    if (!pts.delete(e.pointerId)) return;
    two = null; // a finger lifted: the two-finger gesture is over
    if (pts.size) return;
    surface.classList.remove('active');
    const now = performance.now();
    if (dragging) {
      dragging = false;
      mouseSend({ op: 'button', button: 'left', action: 'up' });
      lastTapEnd = 0;
    } else if (moved < TAP_SLOP && now - start < TAP_MS) {
      if (maxFingers >= 2) { click('right'); lastTapEnd = 0; } else { click('left'); lastTapEnd = now; }
      vibrate(8);
    }
  };
  surface.addEventListener('pointerup', end);
  surface.addEventListener('pointercancel', end);

  // Physical-style mouse buttons: hold to drag with another finger on the pad.
  for (const b of document.querySelectorAll('#mouseBtns button')) {
    const button = b.dataset.btn;
    b.addEventListener('pointerdown', (e) => {
      b.setPointerCapture(e.pointerId);
      b.classList.add('down');
      vibrate(8);
      mouseSend({ op: 'button', button, action: 'down' });
    });
    const up = () => {
      if (!b.classList.contains('down')) return;
      b.classList.remove('down');
      mouseSend({ op: 'button', button, action: 'up' });
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  }
})();

// ================================================================ keyboard
// Ctrl/Alt/Shift/Win are sticky: tap one, then a key, e.g. Ctrl then "c" = Ctrl+C.
// Tapping a lit modifier again sends it alone (e.g. Win twice opens the Start menu).
const mods = new Set();
function syncMods() {
  for (const b of document.querySelectorAll('#keyRow [data-mod]')) b.classList.toggle('on', mods.has(b.dataset.mod));
}
function sendKey(key) {
  const combo = [...mods, key].join('+');
  mods.clear();
  syncMods();
  send({ type: 'key', keys: combo });
}

$('#keyRow').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  vibrate(8);
  if ('kb' in b.dataset) { toggleKeyboard(); return; }
  if (b.dataset.mod) {
    const m = b.dataset.mod;
    if (mods.has(m)) { mods.delete(m); send({ type: 'key', keys: [...mods, m].join('+') }); mods.clear(); }
    else mods.add(m);
    syncMods();
    return;
  }
  if (b.dataset.key) sendKey(b.dataset.key);
});

// Phone keyboard: a hidden input captures typing. Diffing its value against a fixed prefix
// works with Android keyboards, which don't report normal key codes.
const kb = $('#kbInput');
const SENTINEL = '​​';
const resetKb = () => { kb.value = SENTINEL; kb.setSelectionRange(SENTINEL.length, SENTINEL.length); };
resetKb();
function toggleKeyboard() {
  if (document.activeElement === kb) kb.blur();
  else { resetKb(); kb.focus(); }
}
kb.addEventListener('input', () => {
  const v = kb.value;
  let deleted = 0, added = '';
  if (v.startsWith(SENTINEL)) added = v.slice(SENTINEL.length);
  else deleted = SENTINEL.length - Math.min(v.length, SENTINEL.length) || 1; // backspace ate the prefix
  if (deleted) for (let i = 0; i < deleted; i++) sendKey('backspace');
  if (added) {
    if (mods.size && added.length === 1 && /[a-z0-9]/i.test(added)) sendKey(added.toLowerCase());
    else send({ type: 'type', text: added });
  }
  resetKb();
});
kb.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); sendKey('enter'); }
});

// Offline cache for the browser version only. The Android app must always load fresh from the PC,
// so it can tell whether the PC is reachable. Remove any cache an older version installed.
const IN_APP = /MobDeckApp/.test(navigator.userAgent);
if ('serviceWorker' in navigator && IN_APP) {
  navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  if (window.caches) caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {});
} else if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

setMode(localStorage.getItem(MODE_KEY) === 'pad' ? 'pad' : 'deck');
requestWakeLock();
connect();
