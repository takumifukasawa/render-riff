// Manual usbmux smoke: list devices attached over USB via /var/run/usbmuxd (our own client).
//
//   node scripts/usbmux-list.mjs           # list once
//   node scripts/usbmux-list.mjs --watch   # also print attach / detach events (Ctrl+C to stop)
//
// Uses the same client as the capture utility (apps/desktop/src/utility/capture/usbmux.ts).
// Serial numbers are masked in the output.
import console from 'node:console';
import process from 'node:process';
import { register } from 'tsx/esm/api';

register();
const { UsbmuxClient } = await import('../apps/desktop/src/utility/capture/usbmux.ts');

const mask = (s) => (s.length > 8 ? `${s.slice(0, 4)}…${s.slice(-4)}` : '****');
const client = new UsbmuxClient();
const devices = await client.listDevices();
console.log(`[usbmux] ${devices.length} USB device(s)`);
for (const d of devices) {
  console.log(`[usbmux] deviceId=${d.deviceId} serial=${mask(d.serialNumber)} ${d.connectionType}`);
}
if (process.argv.includes('--watch')) {
  await client.listen({
    onAttach: (d) =>
      console.log(`[usbmux] attached deviceId=${d.deviceId} serial=${mask(d.serialNumber)}`),
    onDetach: (id) => console.log(`[usbmux] detached deviceId=${id}`),
    onClose: (e) => {
      console.log(`[usbmux] listen closed ${e ? e.message : ''}`);
      process.exit(1);
    },
  });
}
