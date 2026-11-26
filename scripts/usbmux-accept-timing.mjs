// DV1: measure the phone's accept policy over usbmux. Polls a usbmux Connect to the port every --every ms (default 100) and
// prints an epoch-ms timestamp for each state change between "rejected" (socket closed by the phone within ~150 ms) and
// "accepted" (still open after 150 ms). Run it while the Mac app is connected, then kill the Mac app and compare the
// timestamps (`date +%s%3N` is not on macOS; use `python3 -c 'import time;print(int(time.time()*1000))'`).
// Stops after the first acceptance (and closes that socket) or after --max seconds.
import console from 'node:console';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { register } from 'tsx/esm/api';

register();
const { UsbmuxClient } = await import('../apps/desktop/src/utility/capture/usbmux.ts');
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg('port', '47800'));
const every = Number(arg('every', '100'));
const max = Number(arg('max', '30')) * 1000;
const client = new UsbmuxClient();
const [dev] = await client.listDevices();
const t0 = Date.now();
let last = '';
while (Date.now() - t0 < max) {
  let state;
  try {
    const s = await client.connect(dev.deviceId, port);
    state = await new Promise((resolve) => {
      let closed = false;
      s.on('close', () => (closed = true));
      s.on('error', () => (closed = true));
      s.resume();
      setTimeout(() => {
        resolve(closed ? 'rejected' : 'accepted');
        if (!closed) setTimeout(() => s.destroy(), 100);
      }, 150);
    });
  } catch (e) {
    state = `connect-error(${e.message})`;
  }
  if (state !== last) console.log(`${Date.now()} ${state}`);
  last = state;
  if (state === 'accepted') break;
  await new Promise((r) => setTimeout(r, every));
}
console.log(`${Date.now()} done last=${last}`);
