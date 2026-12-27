// MobDeck server: serves the phone web app and runs button actions on this PC.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import qrcode from 'qrcode-terminal';
import { createConfigStore, cleanAction, cleanDisplay } from './config.js';
import { runAction, warmUp, shutdown, mouse, pressKeys, typeText } from './actions.js';
import { ObsClient } from './obs.js';
import { startUsbTunnel, apkInfo, APK } from './usb.js';
import { startDiscovery } from './discovery.js';
import { startLockClient } from './lockscreen.js';
import { systemStatus, lastSystemState } from './system.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');

// Version of the phone screen (hash of public/). Sent to phones on connect and on "Check for
// updates": a phone showing an older version reloads itself, so updates reach it over the air.
const screenBuild = () => {
  const h = crypto.createHash('sha256');
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else h.update(name).update(fs.readFileSync(p));
    }
  };
  walk(PUBLIC);
  return h.digest('hex').slice(0, 12);
};
let BUILD = screenBuild();
const store = createConfigStore(ROOT);
const PORT = Number(process.env.PORT) || store.config.port;
const obs = new ObsClient(() => store.config.obs);

// ------------------------------------------------------------------ token
const TOKEN_FILE = path.join(ROOT, '.token');
let TOKEN = process.env.MOBDECK_TOKEN;
if (!TOKEN) {
  TOKEN = fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '';
  if (!TOKEN) {
    TOKEN = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(TOKEN_FILE, TOKEN);
  }
}
const tokenOk = (t) => {
  const a = Buffer.from(String(t || '')), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ----------------------------------------------------------- static files
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Lucide icon set (ISC license), served straight from node_modules.
const LUCIDE = path.join(ROOT, 'node_modules', 'lucide-static');
const VENDOR = {
  '/vendor/lucide.svg': path.join(LUCIDE, 'sprite.svg'),
  '/vendor/lucide-tags.json': path.join(LUCIDE, 'tags.json'),
};

const server = http.createServer((req, res) => {
  const isWallpaperUpload = req.method === 'POST' && req.url.startsWith('/wallpaper?');
  if (req.method !== 'GET' && req.method !== 'HEAD' && !isWallpaperUpload) { res.writeHead(405).end(); return; }
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (urlPath === '/') urlPath = '/index.html';
  // Wallpaper (a personal photo, so the token is required). GET shows it, POST replaces it.
  if (urlPath === '/wallpaper') {
    if (!tokenOk(new URL(req.url, 'http://x').searchParams.get('t'))) { res.writeHead(403).end(); return; }
    if (req.method === 'POST') { receiveWallpaper(req, res); return; }
    const w = store.config.display.wallpaper;
    if (!w) { res.writeHead(404).end(); return; }
    fs.readFile(path.join(ROOT, `wallpaper.${w.ext}`), (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      const type = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[w.ext];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
    return;
  }
  // Over-the-air app update: the Android app downloads the new version from here (token required).
  if (urlPath === '/app/mobdeck.apk') {
    if (!tokenOk(new URL(req.url, 'http://x').searchParams.get('t'))) { res.writeHead(403).end(); return; }
    fs.stat(APK, (err, st) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(APK).pipe(res);
      console.log('  ⬇ Sending app update to the phone');
    });
    return;
  }
  let file = VENDOR[urlPath];
  if (!file) {
    file = path.normalize(path.join(PUBLIC, urlPath));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403).end(); return; }
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

// Saves an uploaded wallpaper. Only real JPEG / PNG / WebP images (checked by their first bytes), max 12 MB.
function receiveWallpaper(req, res) {
  const MAX = 12 * 1024 * 1024;
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX) { res.writeHead(413).end('Image too large'); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    if (res.headersSent) return;
    const buf = Buffer.concat(chunks);
    const ext = buf.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg'
      : buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
      : buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null;
    if (!ext) { res.writeHead(415).end('Not a JPEG, PNG or WebP image'); return; }
    for (const e of ['jpg', 'png', 'webp']) fs.rmSync(path.join(ROOT, `wallpaper.${e}`), { force: true });
    fs.writeFileSync(path.join(ROOT, `wallpaper.${ext}`), buf);
    store.saveDisplay({ ...store.config.display, wallpaper: { ext, v: Date.now() } });
    console.log(`  🖼  New wallpaper (${Math.round(buf.length / 1024)} KB)`);
    broadcast({ type: 'config', config: publicConfig() });
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
  });
}

// -------------------------------------------------------------- websocket
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024 });
const send = (sock, msg) => sock.readyState === 1 && sock.send(JSON.stringify(msg));
const broadcast = (msg) => wss.clients.forEach((c) => send(c, msg));
const publicConfig = () => ({ pages: store.config.pages, display: store.config.display });

