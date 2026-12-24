import { describe, expect, it } from 'vitest';
import { API_METHODS } from '../../shared/api/methods';
import { EXPORT_INTERNAL } from '../../shared/api/methods-export';
import type { ExportReport, ExportWindowInfo } from '../../shared/export/report';
import { registerExportHandlers } from './export-handlers';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

const info: ExportWindowInfo = {
  scene: 'main',
  shaders: { table: {}, problems: [] },
  settings: { resolution: '1080p', stage3: true, compiling: 0, functions: [], effects: [] },
};
const report = (dir: string | null) =>
  ({ ok: true, scene: 'main', written: dir === null ? null : { dir, files: 3 } }) as ExportReport;

function setup(gathered: unknown = info) {
  const calls: unknown[] = [];
  const router = createApiRouter({
    methods: API_METHODS,
    callWindow: async (role, method, params) => {
      calls.push([role, method, params]);
      return gathered;
    },
  });
  registerExportHandlers(router, {
    run: async (i, dir, opts) => {
      calls.push(['run', i.scene, dir]);
      if (opts?.shadersNow)
        calls.push(['shadersNow', Object.keys((await opts.shadersNow()).table)]);
      if (dir === '/boom') throw new Error('could not write the export folder: disk full');
      return report(dir);
    },
  });
  return { router, calls };
}

describe('export API handlers', () => {
  it('export.check gathers from the editor and writes nothing', async () => {
    const s = setup();
    expect(await routeApiCall(s.router, 'export.check', {})).toMatchObject({ written: null });
    expect(s.calls).toEqual([
      ['editor', EXPORT_INTERNAL.gather, { open: false }],
      ['run', 'main', null],
    ]);
  });
  it('export.run opens Stage 3 through the editor and releases it afterwards, also on a failed write (F6-11)', async () => {
    const s = setup();
    await routeApiCall(s.router, 'export.run', { dir: '/out' });
    // F6-R2: the run holds the view under its own lease and releases only that lease; the shader
    // table is asked again (without opening) right before the write
    expect(s.calls).toEqual([
      ['editor', EXPORT_INTERNAL.gather, { open: true, lease: 'api-1' }],
      ['run', 'main', '/out'],
      ['editor', EXPORT_INTERNAL.gather, { open: false }],
      ['shadersNow', []],
      ['editor', EXPORT_INTERNAL.release, { lease: 'api-1' }],
    ]);
    const f = setup();
    await expect(routeApiCall(f.router, 'export.run', { dir: '/boom' })).rejects.toBeDefined();
    expect(f.calls.at(-1)).toEqual(['editor', EXPORT_INTERNAL.release, { lease: 'api-1' }]);
  });
  it('export.run passes the folder; a bad dir, a bad answer and a write error are ApiErrors', async () => {
    const s = setup();
    expect(await routeApiCall(s.router, 'export.run', { dir: '/out' })).toMatchObject({
      written: { dir: '/out', files: 3 },
    });
    await expect(routeApiCall(s.router, 'export.run', {})).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    await expect(routeApiCall(s.router, 'export.run', { dir: '/out', x: 1 })).rejects.toMatchObject(
      {
        apiError: { code: 'invalid' },
      },
    );
    await expect(routeApiCall(s.router, 'export.run', { dir: '/boom' })).rejects.toMatchObject({
      apiError: { code: 'internal', message: 'could not write the export folder: disk full' },
    });
    await expect(
      routeApiCall(setup({ scene: 1 }).router, 'export.check', {}),
    ).rejects.toMatchObject({
      apiError: { code: 'internal' },
    });
  });
});
