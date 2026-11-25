import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/** Snapshot of the native capture state. Mirrors RcamCapturePlugin.swift `statusPayload`. */
export interface CaptureStatus {
  capturing: boolean;
  /** none | connecting | connected (S05 fills this in; the scaffold always reports none). */
  connection: 'none' | 'connecting' | 'connected';
  fps: number;
  /** ARKit ARCamera.TrackingState, flattened to a string. */
  tracking: 'unavailable' | 'normal' | 'limited' | 'notAvailable';
  depthAvailable: boolean;
  /** Monotonic heartbeat counter; proves the bridge event path works. */
  heartbeat: number;
}

/** S02 spike report event: `json` is the full report (see docs/references/arkit-iphone16pro.md). */
export interface SpikeReportEvent {
  json: string;
  progress: string;
  final?: boolean;
}

export interface RcamCapturePlugin {
  spikeAuto(options?: { seconds?: number }): Promise<{ started: boolean }>;
  spikeRun(options: {
    mode: 'depth' | 'depthPerson';
    seconds?: number;
  }): Promise<{ started: boolean }>;
  getReport(): Promise<{ json: string; progress: string; autoRequested?: boolean }>;
  addListener(
    eventName: 'report',
    listener: (e: SpikeReportEvent) => void,
  ): Promise<PluginListenerHandle>;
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
  connection: 'none',
  fps: 0,
  tracking: 'unavailable',
  depthAvailable: false,
  heartbeat: 0,
};

export const RcamCapture = registerPlugin<RcamCapturePlugin>('RcamCapture');
