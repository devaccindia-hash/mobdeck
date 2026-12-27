// Executes button actions on Windows.
import { spawn, exec, execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockActive, lockSend } from './lockscreen.js';
import { systemAction } from './system.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- key names
const VK = {
  ctrl: 0x11, shift: 0x10, alt: 0x12, win: 0x5B,
  enter: 0x0D, esc: 0x1B, tab: 0x09, space: 0x20, backspace: 0x08,
  delete: 0x2E, insert: 0x2D, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  printscreen: 0x2C, capslock: 0x14, numlock: 0x90, scrolllock: 0x91, pause: 0x13, menu: 0x5D,
  volup: 0xAF, voldown: 0xAE, mute: 0xAD, playpause: 0xB3, next: 0xB0, prev: 0xB1, stop: 0xB2,
  multiply: 0x6A, add: 0x6B, subtract: 0x6D, decimal: 0x6E, divide: 0x6F,
  ';': 0xBA, '=': 0xBB, ',': 0xBC, '-': 0xBD, '.': 0xBE, '/': 0xBF, '`': 0xC0,
  '[': 0xDB, '\\': 0xDC, ']': 0xDD, "'": 0xDE,
};
for (let c = 65; c <= 90; c++) VK[String.fromCharCode(c + 32)] = c;
for (let d = 0; d <= 9; d++) { VK[String(d)] = 0x30 + d; VK['num' + d] = 0x60 + d; }
for (let f = 1; f <= 24; f++) VK['f' + f] = 0x6F + f;

const ALIASES = {
  control: 'ctrl', ctl: 'ctrl', cmd: 'win', meta: 'win', super: 'win', windows: 'win', option: 'alt',
  return: 'enter', escape: 'esc', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown',
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  prtsc: 'printscreen', print: 'printscreen', apps: 'menu',
  volumeup: 'volup', volumedown: 'voldown', volumemute: 'mute',
  play: 'playpause', nexttrack: 'next', prevtrack: 'prev', previous: 'prev',
  plus: '=', minus: '-', comma: ',', period: '.', slash: '/', backslash: '\\',
  semicolon: ';', quote: "'", backquote: '`', equals: '=',
};
const MODIFIERS = new Set([0x11, 0x10, 0x12, 0x5B]);

export const MEDIA_KEYS = ['playpause', 'next', 'prev', 'stop', 'volup', 'voldown', 'mute'];

export function parseCombo(str) {
  const parts = String(str || '').toLowerCase().replace(/\+\+$/, '+plus').split('+')
    .map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Hotkey is empty');
  const vks = parts.map((p) => {
    const vk = VK[ALIASES[p] ?? p];
    if (vk === undefined) throw new Error(`Unknown key "${p}"`);
    return vk;
  });
  // Press modifiers first, then the other keys, keeping their order.
  return [...vks.filter((v) => MODIFIERS.has(v)), ...vks.filter((v) => !MODIFIERS.has(v))];
}

// ------------------------------------------------------- input helper (PS)
let helper = null;

function startHelper() {
  const proc = spawn('powershell.exe',
    ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'input.ps1')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const h = { proc, pending: [], buf: '' };

  const failAll = (msg) => {
    for (const p of h.pending) { clearTimeout(p.timer); p.reject(new Error(msg)); }
    h.pending = [];
    if (helper === h) helper = null;
  };

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    h.buf += chunk;
    let i;
    while ((i = h.buf.indexOf('\n')) >= 0) {
      const line = h.buf.slice(0, i).trim();
      h.buf = h.buf.slice(i + 1);
      if (!line || line === 'ready') continue;
      const p = h.pending.shift();
      if (!p) continue;
      clearTimeout(p.timer);
      if (line === 'ok') p.resolve();
      else p.reject(new Error(line.replace(/^err\s*/, '')));
    }
  });
  proc.stderr.on('data', (d) => console.error('[input-helper]', String(d).trim()));
  proc.on('error', (e) => failAll(`Input helper failed: ${e.message}`));
  proc.on('exit', () => failAll('Input helper stopped'));
  return h;
}

// Only ASCII is sent over the pipe, so the console code page cannot corrupt text.
const asciiJson = (obj) => JSON.stringify(obj)
  .replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function sendInput(msg) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Keyboard actions need Windows'));
  // PC locked: Windows ignores normal input, so it goes through the lock-screen helper (if installed).
  if (lockActive()) {
    if (msg.op === 'combo') lockSend('k ' + msg.vks.join(','));
    else if (msg.op === 'text') lockSend('t ' + Buffer.from(String(msg.text), 'utf8').toString('base64'));
    return Promise.resolve('Sent to the lock screen');
  }
  if (!helper) helper = startHelper();
  const h = helper;
  return new Promise((resolve, reject) => {
    const p = { resolve, reject };
    p.timer = setTimeout(() => {
      // If the helper hangs, replies would get out of order. Restart it.
      h.proc.kill();
      reject(new Error('Input helper timed out'));
    }, 15000);
    h.pending.push(p);
    h.proc.stdin.write(asciiJson(msg) + '\n');
  });
}

