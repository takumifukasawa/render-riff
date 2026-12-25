/**
 * Capture (iPhone -> Mac stream) types and constants shared by main, preload, the capture
 * utility and the renderer. Wire format: packages/frame-format/README.md. Architecture:
 * docs/architecture.md "Capture (stage 2)".
 */
import type {
  ErrorMessage,
  RemoteInputMessage,
  RemoteOpenMessage,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
  StatusMessage,
} from '@render-riff/frame-format';

/** TCP port the iPhone app listens on (USB via usbmux and Wi-Fi). */
export const CAPTURE_DEFAULT_PORT = 47800;
/** Bonjour service type the iPhone advertises: `_renderriff._tcp`. */
export const CAPTURE_BONJOUR_TYPE = 'renderriff';

/**
 * Input adapter kinds. Every input emits frames in the shared frame format through the same
 * MessagePort and decode path; the renderer picks one with `createCaptureSource(kind, ...)`.
 * - live: the iPhone link.   - recorded: playback of a `.rrclip` (S06).
 * - ndi: reserved. Adding it = one more implementation behind the selector; revisit conditions
 *   are in docs/decisions/0005-stage2-transport.md.
 */
export type CaptureInputKind = 'live' | 'recorded' | 'ndi';
export const CAPTURE_INPUT_KINDS: readonly CaptureInputKind[] = ['live', 'recorded', 'ndi'];

/** Default / maximum recording length (seconds). */
export const RECORDING_DEFAULT_MAX_SECONDS = 60;
export const RECORDING_MAX_SECONDS_LIMIT = 600;

export type LinkKind = 'usb' | 'wifi';

/**
 * What to connect to.
 * - auto: USB (usbmux) devices only; never falls back to Wi-Fi (decision 0006).
 * - wifi: explicit opt-in; Bonjour-advertised devices only (the phone must have Wi-Fi enabled) (never USB; non-link-local addresses first, see `dialAddresses`).
 * - tcp: a manual host:port (Wi-Fi/LAN, or the fake sender on localhost).
 * - usb: one usbmux device id.
 */
export type CaptureTarget =
  | { kind: 'auto' }
  | { kind: 'wifi' }
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'usb'; deviceId: number; port?: number };

/**
 * What the Mac asks the phone to stream (the `config` control message). The phone clamps to its
 * own limits; the ranges here are what `assertStreamSettings` accepts. Per connection: a new
 * `connect` starts again from the phone's defaults (960x720, quality 0.7, 30 fps).
 */
export interface CaptureStreamSettings {
  rgb: { width: number; height: number; /** JPEG quality, 0.05..1 */ quality: number };
  fps: number;
}
export const STREAM_SETTINGS_LIMITS = {
  width: { min: 16, max: 1920 },
  height: { min: 16, max: 1440 },
  quality: { min: 0.05, max: 1 },
  fps: { min: 1, max: 60 },
} as const;

/** A device found by discovery; `target` is what `connect` takes. */
export interface CaptureCandidate {
  id: string;
  link: LinkKind;
  label: string;
  target: CaptureTarget;
}

export type CaptureState = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface CaptureStats {
  /** Frames decoded from the link (after duplicate removal). */
  framesReceived: number;
  /** Frames posted to the renderer port. */
  framesForwarded: number;
  /** Frames dropped because the renderer was behind (bounded queue) or no port was attached. */
  framesDropped: number;
  /** Frames dropped because their id was not newer than the last one (link switch / resend). */
  duplicatesDropped: number;
  lastFrameId: number | null;
  /** Received frames per second over the last second. */
  fps: number;
  /** device clock - Mac clock (ms), from ping/pong. null until the first pong. */
  clockOffsetMs: number | null;
  rttMs: number | null;
  /** Mac receive time - device sentAt mapped to the Mac clock, last frame, ms. */
  latencyMs: number | null;
  /** Successful connects after the first one. */
  reconnects: number;
  queueDepth: number;
}

export interface RecordingStatus {
  active: boolean;
  /** File name (no directory) of the current / last recording. */
  file: string | null;
  elapsedMs: number;
  /** Frames written to disk. */
  frames: number;
  bytes: number;
  /** Frames not written because the bounded write queue was full (slow disk). */
  droppedToDisk: number;
  maxSeconds: number;
  error: string | null;
}

export interface PlaybackStatus {
  active: boolean;
  file: string | null;
  loop: boolean;
  paused: boolean;
  /** Index of the last emitted frame, -1 before the first. */
  index: number;
  count: number;
  /** Completed passes over the clip. */
  loops: number;
}

