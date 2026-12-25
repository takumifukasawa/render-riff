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
  dialAddress,
  dialAddresses,
  type BonjourBrowserLike,
  type UsbmuxLike,
  type WifiService,
  createUsbWatcher,
  listUsbWatcher,
  startUsbWatcher,
  stopUsbWatcher,
} from './discovery';
import { assertStreamSettings } from '../../shared/ipc-validation';
import {
  type ForwarderOptions,
  type FramePortLike,
  createFrameForwarder,
  pushFrameFrameForwarder,
  pushControlFrameForwarder,
  statsFrameForwarder,
  resetFrameForwarder,
  attachFrameForwarder,
  disposeFrameForwarder,
  pushRemoteInputFrameForwarder,
  pushRemoteOpenFrameForwarder,
} from './forwarder';
import {
  clipFileName,
  createClipListCache,
  createClipSink,
  listClips,
  openClipFile,
} from './clip-files';
import {
  type PlayerDeps,
  createClipPlayer,
  isPlayingClipPlayer,
  statusClipPlayer,
  playClipPlayer,
  stopClipPlayer,
  pauseClipPlayer,
  seekClipPlayer,
  setLoopClipPlayer,
} from './player';
import {
  type RecorderDeps,
  createClipRecorder,
  pushClipRecorder,
  statusClipRecorder,
  startClipRecorder,
  stopClipRecorder,
} from './recorder';
import { tcpLinkSpec, usbLinkSpec, type LinkSpec } from './link';
import {
  type SessionOptions,
  devicesChangedCaptureSession,
  createCaptureSession,
  statusCaptureSession,
  connectCaptureSession,
  configureCaptureSession,
  disconnectCaptureSession,
  disposeCaptureSession,
  sendRemoteCaptureSession,
  setRemoteEnabledCaptureSession,
} from './session';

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
  const forwarder = createFrameForwarder(deps.forwarderOptions);
  const onDevicesChanged = () => devicesChangedCaptureSession(session);
  const usb = deps.usbmux ? createUsbWatcher(deps.usbmux, onDevicesChanged, deps.usbRetryMs) : null;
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
          ? listUsbWatcher(usb).map((d) => usbLinkSpec(mux, d.deviceId, CAPTURE_DEFAULT_PORT))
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
  const recorder = createClipRecorder({
    open: (file) => createClipSink(needDir(), file),
    newFileName: clipFileName,
    now: () => Date.now(),
    onChange: () => emit(true),
    ...deps.recorderDeps,
  });
  const clipCache = createClipListCache();
  /** The clips on disk but the one being written (CF1). One that is being closed is waited for. */
  async function recordings(): Promise<RecordingInfo[]> {
    if (!dir) return [];
    await recorder.stopping;
    return listClips(dir, {
      cache: clipCache,
      writing: () => (recorder.active || recorder.stopping ? recorder.file : null),
    });
  }
  // Playback reuses the live forwarder (same MessagePort, same renderer decode path). While a
  // clip plays, live frames are not forwarded so the two never interleave.
  const player = createClipPlayer({
    open: (file) => openClipFile(needDir(), file),
    emit: (f) => pushFrameFrameForwarder(forwarder, f),
    now: () => performance.timeOrigin + performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
    onChange: () => emit(true),
    ...deps.playerDeps,
  });

  const session = createCaptureSession({
    resolve,
    onFrame: (f) => {
      pushClipRecorder(recorder, f);
      if (!isPlayingClipPlayer(player)) pushFrameFrameForwarder(forwarder, f);
    },
    options: deps.sessionOptions,
  });
  session.onControl = (m) => pushControlFrameForwarder(forwarder, m);
  // F5 remote: the session gates (USB, plugin flag, open); the forwarder keeps the open state for
  // a reattached port and merges input bursts; the renderer's remote-send goes back to the phone.
  session.onRemote = (m) => {
    if (m.kind === 'remoteOpen') pushRemoteOpenFrameForwarder(forwarder, m.open);
    else pushRemoteInputFrameForwarder(forwarder, m);
  };
  forwarder.onRemoteSend = (m) => void sendRemoteCaptureSession(session, m);

  function status(): CaptureStatus {
    const s = statusCaptureSession(session);
    return {
      ...s,
      stats: { ...s.stats, ...statsFrameForwarder(forwarder) },
      recording: statusClipRecorder(recorder),
      playback: statusClipPlayer(player),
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
    if (usb) startUsbWatcher(usb);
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
    for (const d of (usb ? listUsbWatcher(usb) : undefined) ?? []) {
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
          resetFrameForwarder(forwarder);
          connectCaptureSession(session, req.target);
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'configure':
          // Validated in main already; the utility does not trust its input either.
          configureCaptureSession(session, assertStreamSettings(req.settings));
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'disconnect':
          disconnectCaptureSession(session);
          resetFrameForwarder(forwarder);
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'record-start':
          needDir();
          startClipRecorder(recorder, req.maxSeconds);
          emit(true);
          return { type: 'reply', id: req.id, ok: true, value: statusClipRecorder(recorder) };
        case 'record-stop': {
          const st = await stopClipRecorder(recorder);
          emit(true);
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'recordings-list':
          return { type: 'reply', id: req.id, ok: true, value: await recordings() };
        case 'play': {
          const file = checkFile(req.file);
          // play() flips player.isPlaying synchronously, so live frames are gated from here on;
          // the reset then drops what was queued before the switch (control messages stay).
          const playing = playClipPlayer(player, file, req.loop === true);
          resetFrameForwarder(forwarder);
          const st = await playing;
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'play-stop': {
          const st = await stopClipPlayer(player);
          resetFrameForwarder(forwarder);
          return { type: 'reply', id: req.id, ok: true, value: st };
        }
        case 'play-pause':
          pauseClipPlayer(player, req.paused === true);
          return { type: 'reply', id: req.id, ok: true, value: statusClipPlayer(player) };
        case 'play-loop':
          setLoopClipPlayer(player, req.loop === true);
          return { type: 'reply', id: req.id, ok: true, value: statusClipPlayer(player) };
        case 'remote-enable':
          if (typeof req.enabled !== 'boolean')
            throw new Error('remote-enable: enabled must be a boolean');
          setRemoteEnabledCaptureSession(session, req.enabled);
          return { type: 'reply', id: req.id, ok: true, value: null };
        case 'play-seek':
          await seekClipPlayer(player, req.index);
          return { type: 'reply', id: req.id, ok: true, value: statusClipPlayer(player) };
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
      attachFrameForwarder(forwarder, port);
    },
    dispose(): void {
      clearInterval(statusTimer);
      void stopClipRecorder(recorder);
      void stopClipPlayer(player);
      disposeCaptureSession(session);
      disposeFrameForwarder(forwarder);
      if (usbDiscovering) if (usb) stopUsbWatcher(usb);
      if (wifiDiscovering) deps.bonjour?.stop();
    },
  };
}

export type CaptureService = ReturnType<typeof createCaptureService>;
