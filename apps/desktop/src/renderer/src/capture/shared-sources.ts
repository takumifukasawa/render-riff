/**
 * One frame-port consumer per window. The frame port is single-consumer (`requestFramePort`
 * hands over one port), so every renderer module must get its sources from here instead of
 * calling `createLiveCaptureSource` / `windowFramePorts` itself. Live and recorded frames arrive
 * on the same port; `getCaptureSource(kind)` returns a cached source per kind over one shared hub.
 */
import type { CaptureInputKind } from '../../../shared/capture';
import {
  createCaptureSource,
  createPortHub,
  windowFramePorts,
  type CaptureSource,
  type PortHub,
} from './capture-source';

let hub: PortHub | null = null;
const sources = new Map<CaptureInputKind, CaptureSource>();

/** The window's shared hub; null without the preload API. */
export function getCaptureHub(): PortHub | null {
  const api = window.api?.capture;
  if (!api) return null;
  hub ??= createPortHub(windowFramePorts(api));
  return hub;
}

/** The window's source of this kind (created once); null without the preload API. */
export function getCaptureSource(kind: CaptureInputKind): CaptureSource | null {
  const cached = sources.get(kind);
  if (cached) return cached;
  const h = getCaptureHub();
  if (!h) return null;
  const raw = createCaptureSource(kind, h);
  // A closed source is dead (it unsubscribed from the hub): do not hand it out again.
  const s: CaptureSource = {
    ...raw,
    close() {
      raw.close();
      if (sources.get(kind) === s) sources.delete(kind);
    },
  };
  sources.set(kind, s);
  return s;
}
