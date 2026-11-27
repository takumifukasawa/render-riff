/**
 * Discovery: USB devices via usbmuxd Listen, Wi-Fi devices via Bonjour (`_renderriff._tcp`).
 *
 * Bonjour uses `bonjour-service` (pure JS mDNS, maintained, used by webpack-dev-server): no native
 * module to rebuild for Electron, no output parsing (as `dns-sd` via child_process would need),
 * and the fake sender can advertise with the same library in tests.
 */
import Bonjour from 'bonjour-service';
import { CAPTURE_BONJOUR_TYPE } from '../../shared/capture';
import type { ListenHandlers, UsbDevice, UsbmuxClient } from './usbmux';

export interface WifiService {
  name: string;
  host: string;
  port: number;
  addresses: string[];
}

export interface BonjourBrowserLike {
  start(onChange: () => void): void;
  services(): WifiService[];
  stop(): void;
  /**
   * Drop the browser and query again from scratch. Used while nothing was found: a Bonjour
   * browser that missed the phone's announcement right after it relaunched can stay empty (S08:
   * the Wi-Fi half of the live run saw no device for 30 s).
   */
  refresh?(): void;
}

const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

function rank(a: string): number {
  if (IPV4.test(a)) return a.startsWith('169.254.') ? 1 : 0; // link-local v4 after routable v4
  return a.toLowerCase().startsWith('fe80:') ? 3 : 2; // IPv6 (link-local needs a scope id)
}

/**
 * Addresses to try for a Bonjour service, best first (the host name if none was resolved).
 *
 * Deterministic and Wi-Fi-honest (S08): with the cable plugged in, Bonjour also reports the
 * phone's link-local address on the CoreDevice interface (169.254.x.x, a wired path that is not
 * usbmux). When any routable address is known, link-local ones are dropped so a "Wi-Fi" link is
 * never the cable by accident; they remain only as a last resort. IPv6 link-local (fe80::) cannot
 * be dialled without a scope id and is never returned. Ties are ordered lexically so the choice
 * does not depend on mDNS arrival order.
 */
export function dialAddresses(s: WifiService): string[] {
  const all = [...new Set(s.addresses)];
  const routable = all.filter((a) => rank(a) === 0 || rank(a) === 2);
  const pool = routable.length > 0 ? routable : all.filter((a) => rank(a) !== 3);
  const sorted = pool.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  return sorted.length > 0 ? sorted : [s.host];
}

export function dialAddress(s: WifiService): string {
  return dialAddresses(s)[0]!;
}

interface BonjourInstanceLike {
  server: { mdns: { on(ev: string, cb: (e: unknown) => void): unknown } };
  find(opts: { type: string; protocol: 'tcp' }): BonjourFindLike;
  destroy(cb?: () => void): void;
}
interface BonjourFindLike {
  services?: {
    name: string;
    host: string;
    port: number;
    addresses?: string[];
  }[];
  on(ev: string, cb: () => void): unknown;
  stop(): void;
}

export interface BonjourBrowserOptions {
  /** Test seam: builds a bonjour-service instance. */
  create?: () => BonjourInstanceLike;
  /** Min. gap between socket rebuilds in refresh(). Default 2000 ms. */
  minRefreshMs?: number;
  now?: () => number;
  /** Receives mDNS socket errors / warnings (EADDRINUSE, EACCES, ...). Default: console.warn. */
  onError?: (e: unknown) => void;
}

