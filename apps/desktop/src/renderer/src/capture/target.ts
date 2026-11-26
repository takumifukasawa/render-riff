import { CAPTURE_DEFAULT_PORT, type CaptureTarget } from '../../../shared/capture';

/** `auto` | `wifi` | `host[:port]` | `usb:<deviceId>[:port]` (dev flag / manual entry syntax). */
export function parseCaptureTarget(s: string | undefined): CaptureTarget {
  const v = (s ?? '').trim();
  if (v === '' || v === 'auto') return { kind: 'auto' };
  if (v === 'wifi') return { kind: 'wifi' };
  const port = (p: string | undefined): number => {
    if (p === undefined) return CAPTURE_DEFAULT_PORT;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`bad port "${p}"`);
    return n;
  };
  const usb = /^usb:(\d+)(?::(\d+))?$/.exec(v);
  if (usb) {
    const deviceId = Number(usb[1]);
    return usb[2] === undefined
      ? { kind: 'usb', deviceId }
      : { kind: 'usb', deviceId, port: port(usb[2]) };
  }
  if (v.startsWith('usb:')) throw new Error(`bad usb target "${v}"`);
  const hp = /^([^:\s]+)(?::(\d+))?$/.exec(v);
  if (!hp) throw new Error(`bad capture target "${v}"`);
  return { kind: 'tcp', host: hp[1]!, port: port(hp[2]) };
}
