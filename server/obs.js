// Minimal obs-websocket v5 client (built into OBS 28+).
import crypto from 'node:crypto';
import { WebSocket } from 'ws';

const sha256b64 = (s) => crypto.createHash('sha256').update(s).digest('base64');

const OPS = {
  scene: (name) => ['SetCurrentProgramScene', { sceneName: required(name, 'scene name') }],
  record: () => ['ToggleRecord'],
  pauseRecord: () => ['ToggleRecordPause'],
  stream: () => ['ToggleStream'],
  mute: (name) => ['ToggleInputMute', { inputName: required(name, 'source name') }],
  virtualcam: () => ['ToggleVirtualCam'],
  replay: () => ['SaveReplayBuffer'],
};

function required(v, what) {
  if (!v || !String(v).trim()) throw new Error(`OBS action needs a ${what}`);
  return String(v).trim();
}

export const OBS_OPS = Object.keys(OPS);

export class ObsClient {
  constructor(getOptions) {
    this.getOptions = getOptions;
    this.ws = null;
    this.identified = false;
    this.connecting = null;
    this.pending = new Map();
    this.nextId = 1;
  }

  async run(op, name) {
    const build = OPS[op];
    if (!build) throw new Error(`Unknown OBS action "${op}"`);
    const [type, data] = build(name);
    return this.request(type, data);
  }

  async request(requestType, requestData) {
    await this.ensureConnected();
    const requestId = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('OBS did not respond'));
      }, 5000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }

  ensureConnected() {
    if (this.ws && this.identified) return Promise.resolve();
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  connect() {
    const { host = '127.0.0.1', port = 4455, password = '' } = this.getOptions() || {};
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${host}:${port}`, 'obswebsocket.json');
      const fail = (msg) => { clearTimeout(timer); reject(new Error(msg)); };
      const timer = setTimeout(() => { ws.terminate(); fail('Timed out connecting to OBS'); }, 4000);

      ws.on('error', () => fail(`OBS not reachable at ${host}:${port}. Is OBS open with Tools > WebSocket Server Settings enabled?`));
      ws.on('close', (code, reason) => {
        if (this.ws === ws) { this.ws = null; this.identified = false; }
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('OBS connection closed')); }
        this.pending.clear();
        fail(code === 4009 ? 'OBS WebSocket password is wrong (set obs.password in config.json)'
          : `OBS closed the connection (${code}${reason?.length ? ' ' + reason : ''})`);
      });
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (msg.op === 0) { // Hello
          const d = { rpcVersion: 1, eventSubscriptions: 0 };
          const auth = msg.d.authentication;
          if (auth) {
            if (!password) { ws.close(); return fail('OBS requires a password. Set obs.password in config.json'); }
            d.authentication = sha256b64(sha256b64(password + auth.salt) + auth.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d }));
        } else if (msg.op === 2) { // Identified
          clearTimeout(timer);
          this.ws = ws;
          this.identified = true;
          resolve();
        } else if (msg.op === 7) { // RequestResponse
          const p = this.pending.get(msg.d.requestId);
          if (!p) return;
          this.pending.delete(msg.d.requestId);
          clearTimeout(p.timer);
          const st = msg.d.requestStatus;
          if (st.result) p.resolve(msg.d.responseData);
          else p.reject(new Error(`OBS: ${st.comment || 'request failed (code ' + st.code + ')'}`));
        }
      });
    });
  }

  close() { this.ws?.close(); }
}
