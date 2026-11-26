/**
 * The capture utility's logic without Electron: discovery + session + forwarder, driven by
 * CaptureRequest messages from main. `utility/capture.ts` only adapts parentPort / MessagePortMain.
 */
import {
  CAPTURE_DEFAULT_PORT,
  RECORDING_FILE_RE,
  type CaptureCandidate,
  type CaptureRequest,
  type CaptureStatus,
  type CaptureTarget,
  type CaptureUtilityMessage,
  type RecordingInfo,
} from '../../shared/capture';
import {
  UsbWatcher,
  dialAddress,
  dialAddresses,
  type BonjourBrowserLike,
  type UsbmuxLike,
  type WifiService,
} from './discovery';
import { assertStreamSettings } from '../../shared/ipc-validation';
import { FrameForwarder, type ForwarderOptions, type FramePortLike } from './forwarder';
import { clipFileName, createClipSink, listClips, openClipFile } from './clip-files';
import { ClipPlayer, type PlayerDeps } from './player';
import { ClipRecorder, type RecorderDeps } from './recorder';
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
  /** Min. gap between Bonjour browser restarts while no device is found. Default 3000 ms. */
  bonjourRefreshMs?: number;
  /** usbmuxd Listen retry. */
  usbRetryMs?: number;
  /** Where recordings live (`<userData>/recordings`). Null = recording / playback unavailable. */
  recordingsDir?: string | null;
  /** Test seams for the disk / clock / timers. */
  recorderDeps?: Partial<RecorderDeps>;
  playerDeps?: Partial<PlayerDeps>;
}

