import type { CaptureCandidate, CaptureStatus, CaptureTarget } from './capture';
import type { CompileRequest, CompileResponse } from './compiler-protocol';

/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface SketchApi {
  load(name: string): Promise<string>;
  save(name: string, text: string): Promise<void>;
  /** Fires when the file changes on disk outside this app. Returns an unsubscribe function. */
  onExternalChange(cb: (change: { name: string; text: string }) => void): () => void;
}

export interface CaptureApi {
  /** USB (usbmux) and Bonjour devices seen so far (starts discovery on first call). */
  list(): Promise<CaptureCandidate[]>;
  /** Connect (and keep reconnecting) to a target; replaces the previous one. */
  connect(target: CaptureTarget): Promise<void>;
  disconnect(): Promise<void>;
  /** Status pushes (state changes immediately, stats about twice a second). Returns unsubscribe. */
  onStatus(cb: (s: CaptureStatus) => void): () => void;
  /**
   * Ask for the frame MessagePort. It is delivered to the page as a window `message` event
   * `{ type: CAPTURE_PORT_TAG }` with the port in `event.ports[0]`, now and again after every
   * page load or capture-utility restart.
   */
  requestFramePort(): void;
}

export interface PreloadApi {
  versions: { electron: string; chrome: string };
  compiler: {
    /** Only (sketchPath, fragmentId, code, revision) crosses; the reply echoes the revision. */
    compile(req: CompileRequest): Promise<CompileResponse>;
  };
  sketch: SketchApi;
  capture: CaptureApi;
}
