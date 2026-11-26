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

export function createBonjourBrowser(type = CAPTURE_BONJOUR_TYPE): BonjourBrowserLike {
  let bonjour: Bonjour | null = null;
  let browser: ReturnType<Bonjour['find']> | null = null;
  let onChangeCb: (() => void) | null = null;
  const self: BonjourBrowserLike = {
    start(onChange) {
      onChangeCb = onChange;
      bonjour = new Bonjour();
      browser = bonjour.find({ type, protocol: 'tcp' });
      browser.on('up', onChange);
      browser.on('down', onChange);
      browser.on('srv-update', onChange);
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
      browser?.stop();
      bonjour?.destroy();
      browser = null;
      bonjour = null;
    },
    refresh() {
      if (!onChangeCb) return;
      const cb = onChangeCb;
      self.stop();
      self.start(cb);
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
export class UsbWatcher {
  private readonly devices = new Map<number, UsbDevice>();
  private sub: { close(): void } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly mux: UsbmuxLike,
    private readonly onChange: () => void,
    private readonly retryMs = 2000,
  ) {}

  start(): void {
    this.stopped = false;
    void this.subscribe();
  }

  list(): UsbDevice[] {
    return [...this.devices.values()].sort((a, b) => a.deviceId - b.deviceId);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.sub?.close();
    this.sub = null;
  }

  private async subscribe(): Promise<void> {
    try {
      const sub = await this.mux.listen({
        onAttach: (d) => {
          this.devices.set(d.deviceId, d);
          this.onChange();
        },
        onDetach: (id) => {
          if (this.devices.delete(id)) this.onChange();
        },
        onClose: () => this.lost(),
      });
      if (this.stopped) sub.close();
      else this.sub = sub;
    } catch {
      this.lost();
    }
  }

  private lost(): void {
    this.sub = null;
    if (this.devices.size > 0) {
      this.devices.clear();
      this.onChange();
    }
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.subscribe(), this.retryMs);
  }
}
