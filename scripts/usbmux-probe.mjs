// On-device probe for the phone's TCP listener over usbmux (DV1). No device ids in the repo.
//
//   node scripts/usbmux-probe.mjs [--port 47800] [--ping-ms 500] [--seconds 6] [--start] [--label name]
//
// Opens one usbmux Connect to the single USB device, optionally sends `start`, pings every --ping-ms, and prints
// timestamped events: connect result, bytes/messages received (kinds only), and when the phone closes the socket.
// Exit 0 if the connection stayed up for the whole window, 2 if the phone closed it (= rejected), 1 on connect error.
// Used to check the accept policy (a second client is rejected while a live Mac client exists).
import console from 'node:console';
import process from 'node:process';
import { setTimeout, setInterval, clearInterval } from 'node:timers';
import { register } from 'tsx/esm/api';

register();
const { UsbmuxClient } = await import('../apps/desktop/src/utility/capture/usbmux.ts');
const { encodeControlMessage } = await import('../packages/frame-format/src/control.ts');
const { MessageReader, decodeMessage } = await import('../packages/frame-format/src/index.ts');

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg('port', '47800'));
const pingMs = Number(arg('ping-ms', '500'));
const seconds = Number(arg('seconds', '6'));
const label = arg('label', 'probe');
const t0 = Date.now();
const log = (m) => console.log(`[${label} +${String(Date.now() - t0).padStart(5)}ms] ${m}`);

const client = new UsbmuxClient();
const devices = await client.listDevices();
if (devices.length !== 1) {
  console.error(`expected exactly one USB device, got ${devices.length}`);
  process.exit(1);
}
let sock;
try {
  sock = await client.connect(devices[0].deviceId, port);
} catch (e) {
  log(`connect FAILED: ${e.message}`);
  process.exit(1);
}
log('usbmux Connect OK');
const reader = new MessageReader();
const kinds = {};
let closed = false;
let shownStatus = false;
sock.on('data', (d) => {
  try {
    for (const m of reader.push(d)) {
      kinds[`kind${m.kind}`] = (kinds[`kind${m.kind}`] ?? 0) + 1;
      try {
        const dm = decodeMessage(m);
        if (dm.kind === 'status') {
          const st = dm.status;
          if (!shownStatus) {
            shownStatus = true;
            log(
              `status: ${JSON.stringify({ state: st.state, fps: st.fps, framesSent: st.framesSent, link: st.link, interrupted: st.interrupted, rejectedConnections: st.rejectedConnections })}`,
            );
          }
        }
      } catch {
        /* ignore undecodable */
      }
    }
  } catch {
    /* only counting bytes below */
  }
  kinds.bytes = (kinds.bytes ?? 0) + d.length;
});
sock.on('close', () => {
  closed = true;
  log('socket CLOSED by phone');
});
sock.on('error', (e) => log(`socket error ${e.message}`));
sock.resume();
if (process.argv.includes('--start')) sock.write(encodeControlMessage({ kind: 'start' }));
const timer = setInterval(() => {
  if (!closed) sock.write(encodeControlMessage({ kind: 'ping', t0: Date.now() }));
}, pingMs);
await new Promise((r) => setTimeout(r, seconds * 1000));
clearInterval(timer);
log(`window over; received ${JSON.stringify(kinds)}; closed=${closed}`);
sock.destroy();
process.exit(closed ? 2 : 0);