/** One entry of `listRecordings()` (newest first). */
export interface RecordingInfo {
  file: string;
  bytes: number;
  frames: number;
  durationMs: number;
  /** File modification time, ms since epoch. */
  modifiedAt: number;
  /** The clip had no footer index (interrupted recording); the index was rebuilt by scanning. */
  recovered: boolean;
}

export interface CaptureStatus {
  state: CaptureState;
  target: CaptureTarget | null;
  link: LinkKind | null;
  /** Human-readable endpoint of the active link (e.g. `usb:3:47800`, `192.168.1.5:47800`). */
  endpoint: string | null;
  lastError: string | null;
  /** Latest status message from the device, if any. */
  device: { state: string; fps: number; framesSent: number; framesDropped: number } | null;
  stats: CaptureStats;
  /** Present once the utility reports it (absent from the crash-fallback status). */
  recording?: RecordingStatus;
  playback?: PlaybackStatus;
}

export function emptyCaptureStats(): CaptureStats {
  return {
    framesReceived: 0,
    framesForwarded: 0,
    framesDropped: 0,
    duplicatesDropped: 0,
    lastFrameId: null,
    fps: 0,
    clockOffsetMs: null,
    rttMs: null,
    latencyMs: null,
    reconnects: 0,
    queueDepth: 0,
  };
}

// --- main <-> capture utility (parentPort) ---

export type CaptureRequest =
  | { id: number; type: 'list'; includeWifi?: boolean }
  | { id: number; type: 'connect'; target: CaptureTarget }
  | { id: number; type: 'disconnect' }
  | { id: number; type: 'configure'; settings: CaptureStreamSettings }
  | { id: number; type: 'record-start'; maxSeconds?: number }
  | { id: number; type: 'record-stop' }
  | { id: number; type: 'recordings-list' }
  | { id: number; type: 'play'; file: string; loop: boolean }
  | { id: number; type: 'play-stop' }
  | { id: number; type: 'play-pause'; paused: boolean }
  | { id: number; type: 'play-loop'; loop: boolean }
  | { id: number; type: 'play-seek'; index: number }
  /** The `render-riff/remote` plugin flag (F5): off = the utility drops remote-control messages. */
  | { id: number; type: 'remote-enable'; enabled: boolean };

/** A recording file name: no directories, `.rrclip`. Checked in main and again in the utility. */
export const RECORDING_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.rrclip$/;

export type CaptureUtilityMessage =
  | { type: 'reply'; id: number; ok: true; value: unknown }
  | { type: 'reply'; id: number; ok: false; error: string }
  | { type: 'status'; status: CaptureStatus };

/** main -> utility with a MessagePortMain attached: frames for the (re)loaded renderer. */
export interface CapturePortMessage {
  type: 'frame-port';
}

// --- capture utility <-> renderer (MessagePort) ---

/** utility -> renderer. `payload` is the frame message payload (packages/frame-format §2). */
export interface FramePortMessage {
  type: 'frame';
  frameId: number;
  /** Which input produced it (absent = live). */
  source?: CaptureInputKind;
  /** Mac clock (ms since epoch) when the frame was read from the link. */
  receivedAt: number;
  /** device clock - Mac clock at that time (ms), or null if unknown. */
  clockOffsetMs: number | null;
  payload: ArrayBuffer;
}

/** utility -> renderer: a device status / error message, in order with the frames. Never dropped. */
export interface ControlPortMessage {
  type: 'control';
  message: StatusMessage | ErrorMessage;
}

/**
 * utility -> renderer: a remote-control message from the device (F5, kinds 9 / 12). The utility only
 * forwards input from a USB link with `render-riff/remote` on; the renderer still validates it.
 */
export interface RemotePortMessage {
  type: 'remote';
  message: RemoteOpenMessage | RemoteInputMessage;
}

export type CapturePortOutbound = FramePortMessage | ControlPortMessage | RemotePortMessage;

/** renderer -> utility: the frame was consumed (credit for the next one). */
export interface FrameAckMessage {
  type: 'ack';
  frameId: number;
}

/** renderer -> utility: send a remote-control message to the device (F5, kinds 10 / 11). */
export interface RemoteSendPortMessage {
  type: 'remote-send';
  message: RemoteSurfaceMessage | RemoteValuesMessage;
}

export type CapturePortInbound = FrameAckMessage | RemoteSendPortMessage;

/** window.postMessage tag used by the preload to hand the frame port to the main world. */
export const CAPTURE_PORT_TAG = 'render-riff:capture-port';
