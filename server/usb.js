// Keeps the USB tunnel (adb reverse) alive: whenever a phone is plugged in, re-create it.
// The tunnel is lost on every unplug, so this checks every few seconds.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

function findAdb() {
  const candidates = [];
  if (process.env.ANDROID_HOME) candidates.push(path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'));
  const local = process.env.LOCALAPPDATA;
  if (local) {
    candidates.push(path.join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
    const winget = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const d of fs.readdirSync(winget)) {
        if (d.startsWith('Google.PlatformTools')) candidates.push(path.join(winget, d, 'platform-tools', 'adb.exe'));
      }
    } catch { /* no winget packages */ }
  }
  return candidates.find((p) => fs.existsSync(p)) || 'adb'; // fall back to PATH
}

const run = (adb, args, timeout = 5000) => new Promise((resolve) => {
  execFile(adb, args, { windowsHide: true, timeout }, (err, stdout) => resolve(err ? null : String(stdout)));
});

const APP_PACKAGE = 'com.mobdeck.app';
export const APK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'android', 'build', 'mobdeck.apk');

// versionCode of the APK we built, read from android/AndroidManifest.xml.
function apkVersion() {
  try {
    const xml = fs.readFileSync(path.join(path.dirname(APK), '..', 'AndroidManifest.xml'), 'utf8');
    return Number((xml.match(/android:versionCode="(\d+)"/) || [])[1] || 0);
  } catch { return 0; }
}

/** The app the PC can give to phones: { code, name } of android/build/mobdeck.apk, or null. */
export function apkInfo() {
  if (!fs.existsSync(APK)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(path.dirname(APK), 'version.json'), 'utf8'));
    return { code: Number(v.code) || 0, name: String(v.name || '') };
  } catch {
    return { code: apkVersion(), name: '' };
  }
}

// Opens the deck on the phone. The MobDeck Android app (android/) is fullscreen and locked to
// landscape by itself. If it isn't on the phone yet, it's installed from android/build/mobdeck.apk.
async function openOnPhone(adb, serial, url) {
  const sh = (...args) => run(adb, ['-s', serial, 'shell', ...args]);
  await sh('input', 'keyevent', 'KEYCODE_WAKEUP');

  const info = (await sh('dumpsys', 'package', APP_PACKAGE)) || '';
  const phoneVersion = Number((info.match(/versionCode=(\d+)/) || [])[1] || 0);
  let installed = phoneVersion > 0;
  if (fs.existsSync(APK) && phoneVersion < apkVersion()) {
    console.log(`     ${installed ? 'Updating' : 'Installing'} the MobDeck app on the phone…`);
    const ok = (await run(adb, ['-s', serial, 'install', '-r', APK], 90000)) !== null;
    if (!ok) console.log('     Install failed. If the phone asked "Install via USB?", allow it and replug.');
    installed = installed || ok;
  }

  if (installed) {
    await sh('am', 'start', '-n', `${APP_PACKAGE}/.MainActivity`, '--es', 'url', `'${url}'`);
    console.log('     Opened the MobDeck app (fullscreen, landscape)');
  } else {
    await sh('am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url}'`,
      '-p', 'com.android.chrome', '--es', 'com.android.browser.application_id', 'mobdeck');
    console.log('     Opened in Chrome (build the app with tools/build-apk.ps1 for fullscreen)');
  }
}

export function startUsbTunnel(port, token) {
  const adb = findAdb();
  const linked = new Set(); // serials that already have the tunnel
  let warned = false;

  const tick = async () => {
    const out = await run(adb, ['devices']);
    if (out === null) {
      if (!warned) { console.log('  (USB auto-connect off: adb not found. Install with: winget install Google.PlatformTools)'); warned = true; }
      return;
    }
    const devices = out.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
    for (const s of [...linked]) if (!devices.includes(s)) { linked.delete(s); console.log(`  🔌 USB phone unplugged (${s})`); }
    for (const serial of devices) {
      const isNew = !linked.has(serial);
      const list = await run(adb, ['-s', serial, 'reverse', '--list']);
      let ok = list?.includes(`tcp:${port} tcp:${port}`);
      if (!ok) ok = (await run(adb, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`])) !== null;
      if (!ok) continue;
      linked.add(serial);
      if (isNew) {
        console.log(`  🔌 USB phone connected (${serial}). Opening MobDeck on it…`);
        await openOnPhone(adb, serial, `http://localhost:${port}/?t=${token}`);
      }
    }
  };

  tick();
  const timer = setInterval(tick, 3000);
  timer.unref();
  return () => clearInterval(timer);
}
