// Loads, validates and saves config.json.
import fs from 'node:fs';
import path from 'node:path';

const ACTION_FIELDS = {
  hotkey: ['keys'],
  media: ['key'],
  text: ['text'],
  launch: ['target', 'args'],
  command: ['cmd', 'shell'],
  obs: ['op', 'name'],
  system: ['setting', 'mode'],
  page: ['page'],
};

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v, min, max, def) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

export function cleanAction(a) {
  if (!a || typeof a !== 'object' || !ACTION_FIELDS[a.type]) return null;
  const out = { type: a.type };
  for (const f of ACTION_FIELDS[a.type]) {
    const v = str(a[f], 4000);
    if (v) out[f] = v;
  }
  return out;
}

function cleanButton(b) {
  if (!b || typeof b !== 'object') return null;
  return {
    label: str(b.label, 40),
    icon: str(b.icon, 64),
    color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#e5e5e5',
    fill: b.fill === true,
    action: cleanAction(b.action),
  };
}

/** Validates the pages array (from disk or from a phone) and returns a clean copy. */
export function cleanPages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('At least one page is required');
  const seen = new Set();
  return pages.slice(0, 50).map((p, i) => {
    let id = str(p?.id, 64).replace(/[^\w-]/g, '') || `page-${i}`;
    while (seen.has(id)) id += '_';
    seen.add(id);
    const rows = int(p?.rows, 1, 8, 3);
    const cols = int(p?.cols, 1, 10, 5);
    const src = Array.isArray(p?.buttons) ? p.buttons : [];
    const buttons = Array.from({ length: rows * cols }, (_, k) => cleanButton(src[k]));
    return { id, name: str(p?.name, 40) || `Page ${i + 1}`, rows, cols, buttons };
  });
}

/** Look of the phone: wallpaper and where it shows. */
export function cleanDisplay(d) {
  d = d && typeof d === 'object' ? d : {};
  const w = d.wallpaper && typeof d.wallpaper === 'object' ? d.wallpaper : null;
  return {
    wallpaper: w && ['jpg', 'png', 'webp'].includes(w.ext) ? { ext: w.ext, v: int(w.v, 0, Number.MAX_SAFE_INTEGER, 0) } : null,
    onClock: d.onClock !== false,
    onDeck: d.onDeck === true,
    darken: int(d.darken, 0, 90, 45), // percent of black over the image
  };
}

export function createConfigStore(root) {
  const file = path.join(root, 'config.json');
  const defaults = path.join(root, 'server', 'default-config.json');
  if (!fs.existsSync(file)) fs.copyFileSync(defaults, file);

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const config = {
    port: int(raw.port, 1, 65535, 8765),
    obs: { host: '127.0.0.1', port: 4455, password: '', ...(raw.obs || {}) },
    pages: cleanPages(raw.pages),
    display: cleanDisplay(raw.display),
  };

  const write = () => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
    fs.renameSync(tmp, file);
  };

  return {
    config,
    file,
    savePages(pages) {
      config.pages = cleanPages(pages);
      write();
      return config.pages;
    },
    saveDisplay(display) {
      config.display = cleanDisplay(display);
      write();
      return config.display;
    },
  };
}
