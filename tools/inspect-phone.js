// Runs JavaScript inside the MobDeck app's WebView on the phone, through Chrome DevTools Protocol.
// Usage: adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>
//        node tools/inspect-phone.js "<js expression>"
import { WebSocket } from 'ws';

const expr = process.argv[2] || 'document.title';
const targets = await (await fetch('http://localhost:9333/json')).json();
const page = targets.find((t) => t.type === 'page' && /^http/.test(t.url)) || targets[0];
if (!page) { console.error('No inspectable page'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.id !== 1) return;
  const r = m.result?.result;
  console.log(m.result?.exceptionDetails ? 'EXCEPTION: ' + JSON.stringify(m.result.exceptionDetails.exception?.description) : JSON.stringify(r?.value ?? r, null, 2));
  ws.close();
});