wss.on('connection', (sock, req) => {
  const t = new URL(req.url, 'http://x').searchParams.get('t');
  const who = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  if (!tokenOk(t)) {
    console.log(`  ✗ Rejected ${who} (wrong token)`);
    sock.close(4001, 'bad token');
    return;
  }
  console.log(`  ✓ Device connected: ${who}  (${wss.clients.size} online)`);
  sock.isAlive = true;
  sock.on('pong', () => { sock.isAlive = true; });
  sock.on('close', () => console.log(`  - Device disconnected: ${who}`));
  // "pc": shown on the phone's Connection screen.
  const pc = { name: os.hostname(), port: PORT, addresses: lanAddresses().map((a) => a.address) };
  send(sock, { type: 'config', config: publicConfig(), pc, build: BUILD, app: apkInfo() });

  sock.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // Remote control: trackpad and keyboard.
    if (msg.type === 'mouse') { mouse(msg); return; }
    if (msg.type === 'hello') {
      const app = msg.app ? `, app ${String(msg.app).slice(0, 20)}` : '';
      console.log(`  ↻ ${who}: screen ${msg.build === BUILD ? 'up to date' : 'outdated'} (${String(msg.build).slice(0, 12)})${app}`);
      return;
    }
    if (msg.type === 'checkUpdate') {
      BUILD = screenBuild(); // picks up screen changes made since the PC started, no restart needed
      send(sock, { type: 'updateInfo', build: BUILD, app: apkInfo() });
      return;
    }
    if (msg.type === 'key' || msg.type === 'type') {
      try {
        if (msg.type === 'key') await pressKeys(msg.keys);
        else await typeText(msg.text);
      } catch (e) {
        send(sock, { type: 'toast', error: e.message });
      }
      return;
    }

    if (msg.type === 'press') {
      const page = store.config.pages.find((p) => p.id === msg.page);
      const btn = page?.buttons[msg.index];
      if (!btn?.action) { send(sock, { type: 'result', id: msg.id, ok: false, error: 'Button has no action' }); return; }
      const label = btn.label || btn.icon || btn.action.type;
      try {
        const message = await runAction(btn.action, { obs });
        console.log(`  ▶ ${label}${message ? `  (${message})` : ''}`);
        send(sock, { type: 'result', id: msg.id, ok: true, message });
        if (btn.action.type === 'system') broadcast({ type: 'systemState', state: lastSystemState() });
      } catch (e) {
        console.log(`  ▶ ${label}  ✗ ${e.message}`);
        send(sock, { type: 'result', id: msg.id, ok: false, error: e.message });
      }
    } else if (msg.type === 'systemStatus') {
      // The phone shows which system buttons are on (Wi-Fi, Bluetooth...) and the brightness.
      systemStatus().then((state) => send(sock, { type: 'systemState', state })).catch(() => {});
    } else if (msg.type === 'display') {
      // Wallpaper options from Settings. Removing the wallpaper also deletes the file.
      const next = cleanDisplay({ ...msg.display, wallpaper: msg.display?.removeWallpaper ? null : store.config.display.wallpaper });
      if (!next.wallpaper) for (const e of ['jpg', 'png', 'webp']) fs.rmSync(path.join(ROOT, `wallpaper.${e}`), { force: true });
      store.saveDisplay(next);
      broadcast({ type: 'config', config: publicConfig() });
    } else if (msg.type === 'save') {
      try {
        store.savePages(msg.pages);
        console.log('  💾 Layout saved from phone');
        broadcast({ type: 'config', config: publicConfig() });
      } catch (e) {
        send(sock, { type: 'toast', error: `Save failed: ${e.message}` });
      }
    } else if (msg.type === 'test') {
      // "Test" button in the editor: run an action that isn't saved yet.
      const action = cleanAction(msg.action);
      try {
        if (!action || action.type === 'page') throw new Error('Nothing to test');
        const message = await runAction(action, { obs });
        console.log(`  ▶ (test) ${action.type}`);
        if (action.type === 'system') broadcast({ type: 'systemState', state: lastSystemState() });
        send(sock, { type: 'toast', message: message || 'Test OK' });
      } catch (e) {
        send(sock, { type: 'toast', error: e.message });
      }
    }
  });
});

