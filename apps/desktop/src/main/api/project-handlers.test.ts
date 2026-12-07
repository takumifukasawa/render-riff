import { describe, expect, it, vi } from 'vitest';
import { API_METHODS } from '../../shared/api/methods';
import type { ProjectWriteTypesResult } from '../../shared/api/methods-project';
import { registerProjectHandlers } from './project-handlers';
import { createApiRouter, routeApiCall } from './router';

const result: ProjectWriteTypesResult = {
  dir: '/p/.render-riff/types',
  modules: ['render-riff/vfx'],
  skipped: [],
  files: ['core/index.d.ts'],
  tsconfig: 'kept',
  gitignoreHint: null,
};

function setup(writeTypes: () => Promise<ProjectWriteTypesResult>) {
  const router = createApiRouter({ methods: API_METHODS, callWindow: async () => null });
  registerProjectHandlers(router, { writeTypes });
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