// ------------------------------------------------------- remote control
const clampInt = (v, lim) => Math.max(-lim, Math.min(lim, Math.trunc(Number(v) || 0)));
const BUTTONS = new Set(['left', 'right', 'middle']);
const BUTTON_ACTIONS = new Set(['down', 'up', 'click']);

/** Mouse events from the trackpad. Fire-and-forget: no reply, so they stay fast. */
export function mouse(msg) {
  if (process.platform !== 'win32') return;
  let line;
  switch (msg.op) {
    case 'move': line = `m ${clampInt(msg.dx, 2000)} ${clampInt(msg.dy, 2000)}`; break;
    case 'scroll': line = `w ${clampInt(msg.delta, 2400)}`; break;
    case 'hscroll': line = `h ${clampInt(msg.delta, 2400)}`; break;
    case 'zoom': line = `z ${clampInt(msg.steps, 10)}`; if (line === 'z 0') return; break;
    case 'button':
      if (!BUTTONS.has(msg.button) || !BUTTON_ACTIONS.has(msg.action)) return;
      line = `b ${msg.button} ${msg.action}`;
      break;
    default: return;
  }
  if (lockActive()) { lockSend(line); return; } // PC locked: via the lock-screen helper
  if (!helper) helper = startHelper();
  helper.proc.stdin.write(line + '\n');
}

/** A key or combo from the remote keyboard, e.g. "enter", "ctrl+c". */
export const pressKeys = (keys) => sendInput({ op: 'combo', vks: parseCombo(keys) });

/** Text typed on the phone keyboard. */
export const typeText = (text) => sendInput({ op: 'text', text: String(text).slice(0, 2000) });

export function warmUp() {
  if (process.platform === 'win32' && !helper) helper = startHelper();
}

export function shutdown() {
  helper?.proc.kill();
  helper = null;
}

// ------------------------------------------------------------ other actions
function launch(target, args) {
  target = String(target || '').trim();
  if (!target) return Promise.reject(new Error('Nothing to launch'));
  if (target.includes('"')) return Promise.reject(new Error('Target must not contain quotes'));
  const cmdline = `start "" "${target}"${args ? ' ' + args : ''}`;
  return new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdline}"`],
      { windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Could not open "${target}"`))));
  });
}

function runCommand(cmd, shell) {
  cmd = String(cmd || '').trim();
  if (!cmd) return Promise.reject(new Error('Command is empty'));
  const opts = { windowsHide: true, cwd: os.homedir(), maxBuffer: 10 * 1024 * 1024 };
  const finished = new Promise((resolve, reject) => {
    const done = (err, stdout, stderr) => {
      const out = String(stdout || '').trim();
      if (err) reject(new Error((String(stderr || '').trim() || out || err.message).slice(0, 300)));
      else resolve(out.slice(0, 300));
    };
    if (shell === 'powershell') {
      execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], opts, done);
    } else {
      exec(cmd, opts, done);
    }
  });
  // Long-running commands (e.g. starting an app) are left running and reported as started.
  const stillRunning = new Promise((resolve) => setTimeout(() => resolve('Started (still running)'), 8000).unref());
  return Promise.race([finished, stillRunning]);
}

// ------------------------------------------------------------------ dispatch
/** Runs an action. Resolves with an optional message to show on the phone. */
export async function runAction(action, { obs }) {
  switch (action?.type) {
    case 'hotkey':
      await sendInput({ op: 'combo', vks: parseCombo(action.keys) });
      return '';
    case 'media': {
      if (!MEDIA_KEYS.includes(action.key)) throw new Error(`Unknown media key "${action.key}"`);
      await sendInput({ op: 'combo', vks: [VK[action.key]] });
      return '';
    }
    case 'text':
      if (!action.text) throw new Error('No text to type');
      await sendInput({ op: 'text', text: action.text });
      return '';
    case 'launch':
      await launch(action.target, action.args);
      return '';
    case 'command':
      return runCommand(action.cmd, action.shell);
    case 'obs':
      await obs.run(action.op, action.name);
      return '';
    case 'system':
      return systemAction(action.setting, action.mode || 'toggle');
    default:
      throw new Error(`Unsupported action "${action?.type}"`);
  }
}
