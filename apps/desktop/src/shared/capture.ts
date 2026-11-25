/**
 * Capture (iPhone -> Mac stream) types and constants shared by main, preload, the capture
 * utility and the renderer. Wire format: packages/frame-format/README.md. Architecture:
 * docs/architecture.md "Capture (stage 2)".
 */
import type { ErrorMessage, StatusMessage } from '@render-riff/frame-format';

/** TCP port the iPhone app listens on (USB via usbmux and Wi-Fi). */
export const CAPTURE_DEFAULT_PORT = 47800;
/** Bonjour service type the iPhone advertises: `_renderriff._tcp`. */
export const CAPTURE_BONJOUR_TYPE = 'renderriff';

export type LinkKind = 'usb' | 'wifi';

/**
 * What to connect to.
 * - auto: prefer a USB (usbmux) device whose port answers, else a Bonjour-advertised device.
 * - tcp: a manual host:port (Wi-Fi/LAN, or the fake sender on localhost).
 * - usb: one usbmux device id.
 */
export type CaptureTarget =
  | { kind: 'auto' }
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'usb'; deviceId: number; port?: number };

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
  | { id: number; type: 'list' }
  | { id: number; type: 'connect'; target: CaptureTarget }
  | { id: number; type: 'disconnect' };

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

export type CapturePortOutbound = FramePortMessage | ControlPortMessage;

/** renderer -> utility: the frame was consumed (credit for the next one). */
export interface FrameAckMessage {
  type: 'ack';
  frameId: number;
}

/** window.postMessage tag used by the preload to hand the frame port to the main world. */
export const CAPTURE_PORT_TAG = 'render-riff:capture-port';
