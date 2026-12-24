import { describe, expect, it, vi } from 'vitest';
import { API_METHODS } from '../../shared/api/methods';
import type { AudioSnapshot } from '../../shared/audio-files';
import type { ProjectWriteTypesResult } from '../../shared/api/methods-project';
import { registerProjectHandlers } from './project-handlers';
import { createApiRouter, routeApiCall } from 'app-mcp-bridge/host';

const result: ProjectWriteTypesResult = {
  dir: '/p/.render-riff/types',
  modules: ['render-riff/vfx'],
  skipped: [],
  files: ['core/index.d.ts'],
  tsconfig: 'kept',
  gitignoreHint: null,
};

function setup(
  writeTypes: () => Promise<ProjectWriteTypesResult>,
  listAudio: () => Promise<AudioSnapshot> = async () => ({ seq: 1, files: [], truncated: false }),
) {
  const router = createApiRouter({ methods: API_METHODS, callWindow: async () => null });
  registerProjectHandlers(router, { writeTypes, listAudio });
  return router;
}

describe('project.writeTypes (SB04)', () => {
  it('is a main method of the catalogue without params', () => {
    const m = API_METHODS.find((x) => x.name === 'project.writeTypes');
    expect(m?.target).toBe('main');
    expect(m?.params).toMatchObject({ additionalProperties: false });
  });

  it('writes through the app writer and returns what it did', async () => {
    const write = vi.fn(async () => result);
    expect(await routeApiCall(setup(write), 'project.writeTypes', {})).toEqual(result);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown param', async () => {
    await expect(
      routeApiCall(
        setup(async () => result),
        'project.writeTypes',
        { all: true },
      ),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
  });

  it('a failed write is an internal error with the reason', async () => {
    const router = setup(async () => {
      throw new Error('EACCES');
    });
    await expect(routeApiCall(router, 'project.writeTypes', {})).rejects.toMatchObject({
      apiError: { code: 'internal', message: expect.stringContaining('EACCES') },
    });
  });
});

describe('project.listAudio (CA2)', () => {
  const snap: AudioSnapshot = {
    seq: 3,
    files: [{ file: 'audio/a.wav', name: 'a.wav', bytes: 10, mtimeMs: 5 }],
    truncated: false,
  };
  it('is a main method without params whose text names the formats advice', () => {
    const m = API_METHODS.find((x) => x.name === 'project.listAudio');
    expect(m?.target).toBe('main');
    expect(m?.params).toMatchObject({ additionalProperties: false });
    expect(m?.summary).toContain('audio.file');
    expect(m?.summary).toContain('wav, flac and ogg are recommended');
  });
  it('answers with the files, the folder and the formats (no seq)', async () => {
    const r = await routeApiCall(
      setup(
        async () => result,
        async () => snap,
      ),
      'project.listAudio',
      {},
    );
    expect(r).toEqual({
      dir: 'audio',
      formats: ['.wav', '.flac', '.ogg', '.mp3', '.m4a'],
      files: snap.files,
      truncated: false,
    });
  });
  it('refuses a param and reports a failed scan', async () => {
    await expect(
      routeApiCall(
        setup(async () => result),
        'project.listAudio',
        { all: 1 },
      ),
    ).rejects.toMatchObject({ apiError: { code: 'invalid' } });
    await expect(
      routeApiCall(
        setup(
          async () => result,
          async () => {
            throw new Error('EIO');
          },
        ),
        'project.listAudio',
        {},
      ),
    ).rejects.toMatchObject({ apiError: { code: 'internal' } });
  });
});
