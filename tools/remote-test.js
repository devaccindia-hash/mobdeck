// Tests the remote-control features against a running server (run while `npm start` is up):
// - Wi-Fi discovery broadcast is received and carries the right PC id
// - trackpad: mouse move actually moves the Windows cursor (then moves it back)
// - keyboard: a harmless key (shift) is accepted
import fs from 'node:fs';
import path from 'node:path';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = fs.readFileSync(path.join(ROOT, '.token'), 'utf8').trim();
const ID = crypto.createHash('sha256').update(TOKEN).digest('hex').slice(0, 12);
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Discovery beacon
const beacon = await new Promise((resolve) => {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const t = setTimeout(() => { s.close(); resolve(null); }, 5000);
  s.on('message', (m, r) => { clearTimeout(t); s.close(); resolve({ text: String(m), from: r.address }); });
  s.bind(8766);
});
check('discovery beacon received', !!beacon, beacon ? `"${beacon.text}" from ${beacon.from}` : '(none in 5s)');
check('beacon has PC id, not the token', beacon?.text === `MOBDECK 8765 ${ID}` && !beacon.text.includes(TOKEN));

// 2. Mouse move
const cursor = () => execFileSync('powershell.exe', ['-NoProfile', '-Command',
  'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; "$($p.X) $($p.Y)"'])
  .toString().trim().split(' ').map(Number);

const ws = new WebSocket(`ws://localhost:8765/ws?t=${TOKEN}`);
await new Promise((r) => ws.on('open', r));
await new Promise((r) => ws.once('message', r)); // config

const before = cursor();
ws.send(JSON.stringify({ type: 'mouse', op: 'move', dx: 40, dy: 30 }));
await sleep(1500); // first use starts the input helper
const after = cursor();
ws.send(JSON.stringify({ type: 'mouse', op: 'move', dx: -40, dy: -30 })); // put it back
await sleep(400);
const back = cursor();
check('mouse move moves the cursor', after[0] !== before[0] || after[1] !== before[1], `${before} -> ${after}`);
check('mouse moves back the other way', back[0] < after[0] && back[1] < after[1], `-> ${back} (Windows pointer acceleration makes it inexact)`);

// 3. Key press (shift does nothing visible). An error would come back as a toast.
let toast = null;
ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'toast') toast = m; });
ws.send(JSON.stringify({ type: 'key', keys: 'shift' }));
ws.send(JSON.stringify({ type: 'key', keys: 'ctrl+banana' }));
await sleep(800);
check('bad key reports an error', /Unknown key/.test(toast?.error || ''), JSON.stringify(toast));

ws.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