const heartbeat = setInterval(() => {
  for (const sock of wss.clients) {
    if (!sock.isAlive) { sock.terminate(); continue; }
    sock.isAlive = false;
    sock.ping();
  }
}, 30000);

// ---------------------------------------------------------------- startup
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (/^192\.168\./.test(a.address)) score += 3;
      else if (/^10\./.test(a.address)) score += 2;
      if (/wi-?fi|wlan|wireless|ethernet/i.test(name)) score += 2;
      if (/vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier/i.test(name)) score -= 5;
      out.push({ name, address: a.address, score });
    }
  }
  return out.sort((x, y) => y.score - x.score);
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\nPort ${PORT} is already in use. Is MobDeck already running? Or set another port in config.json.`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, () => {
  const addrs = lanAddresses();
  const url = (host) => `http://${host}:${PORT}/?t=${TOKEN}`;
  console.log('\n  ╔══════════════════════════════╗');
  console.log('  ║   MobDeck is running 🎛️       ║');
  console.log('  ╚══════════════════════════════╝\n');
  if (addrs.length) {
    console.log('  Wi-Fi: scan this QR code with your phone (same network):\n');
    qrcode.generate(url(addrs[0].address), { small: true }, (q) => console.log(q.replace(/^/gm, '  ')));
    console.log(`  ${url(addrs[0].address)}   (${addrs[0].name})`);
    for (const a of addrs.slice(1)) console.log(`  ${url(a.address)}   (${a.name})`);
  }
  console.log('\n  USB:   just plug in the phone (USB debugging on), then open on it:');
  console.log(`  ${url('localhost')}`);
  console.log(`\n  Config: ${store.file}`);
  console.log('  Press Ctrl+C to stop.\n');
  warmUp();
  if (!process.env.MOBDECK_NO_USB) startUsbTunnel(PORT, TOKEN); // MOBDECK_NO_USB=1: Wi-Fi only (testing)
  startDiscovery(PORT, TOKEN);
  startLockClient(TOKEN);

  // Over-the-air push: when the phone screens (public/) change, tell connected phones right away.
  // They see the new version number and reload themselves. No restart, no tap needed.
  let pushTimer = null;
  try {
    fs.watch(PUBLIC, { recursive: true }, () => {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        const next = screenBuild();
        if (next === BUILD) return;
        BUILD = next;
        console.log(`  ⇪ New phone screen version ${BUILD}: updating connected phones`);
        broadcast({ type: 'updateInfo', build: BUILD, app: apkInfo() });
      }, 800);
    });
  } catch (e) {
    console.log(`  (screen auto-update off: ${e.message})`);
  }
});

const stop = () => {
  clearInterval(heartbeat);
  shutdown();
  obs.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
