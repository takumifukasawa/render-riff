// Only active when RENDER_RIFF_MEASURE_OUT is set (npm run measure): picks the renderer's
// `[measure-result]` console line, writes its JSON to that path, then asks the app to quit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { decodeMeasureLine } from '../shared/measure-protocol';

export function createMeasureWriter(outPath: string, quit: () => void): (line: string) => void {
  let done = false;
  return (line) => {
    const json = decodeMeasureLine(line);
    if (json === null || done) return;
    done = true;
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, json + '\n');
    quit();
  };
}
