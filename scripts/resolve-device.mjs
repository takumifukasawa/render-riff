// Resolve the iPhone (CoreDevice identifier) for the live scripts. No device id is committed to the repo.
//
//   RENDER_RIFF_DEVICE=<id|name> node scripts/resolve-device.mjs   # use this device
//   node scripts/resolve-device.mjs                                # auto-pick the single connected iPhone
//
// Prints the identifier on stdout (exit 0), or a clear message on stderr (exit 1) when the device is
// unknown, there is no connected iPhone, or there is more than one (then set RENDER_RIFF_DEVICE).
// `xcrun devicectl list devices` shows the ids.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export function pickDevice(devices, env = process.env.RENDER_RIFF_DEVICE) {
  if (env) return env; // devicectl accepts an identifier, UDID, serial or name
  const phones = devices.filter(
    (d) =>
      d.hardwareProperties?.deviceType === 'iPhone' &&
      d.connectionProperties?.tunnelState !== 'unavailable',
  );
  if (phones.length === 1) return phones[0].identifier;
  const list = phones.map((d) => `  ${d.identifier}  ${d.deviceProperties?.name ?? ''}`).join('\n');
  throw new Error(
    phones.length === 0
      ? 'no connected iPhone found (connect it by cable, unlock it, trust this Mac), or set RENDER_RIFF_DEVICE=<id|name> (see: xcrun devicectl list devices)'
      : `more than one iPhone is connected; set RENDER_RIFF_DEVICE=<id|name> to choose:\n${list}`,
  );
}

export async function resolveDevice() {
  if (process.env.RENDER_RIFF_DEVICE) return process.env.RENDER_RIFF_DEVICE;
  const dir = await mkdtemp(join(tmpdir(), 'rr-devices-'));
  const file = join(dir, 'devices.json');
  try {
    await new Promise((resolve, reject) =>
      execFile('xcrun', ['devicectl', 'list', 'devices', '--json-output', file], (e, _o, err) =>
        e
          ? reject(new Error(`xcrun devicectl list devices failed: ${err || e.message}`))
          : resolve(),
      ),
    );
    const json = JSON.parse(await readFile(file, 'utf8'));
    return pickDevice(json.result?.devices ?? []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(await resolveDevice());
  } catch (e) {
    console.error(`resolve-device: ${e.message}`);
    process.exitCode = 1;
  }
}
