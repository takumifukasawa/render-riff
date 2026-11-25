export type FrameFormatErrorCode =
  | 'message-too-large'
  | 'truncated'
  | 'bad-header'
  | 'bad-magic'
  | 'unsupported-version'
  | 'bad-meta'
  | 'bad-section'
  | 'bad-control'
  | 'reader-failed';

export class FrameFormatError extends Error {
  readonly code: FrameFormatErrorCode;
  constructor(code: FrameFormatErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'FrameFormatError';
    this.code = code;
  }
}
