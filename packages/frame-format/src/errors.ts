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

export type FrameFormatError = Error & {
  name: 'FrameFormatError';
  readonly code: FrameFormatErrorCode;
};

export function createFrameFormatError(
  code: FrameFormatErrorCode,
  message: string,
): FrameFormatError {
  const e = new Error(`${code}: ${message}`) as Error & {
    name: 'FrameFormatError';
    code: FrameFormatErrorCode;
  };
  e.name = 'FrameFormatError';
  e.code = code;
  return e;
}

export function isFrameFormatError(e: unknown): e is FrameFormatError {
  return e instanceof Error && e.name === 'FrameFormatError' && 'code' in e;
}
