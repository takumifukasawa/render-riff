/** IPC channel names shared by main, preload and renderer. */
export const CHANNELS = {
  compile: 'compiler:compile',
  sketchLoad: 'sketch:load',
  sketchSave: 'sketch:save',
  sketchExternalChange: 'sketch:external-change',
  captureList: 'capture:list',
  captureConnect: 'capture:connect',
  captureDisconnect: 'capture:disconnect',
  /** main -> renderer: CaptureStatus. */
  captureStatus: 'capture:status',
  /** main -> preload: a MessagePort carrying frames from the capture utility. */
  capturePort: 'capture:port',
} as const;
