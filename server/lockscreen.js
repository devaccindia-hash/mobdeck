// Talks to the optional lock-screen helper (server/lockscreen/MobDeckLock.cs, installed as the
// Windows service "MobDeckLock"). While the PC is locked, Windows ignores normal simulated input,
// so mouse and keys are sent to the helper instead. Without the service this does nothing.
import net from 'node:net';

const PIPE = '\\\\.\\pipe\\mobdeck-lock';
let sock = null;
let ready = false;
let locked = false;
let announced = false;

export function startLockClient(token) {
  if (process.platform !== 'win32') return;
  const connect = () => {
    const s = net.connect(PIPE);
    let buf = '';
    let poll = null;
    s.on('connect', () => {
      sock = s;
      ready = true;
      s.write(token + '\n');
      if (!announced) { console.log('  🔒 Lock-screen helper connected: the phone also works while the PC is locked'); announced = true; }
      poll = setInterval(() => s.write('?\n'), 800);
      poll.unref();
    });
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === 'locked' || line === 'unlocked') {
          const now = line === 'locked';
          if (now !== locked) console.log(now ? '  🔒 PC locked: input goes to the lock screen' : '  🔓 PC unlocked');
          locked = now;
        }
      }
    });
    const retry = () => {
      clearInterval(poll);
      if (sock === s) { sock = null; ready = false; locked = false; }
      setTimeout(connect, 5000).unref();
    };
    s.on('error', () => {}); // no service installed, or it's restarting: try again later
    s.on('close', retry);
  };
  connect();
}

/** True while the PC is locked and the helper can reach the lock screen. */
export const lockActive = () => ready && locked;

export function lockSend(line) {
  if (ready && sock) sock.write(line + '\n');
}
