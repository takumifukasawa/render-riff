/**
 * The capture utility's logic without Electron: discovery + session + forwarder, driven by
 * CaptureRequest messages from main. `utility/capture.ts` only adapts parentPort / MessagePortMain.
 */
import {
  CAPTURE_DEFAULT_PORT,
  type CaptureCandidate,
  type CaptureRequest,
  type CaptureStatus,
  type CaptureTarget,
  type CaptureUtilityMessage,
} from '../../shared/capture';
import {
  UsbWatcher,
  dialAddress,
  dialAddresses,
  type BonjourBrowserLike,
  type UsbmuxLike,
  type WifiService,
} from './discovery';
import { FrameForwarder, type ForwarderOptions, type FramePortLike } from './forwarder';
import { tcpLinkSpec, usbLinkSpec, type LinkSpec } from './link';
import { CaptureSession, type SessionOptions } from './session';

export interface CaptureServiceDeps {
  usbmux: UsbmuxLike | null;
  bonjour: BonjourBrowserLike | null;
  emitStatus(s: CaptureStatus): void;
  sessionOptions?: SessionOptions;
  forwarderOptions?: ForwarderOptions;
  /** Periodic status while not idle (stats). Default 500 ms. */
  statusIntervalMs?: number;
  /** usbmuxd Listen retry. */
  usbRetryMs?: number;
}

function maskSerial(s: string): string {
  return s.length > 8 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

export function createCaptureService(deps: CaptureServiceDeps) {
  const forwarder = new FrameForwarder(deps.forwarderOptions);
  const onDevicesChanged = () => session.devicesChanged();
  const usb = deps.usbmux ? new UsbWatcher(deps.usbmux, onDevicesChanged, deps.usbRetryMs) : null;
  const wifiServices = (): WifiService[] => deps.bonjour?.services() ?? [];

  function resolve(target: CaptureTarget): LinkSpec[] {
    const mux = deps.usbmux;
    switch (target.kind) {
      case 'tcp':
        return [tcpLinkSpec(target.host, target.port)];
      case 'usb':
        return mux ? [usbLinkSpec(mux, target.deviceId, target.port ?? CAPTURE_DEFAULT_PORT)] : [];
      case 'auto':
        return [
          ...(mux && usb
            ? usb.list().map((d) => usbLinkSpec(mux, d.deviceId, CAPTURE_DEFAULT_PORT))
            : []),
          ...wifiServices().flatMap((s) => dialAddresses(s).map((a) => tcpLinkSpec(a, s.port))),
        ];
    }
  }

  const session = new CaptureSession({
    resolve,
    onFrame: (f) => forwarder.pushFrame(f),
    options: deps.sessionOptions,
  });
  session.onControl = (m) => forwarder.pushControl(m);

  function status(): CaptureStatus {
    const s = session.status();
    return { ...s, stats: { ...s.stats, ...forwarder.stats() } };
  }

  let lastSent = '';
  function emit(force = false): void {
    const s = status();
    const key = JSON.stringify(s);
    if (!force && key === lastSent) return;
    lastSent = key;
    deps.emitStatus(s);
  }
  session.onStateChange = () => emit(true);
  const statusTimer = setInterval(() => {
    if (status().state !== 'idle') emit();
  }, deps.statusIntervalMs ?? 500);

  // Discovery starts on first use, not at app launch: Bonjour browsing sends mDNS multicast,
  // which can raise the macOS Local Network prompt; a plain TCP target never needs it.
  let discovering = false;
  function ensureDiscovery(): void {
    if (discovering) return;
    discovering = true;
    usb?.start();
    deps.bonjour?.start(onDevicesChanged);
  }

  function list(): CaptureCandidate[] {
    ensureDiscovery();
    const out: CaptureCandidate[] = [];
    for (const d of usb?.list() ?? []) {
      out.push({
        id: `usb:${d.deviceId}`,
        link: 'usb',
        label: `USB device ${d.deviceId} (${maskSerial(d.serialNumber)})`,
        target: { kind: 'usb', deviceId: d.deviceId },
      });
    }
    for (const s of wifiServices()) {
      const host = dialAddress(s);
      out.push({
        id: `wifi:${s.name}`,
        link: 'wifi',
        label: `${s.name} (${host}:${s.port})`,
        target: { kind: 'tcp', host, port: s.port },
      });
    }
    return out;
  }

  async function handle(req: CaptureRequest): Promise<CaptureUtilityMessage> {
    try {
      switch (req.type) {
        case 'list':
          return { type: 'reply', id: req.id, ok: true, value: list() };
        case 'connect':
          if (req.target.kind !== 'tcp') ensureDiscovery();
          forwarder.reset();
          session.connect(req.target);
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'disconnect':
          session.disconnect();
          forwarder.reset();
          return { type: 'reply', id: req.id, ok: true, value: null };
      }
    } catch (e) {
      return {
        type: 'reply',
        id: req.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  return {
    handle,
    list,
    status,
    attachPort(port: FramePortLike): void {
      forwarder.attach(port);
    },
    dispose(): void {
      clearInterval(statusTimer);
      session.dispose();
      forwarder.dispose();
      if (discovering) {
        usb?.stop();
        deps.bonjour?.stop();
      }
    },
  };
}

export type CaptureService = ReturnType<typeof createCaptureService>;
