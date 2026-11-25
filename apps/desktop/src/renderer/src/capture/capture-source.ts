/**
 * Input adapter seam: every capture input (live link, recorded clip, NDI later) is a
 * CaptureSource emitting decoded frames in the shared frame format. Rendering consumes
 * CaptureSource only, so adding an input never touches it.
 *
 * Live and recorded share one transport: the capture utility pushes both through the same
 * FrameForwarder / MessagePort and tags each frame `source: 'live' | 'recorded'`; both kinds are
 * decoded by the same code here (`createPortCaptureSource`). `createCaptureSource(kind, hub)` is
 * the selector. NDI would add a third implementation behind it (only if the revisit conditions in
 * docs/decisions/0005-stage2-transport.md are met); nothing downstream changes.
 */
import {
  decodeFramePayload,
  type DecodedSection,
  type ErrorMessage,
  type FrameMeta,
  type StatusMessage,
} from '@render-riff/frame-format';
import {
  CAPTURE_PORT_TAG,
  type CaptureInputKind,
  type CapturePortOutbound,
} from '../../../shared/capture';
import type { CaptureApi } from '../../../shared/preload-api';

export interface CapturedFrame {
  meta: FrameMeta;
  /** Views into one ArrayBuffer per frame (no copy). */
  sections: DecodedSection[];
  /** Which input produced it. */
  source: CaptureInputKind;
  /** Mac clock (ms since epoch) when the frame was read from the link (recorded: when played). */
  receivedAt: number;
  /** device clock - Mac clock (ms) at that time, or null if unknown. */
  clockOffsetMs: number | null;
}

export interface CaptureSource {
  readonly kind: CaptureInputKind;
  /** Returns an unsubscribe function. */
  onFrame(cb: (f: CapturedFrame) => void): () => void;
  onControl(cb: (m: StatusMessage | ErrorMessage) => void): () => void;
  stats(): { framesDecoded: number; decodeErrors: number };
  close(): void;
}

/** Supplies frame ports (a new one after every page load / capture utility restart). */
export interface FramePortProvider {
  subscribe(cb: (port: MessagePort) => void): () => void;
}

/** The preload's port hand-over: a window `message` tagged CAPTURE_PORT_TAG from this window. */
export function windowFramePorts(api: Pick<CaptureApi, 'requestFramePort'>): FramePortProvider {
  return {
    subscribe(cb) {
      const onMessage = (e: MessageEvent) => {
        const data = e.data as { type?: unknown } | null;
        if (e.source !== window || data?.type !== CAPTURE_PORT_TAG) return;
        const port = e.ports[0];
        if (port) cb(port);
      };
      window.addEventListener('message', onMessage);
      api.requestFramePort();
      return () => window.removeEventListener('message', onMessage);
    },
  };
}

/**
 * One frame port shared by several sources. It owns the port (switching to a new one after a
 * page load / utility restart) and acks every frame once, whether or not a source took it, so the
 * utility is never stalled by a kind nobody listens to.
 */
export interface PortHub {
  /** Returns an unsubscribe function. The port is released when the last listener leaves. */
  subscribe(cb: (m: CapturePortOutbound) => void): () => void;
}

export function createPortHub(ports: FramePortProvider): PortHub {
  const listeners = new Set<(m: CapturePortOutbound) => void>();
  let port: MessagePort | null = null;
  let unsubscribePorts: (() => void) | null = null;

  const onPortMessage = (p: MessagePort, e: MessageEvent) => {
    if (p !== port) return;
    const m = e.data as CapturePortOutbound;
    try {
      for (const cb of listeners) cb(m);
    } finally {
      // Credit for the next frame, also after a failure (never stall the utility).
      if (m.type === 'frame') p.postMessage({ type: 'ack', frameId: m.frameId });
    }
  };

  return {
    subscribe(cb) {
      listeners.add(cb);
      if (!unsubscribePorts) {
        unsubscribePorts = ports.subscribe((p) => {
          port?.close();
          port = p;
          p.onmessage = (e) => onPortMessage(p, e);
        });
      }
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) {
          unsubscribePorts?.();
          unsubscribePorts = null;
          port?.close();
          port = null;
        }
      };
    },
  };
}

/** CaptureSource over the frame port: the frames the utility tagged with `kind`. */
export function createPortCaptureSource(
  hub: PortHub,
  kind: Extract<CaptureInputKind, 'live' | 'recorded'>,
): CaptureSource {
  const frameCbs = new Set<(f: CapturedFrame) => void>();
  const controlCbs = new Set<(m: StatusMessage | ErrorMessage) => void>();
  let framesDecoded = 0;
  let decodeErrors = 0;

  const unsubscribe = hub.subscribe((m) => {
    if (m.type === 'control') {
      // Device status / errors belong to the live link.
      if (kind === 'live') for (const cb of controlCbs) cb(m.message);
      return;
    }
    if (m.type !== 'frame' || (m.source ?? 'live') !== kind) return;
    try {
      const frame = decodeFramePayload(new Uint8Array(m.payload));
      framesDecoded++;
      const out: CapturedFrame = {
        meta: frame.meta,
        sections: frame.sections,
        source: kind,
        receivedAt: m.receivedAt,
        clockOffsetMs: m.clockOffsetMs,
      };
      for (const cb of frameCbs) cb(out);
    } catch (err) {
      decodeErrors++;
      console.warn(`[capture] dropped undecodable ${kind} frame ${m.frameId}: ${String(err)}`);
    }
  });

  return {
    kind,
    onFrame(cb) {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onControl(cb) {
      controlCbs.add(cb);
      return () => controlCbs.delete(cb);
    },
    stats: () => ({ framesDecoded, decodeErrors }),
    close() {
      unsubscribe();
      frameCbs.clear();
      controlCbs.clear();
    },
  };
}

/** The input selector: one place that maps a kind to its adapter. */
export function createCaptureSource(kind: CaptureInputKind, hub: PortHub): CaptureSource {
  switch (kind) {
    case 'live':
    case 'recorded':
      return createPortCaptureSource(hub, kind);
    case 'ndi':
      // Reserved. See docs/decisions/0005-stage2-transport.md (revisit conditions).
      throw new Error('NDI input is not implemented');
  }
}

/** Live iPhone link over the frame port (owns its own hub). */
export function createLiveCaptureSource(ports: FramePortProvider): CaptureSource {
  return createCaptureSource('live', createPortHub(ports));
}

/** Recorded clip playback over the frame port (owns its own hub). */
export function createRecordedCaptureSource(ports: FramePortProvider): CaptureSource {
  return createCaptureSource('recorded', createPortHub(ports));
}
