import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { encodeMeasureLine } from '../shared/measure-protocol';
import { createMeasureWriter } from './measure-writer';

describe('measure writer', () => {
  it('writes the result line to the output path (creating dirs) and quits once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-measure-'));
    const out = join(dir, 'nested', 'r.json');
    const quit = vi.fn();
    const onLine = createMeasureWriter(out, quit);
    onLine('[engine] something else');
    expect(quit).not.toHaveBeenCalled();
    onLine(encodeMeasureLine({ ok: true }));
    onLine(encodeMeasureLine({ ok: false }));
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ ok: true });
    expect(quit).toHaveBeenCalledTimes(1);
  });
});
