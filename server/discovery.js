// Wi-Fi discovery: every 2 seconds the PC broadcasts "MOBDECK <port> <id>" on UDP 8766 to the
// local network. The phone app listens for it, so it can find the PC without a cable or an IP address.
// <id> is a short hash of the pairing token. The app only connects to the PC it was paired with,
// and the token itself is never broadcast.
import dgram from 'node:dgram';
import os from 'node:os';
import crypto from 'node:crypto';

export const DISCOVERY_PORT = 8766;

/** Broadcast addresses of all real LAN interfaces (e.g. 192.168.1.255). */
function broadcastAddresses() {
  const out = new Set();
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
    }
  }
  return [...out];
}

export function startDiscovery(port, token) {
  const id = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const msg = Buffer.from(`MOBDECK ${port} ${id}`);
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', (e) => console.log(`  (Wi-Fi discovery off: ${e.message})`));
  sock.bind(() => {
    sock.setBroadcast(true);
    const beat = () => {
      for (const addr of broadcastAddresses()) sock.send(msg, DISCOVERY_PORT, addr, () => {});
    };
    beat();
    const timer = setInterval(beat, 2000);
    timer.unref();
  });
  sock.unref();
  return id;
}
