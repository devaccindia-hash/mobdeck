// Smoke test against a running server: `npm start` in one terminal, `node tools/smoke-test.js` in another.
// Only runs harmless actions (a Shift key tap, an echo command).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = fs.readFileSync(path.join(ROOT, '.token'), 'utf8').trim();
const BASE = `http://localhost:${process.env.PORT || 8765}`;
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) failed++; };

function open(token) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws?t=${token}`);
    const inbox = [];
    const waiters = [];
    ws.on('message', (d) => { const m = JSON.parse(d); const w = waiters.shift(); w ? w(m) : inbox.push(m); });
    ws.on('close', (code) => { ws.closeCode = code; waiters.forEach((w) => w(null)); });
    ws.next = () => new Promise((r) => (inbox.length ? r(inbox.shift()) : waiters.push(r)));
    ws.on('open', () => resolve(ws));
    ws.on('error', () => resolve(ws));
  });
}

// Static files
for (const [p, status] of [['/', 200], ['/app.js', 200], ['/manifest.json', 200], ['/icons/icon-192.png', 200], ['/..%2Fpackage.json', 403], ['/nope.txt', 404]]) {
  const res = await fetch(BASE + p);
  check(`GET ${p} -> ${status}`, res.status === status, `(got ${res.status})`);
}

// Bad token is rejected
const bad = await open('wrong');
await bad.next();
check('wrong token rejected with 4001', bad.closeCode === 4001, `(got ${bad.closeCode})`);

// Good token gets config
const ws = await open(TOKEN);
const cfg = await ws.next();
check('receives config', cfg?.type === 'config' && cfg.config.pages.length > 0);
check('config hides OBS password', !('obs' in cfg.config));

const test = async (action) => { ws.send(JSON.stringify({ type: 'test', action })); return ws.next(); };

let r = await test({ type: 'hotkey', keys: 'shift' });
check('hotkey shift', r.message === 'Test OK', JSON.stringify(r));
r = await test({ type: 'hotkey', keys: 'ctrl+banana' });
check('unknown key errors', /Unknown key/.test(r.error || ''), JSON.stringify(r));
r = await test({ type: 'command', cmd: 'echo mobdeck-ok', shell: 'cmd' });
check('cmd command output', r.message === 'mobdeck-ok', JSON.stringify(r));
r = await test({ type: 'command', cmd: 'Write-Output "ps-ok $(1+1)"', shell: 'powershell' });
check('powershell command output', r.message === 'ps-ok 2', JSON.stringify(r));
r = await test({ type: 'obs', op: 'record' });
check('obs gives an answer (ok or clear error)', r.type === 'toast', JSON.stringify(r));

// Press a saved button (Main page, index 0 = Play/Pause would act; use a page button which returns an error server-side)
ws.send(JSON.stringify({ type: 'press', id: 1, page: 'apps', index: 12 })); // empty slot
r = await ws.next();
check('empty slot press -> error', r.type === 'result' && r.ok === false, JSON.stringify(r));

// Save round-trip
const pages = cfg.config.pages;
ws.send(JSON.stringify({ type: 'save', pages }));
r = await ws.next();
check('save broadcasts config', r.type === 'config' && r.config.pages.length === pages.length);

ws.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
