/**
 * Input adapter seam: every capture input (live link now, recorded file in S06, NDI later)
 * is a CaptureSource emitting decoded frames in the shared frame format. Rendering consumes
 * CaptureSource only, so adding an input never touches it.
 */
import {
  decodeFramePayload,
  type DecodedSection,
  type ErrorMessage,
  type FrameMeta,
  type StatusMessage,
} from '@render-riff/frame-format';
import { CAPTURE_PORT_TAG, type CapturePortOutbound } from '../../../shared/capture';
import type { CaptureApi } from '../../../shared/preload-api';

export interface CapturedFrame {
  meta: FrameMeta;
  /** Views into one ArrayBuffer per frame (no copy). */
  sections: DecodedSection[];
  /** Mac clock (ms since epoch) when the frame was read from the link. */
  receivedAt: number;
  /** device clock - Mac clock (ms) at that time, or null if unknown. */
  clockOffsetMs: number | null;
}

export interface CaptureSource {
  readonly kind: string;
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

/** CaptureSource over the frame port fed by the capture utility (live iPhone link). */
export function createLiveCaptureSource(ports: FramePortProvider): CaptureSource {
  const frameCbs = new Set<(f: CapturedFrame) => void>();
  const controlCbs = new Set<(m: StatusMessage | ErrorMessage) => void>();
  let port: MessagePort | null = null;
  let framesDecoded = 0;
  let decodeErrors = 0;

  const onPortMessage = (p: MessagePort, e: MessageEvent) => {
    if (p !== port) return;
    const m = e.data as CapturePortOutbound;
    if (m.type === 'control') {
      for (const cb of controlCbs) cb(m.message);
      return;
    }
    if (m.type !== 'frame') return;
    try {
      const frame = decodeFramePayload(new Uint8Array(m.payload));
      framesDecoded++;
      const out: CapturedFrame = {
        meta: frame.meta,
        sections: frame.sections,
        receivedAt: m.receivedAt,
        clockOffsetMs: m.clockOffsetMs,
      };
      for (const cb of frameCbs) cb(out);
    } catch (err) {
      decodeErrors++;
      console.warn(`[capture] dropped undecodable frame ${m.frameId}: ${String(err)}`);
    } finally {
      // Credit for the next frame, also after a failure (never stall the utility).
      p.postMessage({ type: 'ack', frameId: m.frameId });
    }
  };

  const unsubscribe = ports.subscribe((p) => {
    port?.close();
    port = p;
    p.onmessage = (e) => onPortMessage(p, e);
  });

  return {
    kind: 'live',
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
      port?.close();
      port = null;
      frameCbs.clear();
      controlCbs.clear();
    },
  };
}
