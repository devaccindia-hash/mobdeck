// Responsive check: opens the MobDeck screen in a hidden Chrome at many screen sizes, takes a
// screenshot of every view and reports layout problems (things cut off or sticking out).
//   node tools/screens-test.js            (MobDeck must be running)
// Screenshots go to %TEMP%\mobdeck-screens.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));
const OUT = path.join(os.tmpdir(), 'mobdeck-screens');
const TOKEN = fs.readFileSync(new URL('../.token', import.meta.url), 'utf8').trim();
const PORT = 9334;

const SIZES = [
  { name: 'small-phone-portrait', w: 320, h: 568, dpr: 2, mobile: true },
  { name: 'small-phone-landscape', w: 568, h: 320, dpr: 2, mobile: true },
  { name: 'phone-portrait', w: 393, h: 873, dpr: 2.75, mobile: true },
  { name: 'phone-landscape', w: 873, h: 393, dpr: 2.75, mobile: true },
  { name: 'tablet-portrait', w: 800, h: 1280, dpr: 2, mobile: true },
  { name: 'tablet-landscape', w: 1280, h: 800, dpr: 2, mobile: true },
  { name: 'desktop', w: 1440, h: 900, dpr: 1, mobile: false, browser: true },
];

// Each view: JavaScript that opens it in the page.
const VIEWS = {
  deck: "localStorage.setItem('mobdeck.theme', 'dark'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('deck')",
  trackpad: "document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('pad')",
  connection: "setMode('deck'); document.querySelector('#connBtn').click()",
  updates: "document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.querySelector('#updBtn').click()",
  editor: "document.querySelectorAll('dialog[open]').forEach(d => d.close()); openEditor(0)",
  about: "document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.querySelector('#updBtn').click(); setTimeout(() => document.querySelector('#about').scrollIntoView(), 50)",
  clock: "document.querySelectorAll('dialog[open]').forEach(d => d.close()); showClock()",
  'light-deck': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('deck')",
  'light-trackpad': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('pad')",
  'light-updates': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('deck'); document.querySelector('#updBtn').click()",
  'light-connection': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.querySelector('#connBtn').click()",
  'light-editor': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); openEditor(0)",
  'light-apps': "localStorage.setItem('mobdeck.theme', 'light'); applyTheme(); if (!document.querySelector('#clock').hidden) hideClock(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.querySelectorAll('dialog[open]').forEach(d => d.close()); goPage(state.config.pages[1].id)",
  system: "localStorage.setItem('mobdeck.theme', 'dark'); applyTheme(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('deck'); goPage('system')",
  'system-confirm': "void confirmBox(POWER_ASK.shutdown.title, POWER_ASK.shutdown.text, POWER_ASK.shutdown.yes)",
  'reset-theme': "document.querySelectorAll('dialog[open]').forEach(d => d.close()); localStorage.removeItem('mobdeck.theme'); applyTheme(); goPage(state.config.pages[0].id)",
};

