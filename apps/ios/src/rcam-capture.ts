import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/**
 * Snapshot of the native capture + stream state. Mirrors RcamCapturePlugin.swift `statusPayload`.
 * Only control and status cross the Capacitor bridge; frames go over TCP straight to the Mac.
 */
export interface CaptureStatus {
  capturing: boolean;
  /** TCP listener / client state. */
  connection: 'stopped' | 'starting' | 'listening' | 'failed' | 'connected';
  /** Fixed device port (StreamPort.tcp). */
  port: number;
  /** Connected peer `host:port`, when connected. */
  peer?: string;
  /** usb (loopback via usbmux) | wifi, when detectable. */
  link?: 'usb' | 'wifi';
  /** Wi-Fi IPv4 address of the phone (manual connect fallback). */
  address?: string;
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
  error?: string;
}

export interface RcamCapturePlugin {
  start(): Promise<CaptureStatus>;
  stop(): Promise<CaptureStatus>;
  getStatus(): Promise<CaptureStatus>;
  addListener(
    eventName: 'status',
    listener: (status: CaptureStatus) => void,
  ): Promise<PluginListenerHandle>;
}

export const initialStatus: CaptureStatus = {
  capturing: false,
  connection: 'stopped',
  port: 47800,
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
};

export const RcamCapture = registerPlugin<RcamCapturePlugin>('RcamCapture');
