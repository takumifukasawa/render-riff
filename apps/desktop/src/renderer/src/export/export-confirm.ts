/**
 * EDITOR window (F6-R2, plan f6-export "どう起動するか": フォルダを選ぶ → 報告を表示 → 書き出し):
 * the export's confirm step. `requestExportConfirm` shows the check report (problems, fit lines
 * (Q-F63), warnings, size) in an in-app dialog (UI04: no OS dialog) and resolves true when the
 * user chose Export. A report that stops the export can only be closed (false). Plain data +
 * functions; one open request (a second replaces the first, which resolves false).
 */
import { useSyncExternalStore } from 'react';
import type { ExportReport } from '../../../shared/export/report';

export type ExportConfirmRequest = { report: ExportReport; resolve: (go: boolean) => void };

export type ExportConfirmStore = {
  current: ExportConfirmRequest | null;
  listeners: Set<() => void>;
};

export const createExportConfirm = (): ExportConfirmStore => ({
  current: null,
  listeners: new Set(),
});

const notify = (s: ExportConfirmStore) => {
  for (const cb of [...s.listeners]) cb();
};

export function requestExportConfirm(
  s: ExportConfirmStore,
  report: ExportReport,
): Promise<boolean> {
  s.current?.resolve(false);
  return new Promise((resolve) => {
    const req: ExportConfirmRequest = {
      report,
      resolve: (go) => {
        if (s.current === req) s.current = null;
        resolve(go && report.ok);
        notify(s);
      },
    };
    s.current = req;
    notify(s);
  });
}

/** This page's store (one page = one window). */
export const pageExportConfirm = createExportConfirm();

export function useExportConfirm(
  s: ExportConfirmStore = pageExportConfirm,
): ExportConfirmRequest | null {
  return useSyncExternalStore(
    (cb) => (s.listeners.add(cb), () => void s.listeners.delete(cb)),
    () => s.current,
  );
}