// Problems a person would see: page wider than the screen, an open dialog taller or wider than the
// screen, top-bar items cut off, key text overflowing its key.
const CHECK = `(() => {
  const out = [];
  const W = innerWidth, H = innerHeight;
  if (document.documentElement.scrollWidth > W + 1) out.push('page scrolls sideways (' + document.documentElement.scrollWidth + 'px wide)');
  const d = document.querySelector('dialog[open]');
  if (d) {
    const r = d.getBoundingClientRect();
    if (r.width > W + 1) out.push('dialog wider than screen');
    if (r.bottom > H + 1 || r.top < -1) out.push('dialog taller than screen');
    if (d.scrollHeight > d.clientHeight + 1 && getComputedStyle(d).overflowY === 'visible') out.push('dialog content cut off');
  }
  const tabs = document.querySelector('#tabs');
  if (tabs && tabs.offsetParent !== null && tabs.children.length) {
    if (tabs.clientWidth < 120) out.push('page tabs squeezed (' + tabs.clientWidth + 'px)');
    const a = tabs.querySelector('.active');
    if (a) { const ar = a.getBoundingClientRect(), tr = tabs.getBoundingClientRect(); if (ar.left < tr.left - 1 || ar.right > tr.right + 1) out.push('active tab cut off'); }
  }
  const bar = document.querySelector('#bar');
  for (const el of bar.children) {
    if (el.offsetParent === null) continue;
    const r = el.getBoundingClientRect();
    if (r.right > W + 1 || r.left < -1) out.push('top bar item off screen: #' + (el.id || el.className));
  }
  for (const k of document.querySelectorAll('#grid .key')) {
    if (k.offsetParent === null) continue;
    const l = k.querySelector('.label');
    if (l && l.scrollWidth > l.clientWidth + 1 && getComputedStyle(l).textOverflow !== 'ellipsis') out.push('key label overflows: ' + l.textContent);
    if (k.getBoundingClientRect().height < 36) { out.push('keys too small to tap (' + Math.round(k.getBoundingClientRect().height) + 'px)'); break; }
  }
  const pad = document.querySelector('#padSurface');
  if (pad && pad.offsetParent !== null && pad.getBoundingClientRect().height < 120) out.push('trackpad too small (' + Math.round(pad.getBoundingClientRect().height) + 'px)');
  return out;
})()`;

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
fs.mkdirSync(OUT, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mobdeck-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
}
if (!target) throw new Error('Chrome did not start');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok) => ws.once('open', ok));
let id = 0;
const call = (method, params = {}) => new Promise((ok, fail) => {
  const myId = ++id;
  const onMsg = (d) => {
    const m = JSON.parse(d);
    if (m.id !== myId) return;
    ws.off('message', onMsg);
    m.error ? fail(new Error(method + ': ' + m.error.message)) : ok(m.result);
  };
  ws.on('message', onMsg);
  ws.send(JSON.stringify({ id: myId, method, params }));
});
const evaluate = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`Page error: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
};

// Stand-in for the Android app's bridge, so app-only parts of the screen are shown and checked.
const APP_STUB = `window.MobDeckApp = {
  status() {}, apply() { return ''; }, disconnect() {}, reconnect() {}, installUpdate() { return ''; },
  info() { return JSON.stringify({ mode: 'auto', port: 8765, wifiHost: '192.168.1.3', manualHost: '', connected: true, paired: true }); },
  appVersion() { return JSON.stringify({ code: 7, name: '1.6' }); },
};`;
let appScript = null;
await call('Page.enable');
let problems = 0;
try {
  for (const s of SIZES) {
    await call('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: s.dpr, mobile: s.mobile });
    await call('Emulation.setTouchEmulationEnabled', { enabled: s.mobile });
    const ua = (await call('Browser.getVersion')).userAgent;
    await call('Emulation.setUserAgentOverride', { userAgent: s.browser ? ua : ua + ' MobDeckApp/1.7' });
    if (appScript) await call('Page.removeScriptToEvaluateOnNewDocument', { identifier: appScript });
    appScript = s.browser ? null : (await call('Page.addScriptToEvaluateOnNewDocument', { source: APP_STUB })).identifier;
    await call('Page.navigate', { url: `http://localhost:8765/?t=${TOKEN}` });
    for (let i = 0; i < 40; i++) { await sleep(150); if (await evaluate('!!(state.config && document.getElementById("sprite"))')) break; }
    for (const [view, js] of Object.entries(VIEWS)) {
      await evaluate(js);
      await sleep(250);
      const issues = await evaluate(CHECK);
      const shot = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, `${s.name}-${view}.png`), Buffer.from(shot.data, 'base64'));
      const tag = `${s.name} (${s.w}x${s.h}${s.browser ? ', browser' : ', app'}) ${view}`;
      if (issues.length) { problems += issues.length; console.log(`âœ— ${tag}: ${issues.join('; ')}`); } else console.log(`âœ“ ${tag}`);
    }
  }
} finally {
  ws.close();
  chrome.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(`\nScreenshots: ${OUT}`);
console.log(problems ? `${problems} problem(s) found` : 'All screens OK');
process.exitCode = problems ? 1 : 0;
