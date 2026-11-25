// Measurement result hand-off (renderer -> main) for `npm run measure`.
// The renderer prints one console line `MEASURE_PREFIX + JSON`; the main process
// (only when RENDER_RIFF_MEASURE_OUT is set) writes the JSON to that path and quits.
export const MEASURE_PREFIX = '[measure-result] ';

export function encodeMeasureLine(result: unknown): string {
  return MEASURE_PREFIX + JSON.stringify(result);
}

/** Returns the JSON text after the prefix, or null when the line is not a result line. */
export function decodeMeasureLine(line: string): string | null {
  return line.startsWith(MEASURE_PREFIX) ? line.slice(MEASURE_PREFIX.length) : null;
}