export function createBonjourBrowser(
  type = CAPTURE_BONJOUR_TYPE,
  opts: BonjourBrowserOptions = {},
): BonjourBrowserLike {
  const create = opts.create ?? (() => new Bonjour({}, report) as unknown as BonjourInstanceLike);
  const minRefreshMs = opts.minRefreshMs ?? 2000;
  const now = opts.now ?? (() => Date.now());
  function report(e: unknown): void {
    if (opts.onError) opts.onError(e);
    else console.warn(`[capture] mDNS: ${e instanceof Error ? e.message : String(e)}`);
  }
  let bonjour: BonjourInstanceLike | null = null;
  let browser: BonjourFindLike | null = null;
  let onChangeCb: (() => void) | null = null;
  let lastBuild = Number.NEGATIVE_INFINITY;
  /** Bumped by stop/refresh so a late destroy callback cannot resurrect a stopped browser. */
  let generation = 0;
  let rebuilding = false;

  function build(): void {
    lastBuild = now();
    const inst = create();
    bonjour = inst;
    // multicast-dns emits 'error' (EADDRINUSE / EACCES); without a listener that throws and
    // takes the utility process down. The listeners stay on after destroy: a closing socket can
    // still report late.
    inst.server.mdns.on('error', report);
    inst.server.mdns.on('warning', report);
    const cb = onChangeCb!;
    browser = inst.find({ type, protocol: 'tcp' });
    browser.on('up', cb);
    browser.on('down', cb);
    browser.on('srv-update', cb);
  }

  function teardown(done?: () => void): void {
    const inst = bonjour;
    browser?.stop();
    browser = null;
    bonjour = null;
    if (!inst) {
      done?.();
      return;
    }
    // socket.close() may never call back (failed bind / already closed): do not wait forever.
    let called = false;
    const once = () => {
      if (called) return;
      called = true;
      clearTimeout(guard);
      done?.();
    };
    const guard = setTimeout(once, 1000);
    guard.unref?.();
    try {
      inst.destroy(once);
    } catch (e) {
      report(e);
      once();
    }
  }

  const self: BonjourBrowserLike = {
    start(onChange) {
      self.stop();
      onChangeCb = onChange;
      build();
    },
    services() {
      return (browser?.services ?? []).map((s) => ({
        name: s.name,
        host: s.host,
        port: s.port,
        addresses: s.addresses ?? [],
      }));
    },
    stop() {
      generation++;
      rebuilding = false;
      teardown();
    },
    refresh() {
      if (!onChangeCb || rebuilding || now() - lastBuild < minRefreshMs) return;
      rebuilding = true;
      const gen = ++generation;
      // Bind the new UDP 5353 socket only after the old one is closed (no EADDRINUSE race).
      teardown(() => {
        if (gen !== generation) return;
        rebuilding = false;
        build();
      });
    },
  };
  return self;
}

export type UsbmuxLike = Pick<UsbmuxClient, 'connect'> & {
  listen(h: ListenHandlers): Promise<{ close(): void }>;
};
/**
 * Keeps the set of attached USB devices from usbmuxd Listen. If usbmuxd is missing or restarts,
 * re-subscribes every `retryMs` (devices are cleared meanwhile).
 */
export type UsbWatcher = {
  readonly devices: Map<number, UsbDevice>;
  sub: { close(): void } | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  stopped: boolean;
  readonly mux: UsbmuxLike;
  readonly onChange: () => void;
  readonly retryMs: number;
};

export function createUsbWatcher(
  mux: UsbmuxLike,
  onChange: () => void,
  retryMs = 2000,
): UsbWatcher {
  const self: UsbWatcher = {
    devices: new Map<number, UsbDevice>(),
    sub: null,
    timer: undefined,
    stopped: false,
    mux,
    onChange,
    retryMs,
  };
  return self;
}

export function startUsbWatcher(self: UsbWatcher): void {
  self.stopped = false;
  void subscribeUsbWatcher(self);
}

export function listUsbWatcher(self: UsbWatcher): UsbDevice[] {
  return [...self.devices.values()].sort((a, b) => a.deviceId - b.deviceId);
}

export function stopUsbWatcher(self: UsbWatcher): void {
  self.stopped = true;
  clearTimeout(self.timer);
  self.sub?.close();
  self.sub = null;
}

async function subscribeUsbWatcher(self: UsbWatcher): Promise<void> {
  try {
    const sub = await self.mux.listen({
      onAttach: (d) => {
        self.devices.set(d.deviceId, d);
        self.onChange();
      },
      onDetach: (id) => {
        if (self.devices.delete(id)) self.onChange();
      },
      onClose: () => lostUsbWatcher(self),
    });
    if (self.stopped) sub.close();
    else self.sub = sub;
  } catch {
    lostUsbWatcher(self);
  }
}

function lostUsbWatcher(self: UsbWatcher): void {
  self.sub = null;
  if (self.devices.size > 0) {
    self.devices.clear();
    self.onChange();
  }
  if (self.stopped) return;
  clearTimeout(self.timer);
  self.timer = setTimeout(() => void subscribeUsbWatcher(self), self.retryMs);
}
