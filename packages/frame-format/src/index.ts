export const FRAME_FORMAT_VERSION = 0;

/** Placeholder until stage 2 defines the real frame format. */
export interface FrameHeader {
  version: number;
  width: number;
  height: number;
}
