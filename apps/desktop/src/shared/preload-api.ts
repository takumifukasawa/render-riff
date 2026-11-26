import type {
  CaptureCandidate,
  CaptureStatus,
  CaptureTarget,
  PlaybackStatus,
  RecordingInfo,
  RecordingStatus,
} from './capture';
import type { CompileRequest, CompileResponse } from './compiler-protocol';

/** Shape of `window.api` exposed by the preload script. Later tasks extend it. */
export interface SketchApi {
  load(name: string): Promise<string>;
  save(name: string, text: string): Promise<void>;
  /** Fires when the file changes on disk outside this app. Returns an unsubscribe function. */
  onExternalChange(cb: (change: { name: string; text: string }) => void): () => void;
}

export interface CaptureApi {
  /**
   * USB (usbmux) devices seen so far (starts USB discovery on first call). Wi-Fi (Bonjour)
   * devices are included, and Bonjour browsing started (which may raise the macOS Local Network
   * prompt), only with `includeWifi: true`.
   */
  list(opts?: { includeWifi?: boolean }): Promise<CaptureCandidate[]>;
  /** Connect (and keep reconnecting) to a target; replaces the previous one. */
  connect(target: CaptureTarget): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Record the live feed to `<userData>/recordings/<timestamp>.rrclip` (wire frames verbatim).
   * Stops by itself after `maxSeconds` (default 60). Rejects if already recording.
   */
  startRecording(opts?: { maxSeconds?: number }): Promise<RecordingStatus>;
  /** Finish the recording (writes the index) and return its final status. */
  stopRecording(): Promise<RecordingStatus>;
  /** Clips on disk, newest first. */
  listRecordings(): Promise<RecordingInfo[]>;
  /**
   * Play a clip through the same frame port as live (frames carry `source: 'recorded'`), at the
   * original pace. While it plays, live frames are not forwarded. Replaces a running playback.
   */
  play(opts: { file: string; loop: boolean }): Promise<PlaybackStatus>;
  stopPlayback(): Promise<PlaybackStatus>;
  pausePlayback(paused: boolean): Promise<PlaybackStatus>;
  /** Make `index` the next frame played (paused: emit it now). */
  seekPlayback(index: number): Promise<PlaybackStatus>;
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
