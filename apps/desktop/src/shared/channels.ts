/** IPC channel names shared by main, preload and renderer. */
export const CHANNELS = {
  sketchLoad: 'sketch:load',
  sketchSave: 'sketch:save',
  sketchExternalChange: 'sketch:external-change',
} as const;
