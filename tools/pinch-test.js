// Sends real two-finger touch gestures to the MobDeck page on the phone (WebView DevTools over adb,
// forwarded to localhost:9333). adb "input" can only do one finger.
//   node tools/pinch-test.js
// Gestures: spread (zoom in), pinch (zoom out), two fingers moving down (scroll).
import { WebSocket } from 'ws';

const pages = await (await fetch('http://localhost:9333/json')).json();
const page = pages.find((p) => p.type === 'page' && /^http/.test(p.url));
if (!page) throw new Error('MobDeck page not found. Is the app open and devtools forwarded?');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok) => ws.once('open', ok));
let id = 0;
const call = (method, params = {}) => new Promise((ok, fail) => {
  const myId = ++id;
  const onMsg = (d) => {
    const m = JSON.parse(d);
    if (m.id !== myId) return;
    ws.off('message', onMsg);
    m.error ? fail(new Error(m.error.message)) : ok(m.result);
  };
  ws.on('message', onMsg);
  ws.send(JSON.stringify({ id: myId, method, params }));
});
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const evaluate = async (expr) => (await call('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

await evaluate("setMode('pad'); 'ok'");
await sleep(300);
const r = await evaluate("JSON.stringify(document.querySelector('#padSurface').getBoundingClientRect())");
const box = JSON.parse(r);
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

const touch = (type, points) => call('Input.dispatchTouchEvent', {
  type,
  touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 5, radiusY: 5, force: 1 })),
});

async function gesture(name, from, to, steps = 20) {
  await touch('touchStart', from);
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    await touch('touchMove', from.map(([x, y], i) => [x + (to[i][0] - x) * t, y + (to[i][1] - y) * t]));
    await sleep(16);
  }
  await touch('touchEnd', []);
  console.log('done:', name);
  await sleep(600);
}

// 200 px of spread = 4 zoom steps (45 px each)
await gesture('spread (zoom in)', [[cx - 50, cy], [cx + 50, cy]], [[cx - 150, cy], [cx + 150, cy]]);
await gesture('pinch (zoom out)', [[cx - 150, cy], [cx + 150, cy]], [[cx - 50, cy], [cx + 50, cy]]);
await gesture('two fingers down (scroll)', [[cx - 60, cy - 60], [cx + 60, cy - 60]], [[cx - 60, cy + 40], [cx + 60, cy + 40]]);
ws.close();
