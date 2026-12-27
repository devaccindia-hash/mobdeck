// PC system controls (brightness, Wi-Fi, Bluetooth, airplane mode, night light, mobile hotspot),
// through the long-running helper server/system.ps1. One request at a time, answered in order.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'system.ps1');
export const SETTINGS = ['brightness', 'wifi', 'bluetooth', 'airplane', 'nightlight', 'hotspot', 'power'];
const MODES = new Set(['toggle', 'on', 'off', 'up', 'down', 'sleep', 'restart', 'shutdown', 'cancel']);

let helper = null;
let lastState = null;

function start() {
  const proc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { windowsHide: true });
  const h = { proc, queue: [], buf: '', ready: false };
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    h.buf += d;
    let i;
    while ((i = h.buf.indexOf('\n')) >= 0) {
      const line = h.buf.slice(0, i).trim();
      h.buf = h.buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      const msg = JSON.parse(line);
      if (msg.ready) { h.ready = true; continue; }
      const p = h.queue.shift();
      if (!p) continue;
      clearTimeout(p.timer);
      if (msg.state) lastState = msg.state;
      msg.ok ? p.resolve(msg) : p.reject(new Error(msg.error || 'Failed'));
    }
  });
  proc.stderr.on('data', () => {});
  proc.on('exit', () => {
    for (const p of h.queue) { clearTimeout(p.timer); p.reject(new Error('System helper stopped')); }
    if (helper === h) helper = null;
  });
  return h;
}

function request(line) {
  if (process.platform !== 'win32') return Promise.reject(new Error('System controls need Windows'));
  if (!helper) helper = start();
  const h = helper;
  return new Promise((resolve, reject) => {
    const p = { resolve, reject };
    p.timer = setTimeout(() => { h.proc.kill(); reject(new Error('Windows took too long to answer')); }, 30000);
    h.queue.push(p);
    h.proc.stdin.write(line + '\n');
  });
}

/** Changes a setting. Resolves with a short message for the phone, e.g. "Wi-Fi off". */
export async function systemAction(setting, mode = 'toggle') {
  if (!SETTINGS.includes(setting)) throw new Error(`Unknown setting "${setting}"`);
  if (!MODES.has(mode) && !/^\d{1,3}$/.test(mode)) throw new Error(`Unknown mode "${mode}"`);
  if (setting === 'power' && !['sleep', 'restart', 'shutdown', 'cancel'].includes(mode)) throw new Error('Choose sleep, restart or shut down');
  const res = await request(`${setting} ${mode}`);
  return res.message || '';
}

/** Current state of every setting (null = not available on this PC). */
export async function systemStatus() {
  const res = await request('status');
  return res.state;
}

export const lastSystemState = () => lastState;