function maskSerial(s: string): string {
  return s.length > 8 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

export function createCaptureService(deps: CaptureServiceDeps) {
  const forwarder = new FrameForwarder(deps.forwarderOptions);
  const onDevicesChanged = () => session.devicesChanged();
  const usb = deps.usbmux ? new UsbWatcher(deps.usbmux, onDevicesChanged, deps.usbRetryMs) : null;
  let lastRefresh = 0;
  const wifiServices = (): WifiService[] => {
    const found = deps.bonjour?.services() ?? [];
    // Called on every dial attempt: while nothing is found, re-query periodically instead of
    // trusting one browser that may have missed the announcement.
    const now = Date.now();
    if (
      found.length === 0 &&
      deps.bonjour?.refresh &&
      wifiDiscovering &&
      now - lastRefresh >= (deps.bonjourRefreshMs ?? 3000)
    ) {
      lastRefresh = now;
      deps.bonjour.refresh();
    }
    return found;
  };

  function resolve(target: CaptureTarget): LinkSpec[] {
    const mux = deps.usbmux;
    switch (target.kind) {
      case 'tcp':
        return [tcpLinkSpec(target.host, target.port)];
      case 'usb':
        return mux ? [usbLinkSpec(mux, target.deviceId, target.port ?? CAPTURE_DEFAULT_PORT)] : [];
      case 'wifi':
        return wifiServices().flatMap((s) => dialAddresses(s).map((a) => tcpLinkSpec(a, s.port)));
      case 'auto':
        // USB only (decision 0006): never fall back to Wi-Fi silently.
        return mux && usb
          ? usb.list().map((d) => usbLinkSpec(mux, d.deviceId, CAPTURE_DEFAULT_PORT))
          : [];
    }
  }

  const dir = deps.recordingsDir ?? null;
  const needDir = (): string => {
    if (!dir) throw new Error('recordings directory unavailable');
    return dir;
  };
  const checkFile = (file: unknown): string => {
    if (typeof file !== 'string' || !RECORDING_FILE_RE.test(file)) {
      throw new Error('invalid recording file name');
    }
    return file;
  };
  const recorder = new ClipRecorder({
    open: (file) => createClipSink(needDir(), file),
    newFileName: clipFileName,
    now: () => Date.now(),
    onChange: () => emit(true),
    ...deps.recorderDeps,
  });
  // Playback reuses the live forwarder (same MessagePort, same renderer decode path). While a
  // clip plays, live frames are not forwarded so the two never interleave.
  const player = new ClipPlayer({
    open: (file) => openClipFile(needDir(), file),
    emit: (f) => forwarder.pushFrame(f),
    now: () => performance.timeOrigin + performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
    onChange: () => emit(true),
    ...deps.playerDeps,
  });

  const session = new CaptureSession({
    resolve,
    onFrame: (f) => {
      recorder.push(f);
      if (!player.isPlaying) forwarder.pushFrame(f);
    },
    options: deps.sessionOptions,
  });
  session.onControl = (m) => forwarder.pushControl(m);

  function status(): CaptureStatus {
    const s = session.status();
    return {
      ...s,
      stats: { ...s.stats, ...forwarder.stats() },
      recording: recorder.status(),
      playback: player.status(),
    };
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
    const st = status();
    if (st.state !== 'idle' || st.recording?.active || st.playback?.active) emit();
  }, deps.statusIntervalMs ?? 500);

  // Discovery starts on first use, not at app launch. USB (usbmuxd) is cheap and local. Bonjour
  // browsing sends mDNS multicast, which raises the macOS Local Network prompt, so it starts only
  // when Wi-Fi is explicitly asked for (a wifi target, or a list that includes Wi-Fi devices):
  // USB-only use (decision 0006) never sees the prompt.
  let usbDiscovering = false;
  let wifiDiscovering = false;
  function ensureUsbDiscovery(): void {
    if (usbDiscovering) return;
    usbDiscovering = true;
    usb?.start();
  }
  function ensureWifiDiscovery(): void {
    if (wifiDiscovering) return;
    wifiDiscovering = true;
    lastRefresh = Date.now();
    deps.bonjour?.start(onDevicesChanged);
  }

  function list(includeWifi = false): CaptureCandidate[] {
    ensureUsbDiscovery();
    if (includeWifi) ensureWifiDiscovery();
    const out: CaptureCandidate[] = [];
    for (const d of usb?.list() ?? []) {
      out.push({
        id: `usb:${d.deviceId}`,
        link: 'usb',
        label: `USB device ${d.deviceId} (${maskSerial(d.serialNumber)})`,
        target: { kind: 'usb', deviceId: d.deviceId },
      });
    }
    if (!includeWifi) return out;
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
          return { type: 'reply', id: req.id, ok: true, value: list(req.includeWifi === true) };
        case 'connect':
          if (req.target.kind === 'wifi') ensureWifiDiscovery();
          else if (req.target.kind !== 'tcp') ensureUsbDiscovery();
          forwarder.reset();
          session.connect(req.target);
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'configure':
          // Validated in main already; the utility does not trust its input either.
          session.configure(assertStreamSettings(req.settings));
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'disconnect':
          session.disconnect();
          forwarder.reset();
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'record-start':
          needDir();
          recorder.start(req.maxSeconds);
          emit(true);
          return { type: 'reply', id: req.id, ok: true, value: recorder.status() };
        case 'record-stop': {
          const st = await recorder.stop();
          emit(true);
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'recordings-list':
          return {
            type: 'reply',
            id: req.id,
            ok: true,
            value: (dir ? await listClips(dir) : []) satisfies RecordingInfo[],
          };
        case 'play': {
          const file = checkFile(req.file);
          // play() flips player.isPlaying synchronously, so live frames are gated from here on;
          // the reset then drops what was queued before the switch (control messages stay).
          const playing = player.play(file, req.loop === true);
          forwarder.reset();
          const st = await playing;
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'play-stop': {
          const st = await player.stop();
          forwarder.reset();
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'play-pause':
          player.pause(req.paused === true);
          return { type: 'reply', id: req.id, ok: true, value: player.status() };
        case 'play-seek':
          await player.seek(req.index);
          return { type: 'reply', id: req.id, ok: true, value: player.status() };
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
      void recorder.stop();
      void player.stop();
      session.dispose();
      forwarder.dispose();
      if (usbDiscovering) usb?.stop();
      if (wifiDiscovering) deps.bonjour?.stop();
    },
  };
}

export type CaptureService = ReturnType<typeof createCaptureService>;
