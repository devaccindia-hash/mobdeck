// Full on-phone test: drives the real MobDeck app over USB and checks what Windows receives.
// A test window on the PC (input-target.ps1) records every click, scroll and key, so nothing
// lands in your own apps. Needs: phone on USB, MobDeck open, MobDeck server running.
//   node tools/phone-full-test.js
// Single-finger touches are real Android touches (adb input). Two-finger gestures use WebView
// DevTools touch events, because adb can only do one finger.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADB = path.join(process.env.LOCALAPPDATA, 'Microsoft/WinGet/Packages/Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe/platform-tools/adb.exe');
const SHOTS = path.join(os.tmpdir(), 'mobdeck-phone-test');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8' }).trim();
const shot = (name) => { fs.writeFileSync(path.join(SHOTS, `${name}.png`), execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 64e6 })); };

// ---- WebView DevTools
const pid = adb('shell', 'pidof', 'com.mobdeck.app');
if (!pid) throw new Error('MobDeck is not running on the phone');
adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`);
const pages = await (await fetch('http://localhost:9333/json')).json();
const page = pages.find((p) => p.type === 'page' && /^http/.test(p.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok) => ws.once('open', ok));
let id = 0;
const call = (method, params = {}) => new Promise((ok, fail) => {
  const my = ++id;
  const on = (d) => { const m = JSON.parse(d); if (m.id !== my) return; ws.off('message', on); m.error ? fail(new Error(m.error.message)) : ok(m.result); };
  ws.on('message', on);
  ws.send(JSON.stringify({ id: my, method, params }));
});
const js = async (expr) => (await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
const rect = async (sel) => JSON.parse(await js(`JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`));
const dpr = await js('devicePixelRatio');
const center = (r) => [r.x + r.width / 2, r.y + r.height / 2];
const tapReal = async (sel) => { const [x, y] = center(await rect(sel)); adb('shell', 'input', 'tap', String(Math.round(x * dpr)), String(Math.round(y * dpr))); };
const touch = (type, pts) => call('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 5, radiusY: 5, force: 1 })) });
async function twoFinger(from, to, steps = 18) {
  await touch('touchStart', from);
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    await touch('touchMove', from.map(([x, y], i) => [x + (to[i][0] - x) * t, y + (to[i][1] - y) * t]));
    await sleep(16);
  }
  await touch('touchEnd', []);
}

// ---- PC test window
const target = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools/input-target.ps1'), '-Seconds', '150']);
const events = [];
let buf = '';
target.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) { events.push(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
});
for (let i = 0; i < 100 && !events.some((e) => e.startsWith('ready')); i++) await sleep(100);
console.log('PC test window:', events.find((e) => e.startsWith('ready')) || 'did not open');

const results = [];
async function step(name, action, check, wait = 700) {
  const from = events.length;
  try { await action(); } catch (e) { results.push([name, false, e.message]); console.log(`✗ ${name}: ${e.message}`); return; }
  await sleep(wait);
  const got = events.slice(from).filter((e) => !e.startsWith('pos'));
  const pos = events.slice(from).filter((e) => e.startsWith('pos'));
  const ok = check(got, pos);
  results.push([name, ok, got.join(' | ')]);
  console.log(`${ok ? '✓' : '✗'} ${name}   [${got.join(' | ') || (pos.length ? `${pos.length} pointer moves` : 'nothing')}]`);
}
const has = (got, re) => got.some((e) => re.test(e));
const xOf = (p) => Number(p.split(' ')[1]);

// ---------------------------------------------------------------- trackpad
await js("document.querySelectorAll('dialog[open]').forEach(d => d.close()); setMode('pad'); 'ok'");
await sleep(500);
const pad = await rect('#padSurface');
const [cx, cy] = center(pad);
shot('1-trackpad');

await step('1 finger moves the pointer', async () => {
  adb('shell', 'input', 'swipe', String(Math.round((cx - 60) * dpr)), String(Math.round(cy * dpr)), String(Math.round((cx + 60) * dpr)), String(Math.round(cy * dpr)), '300');
}, (g, p) => p.length >= 2 && xOf(p[p.length - 1]) > xOf(p[0]));
await step('1 finger moves back', async () => {
  adb('shell', 'input', 'swipe', String(Math.round((cx + 60) * dpr)), String(Math.round(cy * dpr)), String(Math.round((cx - 60) * dpr)), String(Math.round(cy * dpr)), '300');
}, (g, p) => p.length >= 2 && xOf(p[p.length - 1]) < xOf(p[0]));
await step('Tap = left click', async () => tapReal('#padSurface'), (g) => has(g, /^down Left/) && has(g, /^up Left/), 900);
await step('2-finger tap = right click', async () => {
  await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]); await sleep(60); await touch('touchEnd', []);
}, (g) => has(g, /^down Right/) && has(g, /^up Right/));
await step('2-finger swipe = scroll (no Ctrl)', async () => twoFinger([[cx - 50, cy - 60], [cx + 50, cy - 60]], [[cx - 50, cy + 50], [cx + 50, cy + 50]]),
  (g) => has(g, /^wheel -?\d+ *$/) && !has(g, /^wheel .*ctrl/));
await step('Pinch out = zoom in (Ctrl + wheel up)', async () => twoFinger([[cx - 40, cy], [cx + 40, cy]], [[cx - 150, cy], [cx + 150, cy]]),
  (g) => has(g, /^wheel \d+ ctrl/));
await step('Pinch in = zoom out (Ctrl + wheel down)', async () => twoFinger([[cx - 150, cy], [cx + 150, cy]], [[cx - 40, cy], [cx + 40, cy]]),
  (g) => has(g, /^wheel -\d+ ctrl/));
await step('Tap then hold + move = drag', async () => {
  await touch('touchStart', [[cx, cy]]); await sleep(60); await touch('touchEnd', []);
  await sleep(120);
  await touch('touchStart', [[cx, cy]]);
  for (let i = 1; i <= 15; i++) { await touch('touchMove', [[cx + i * 5, cy]]); await sleep(16); }
  await touch('touchEnd', []);
}, (g, p) => {
  const d = g.findIndex((e) => /^down Left/.test(e)), u = g.findIndex((e) => /^up Left/.test(e));
  return d >= 0 && u > d && p.length >= 1;
}, 900);
await step('Left button', async () => tapReal('#mouseBtns [data-btn=left]'), (g) => has(g, /^down Left/) && has(g, /^up Left/));
await step('Right button', async () => tapReal('#mouseBtns [data-btn=right]'), (g) => has(g, /^down Right/) && has(g, /^up Right/));

// ---------------------------------------------------------------- keys
await step('Key row: Enter', async () => tapReal('#keyRow [data-key=enter]'), (g) => has(g, /^key Return/));
await step('Sticky Ctrl, then Home = Ctrl+Home', async () => { await tapReal('#keyRow [data-mod=ctrl]'); await sleep(300); await tapReal('#keyRow [data-key=home]'); },
  (g) => has(g, /^key Home ctrl/));
await step('Sticky Shift, then End = Shift+End', async () => { await tapReal('#keyRow [data-mod=shift]'); await sleep(300); await tapReal('#keyRow [data-key=end]'); },
  (g) => has(g, /^key End shift/));
await step('Phone keyboard types text', async () => {
  await tapReal('#keyRow [data-kb]');
  await sleep(1200);
  shot('2-keyboard-open');
  adb('shell', 'input', 'text', 'MobDeck42');
}, (g) => g.filter((e) => e.startsWith('char ')).map((e) => e.slice(5)).join('') === 'MobDeck42', 1500);
await step('Phone keyboard backspace', async () => adb('shell', 'input', 'keyevent', '67'), (g) => has(g, /^key Back/));
await tapReal('#keyRow [data-kb]'); // close the keyboard
await sleep(800);

// ---------------------------------------------------------------- deck
await js("setMode('deck'); 'ok'");
await sleep(500);
const copySel = await js(`(() => { const k = [...document.querySelectorAll('#grid .key')].find(k => /^Copy$/.test(k.textContent.trim())); if (!k) return ''; k.id = 'testCopyKey'; return '#testCopyKey'; })()`);
if (copySel) {
  await step('Deck button "Copy" = Ctrl+C', async () => tapReal(copySel), (g) => has(g, /^key C ctrl/), 1000);
} else results.push(['Deck button "Copy"', false, 'no Copy button on this page']);

// ---------------------------------------------------------------- clock
await step('Clock shows (and screen dims)', async () => { await js("showClock(); 'ok'"); await sleep(800); shot('3-clock'); },
  () => true);
const clockShown = await js("!document.querySelector('#clock').hidden");
const bright = adb('shell', 'dumpsys', 'window', 'windows').match(/sbrt=([\d.]+)/);
results.push(['Clock visible', clockShown, '']);
results.push(['Screen dimmed while clock shows', !!bright && Number(bright[1]) < 0.1, bright ? `brightness ${bright[1]}` : 'brightness override not found']);
console.log(`${clockShown ? '✓' : '✗'} Clock visible`);
console.log(`${bright && Number(bright[1]) < 0.1 ? '✓' : '✗'} Screen dimmed (${bright ? bright[1] : 'n/a'})`);
if (copySel) {
  await step('Tap wakes the clock without pressing the button under it', async () => tapReal(copySel),
    (g) => !has(g, /^key C ctrl/), 1000);
}
const clockGone = await js("document.querySelector('#clock').hidden");
const brightAfter = adb('shell', 'dumpsys', 'window', 'windows').match(/sbrt=([\d.]+)/);
results.push(['Clock hidden after tap', clockGone, '']);
results.push(['Brightness back to normal', !brightAfter || Number(brightAfter[1]) < 0 || Number(brightAfter[1]) > 0.1, brightAfter ? brightAfter[1] : 'no override']);
console.log(`${clockGone ? '✓' : '✗'} Clock hidden after tap`);
console.log(`${!brightAfter || Number(brightAfter[1]) < 0 || Number(brightAfter[1]) > 0.1 ? '✓' : '✗'} Brightness back to normal (${brightAfter ? brightAfter[1] : 'no override'})`);
shot('4-after-clock');

// ---------------------------------------------------------------- about heart
const heart = await js("getComputedStyle(document.querySelector('#about .heart')).animationName");
results.push(['About heart animates', heart === 'heartbeat', heart]);
console.log(`${heart === 'heartbeat' ? '✓' : '✗'} About heart animates (${heart})`);

target.kill();
ws.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshots: ${SHOTS}`);
process.exit(failed.length ? 1 : 0);
