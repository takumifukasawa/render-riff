import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  RemoteInputMessage,
  RemoteOpenMessage,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
} from '@render-riff/frame-format';

/**
 * Snapshot of the native capture + stream state. Mirrors RcamCapturePlugin.swift `statusPayload`.
 * Only control and status cross the Capacitor bridge; frames go over TCP straight to the Mac.
 */
/** On-device preview mode (native Metal layer behind the web view). */
export type PreviewMode = 'rgb' | 'depth' | 'mask' | 'confidence' | 'off';
export const PREVIEW_MODES: readonly PreviewMode[] = ['rgb', 'depth', 'mask', 'confidence', 'off'];

export interface PreviewState {
  mode: PreviewMode;
  /** Depth colormap range in metres (native clamps: 0..10, far >= near + 0.1). */
  near: number;
  far: number;
  /** Person-mask overlay strength 0..1 (mode `mask`). */
  maskAlpha: number;
}

export interface PreviewOptions {
  mode?: PreviewMode;
  near?: number;
  far?: number;
  maskAlpha?: number;
}

export interface CaptureStatus {
  capturing: boolean;
  /** ARKit interrupted the session (camera taken away): capturing but no frames flow. */
  interrupted: boolean;
  /** Connections closed because a live client was already connected (single client; see decision 0006). */
  rejectedConnections: number;
  /** TCP listener / client state. */
  connection: 'stopped' | 'starting' | 'listening' | 'failed' | 'connected';
  /** Fixed device port (StreamPort.tcp). */
  port: number;
  /** Connected peer `host:port`, when connected. */
  peer?: string;
  /** usb (loopback via usbmux) | wifi, when detectable. */
  link?: 'usb' | 'wifi';
  /** Wi-Fi IPv4 address of the phone (manual connect fallback); only present while Wi-Fi is enabled. */
  address?: string;
  /** "Wi-Fi (insecure)" switch (decision 0006), persisted on the phone. Default false = USB only. */
  wifiEnabled: boolean;
  /** Links the running listener can serve: `usb` (loopback), plus `wifi` when enabled. Empty while not listening. */
  listeners: ('usb' | 'wifi')[];
  /** Frames sent per second (encoded). */
  fps: number;
  /** ARKit frame rate. */
  sourceFps: number;
  targetFps: number;
  framesSent: number;
  framesDropped: number;
  framesWithoutDepth: number;
  queueDepth: number;
  /** ARKit ARCamera.TrackingState, flattened to a string. */
  tracking: 'unavailable' | 'normal' | 'limited' | 'notAvailable';
  trackingReason?: string;
  depthAvailable: boolean;
  /** active | unsupported (sceneDepth-only fallback) | off (disabled by config). */
  personMask: 'active' | 'unsupported' | 'off';
  /** e.g. "960x720 q0.7" */
  rgb: string;
  sessionId: string;
  thermal: string;
  /** Current native preview settings. */
  preview: PreviewState;
  error?: string;
}

/**
 * `remoteConnection` event: a Mac connected / went away (sent on every change). While the remote screen is open
 * (`remoteOpen` true, the last `remoteOpen` sent through `sendRemote`), the native side has already re-sent
 * `remoteOpen {open: true}` on connect; the WebView does not need to.
 */
export interface RemoteConnectionEvent {
  connected: boolean;
  link?: 'usb' | 'wifi';
  remoteOpen: boolean;
}

/** Messages the device may send to the Mac (docs/plans/active/f5-iphone-control.md "どうつなぐか"). */
export type RemoteOutgoing = RemoteOpenMessage | RemoteInputMessage;

export interface RcamCapturePlugin {
  start(): Promise<CaptureStatus>;
  stop(): Promise<CaptureStatus>;
  getStatus(): Promise<CaptureStatus>;
  /** Partial update; the native side clamps. Never carries pixels (the preview is rendered natively). */
  setPreview(options: PreviewOptions): Promise<CaptureStatus>;
  /** Persistent Wi-Fi switch. On: all-interfaces listener + Bonjour; off: loopback-only (USB), no Bonjour. */
  setWifiEnabled(options: { enabled: boolean }): Promise<CaptureStatus>;
  /**
   * Send one remote message to the Mac. `sent: false` while no Mac is connected (dropped, not queued; disconnected
   * input is discarded by design). Writes-only `remoteInput`s with the same set of ids replace a still-unsent one on a
   * slow link (latest value wins); inputs with `press` / `action` are always delivered in order. Rejects a kind other
   * than remoteOpen / remoteInput, a malformed message, or one over 64 KiB.
   */
  sendRemote(message: RemoteOutgoing): Promise<{ sent: boolean }>;
  addListener(
    eventName: 'status',
    listener: (status: CaptureStatus) => void,
  ): Promise<PluginListenerHandle>;
  /** Surface for `rev` from the Mac (possibly one of `parts`). */
  addListener(
    eventName: 'remoteSurface',
    listener: (message: RemoteSurfaceMessage) => void,
  ): Promise<PluginListenerHandle>;
  /** Changed values (10 Hz) from the Mac. */
  addListener(
    eventName: 'remoteValues',
    listener: (message: RemoteValuesMessage) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'remoteConnection',
    listener: (event: RemoteConnectionEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export const initialStatus: CaptureStatus = {
  capturing: false,
  interrupted: false,
  rejectedConnections: 0,
  connection: 'stopped',
  port: 47800,
  wifiEnabled: false,
  listeners: [],
  fps: 0,
  sourceFps: 0,
  targetFps: 30,
  framesSent: 0,
  framesDropped: 0,
  framesWithoutDepth: 0,
  queueDepth: 0,
  tracking: 'unavailable',
  depthAvailable: false,
  personMask: 'off',
  rgb: '960x720 q0.7',
  sessionId: '',
  thermal: 'nominal',
  preview: { mode: 'rgb', near: 0.2, far: 4, maskAlpha: 0.5 },
};

export const RcamCapture = registerPlugin<RcamCapturePlugin>('RcamCapture');
