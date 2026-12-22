import { describe, expect, it } from 'vitest';
import type { ExportReport } from '../../../shared/export/report';
import { createExportConfirm, requestExportConfirm } from './export-confirm';

const report = (ok: boolean) => ({ ok, scene: 'main' }) as ExportReport;

describe('export confirm step (F6-R2 spec-4)', () => {
  it('resolves the choice; a stopping report never resolves to write', async () => {
    const s = createExportConfirm();
    const go = requestExportConfirm(s, report(true));
    expect(s.current?.report.ok).toBe(true);
    s.current!.resolve(true);
    expect(await go).toBe(true);
    expect(s.current).toBeNull();
    const stop = requestExportConfirm(s, report(false));
    s.current!.resolve(true);
    expect(await stop).toBe(false);
  });
  it('a second request cancels the first', async () => {
    const s = createExportConfirm();
    const first = requestExportConfirm(s, report(true));
    const second = requestExportConfirm(s, report(true));
    expect(await first).toBe(false);
    s.current!.resolve(true);
    expect(await second).toBe(true);
  });
});
