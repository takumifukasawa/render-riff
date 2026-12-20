import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOutputSmokeWait,
  OUTPUT_SCRIPT_TIMEOUT_MS,
  parseOutputSmokeLine,
  prepareSmokeProject,
  SMOKE_PROJECT_SCRIPTS,
} from './smoke-output';

describe('PK1 output script smoke: the renderer line', () => {
  it('ok is no problem, failed(...) is the problem, anything else is not the line', () => {
    expect(parseOutputSmokeLine('[smoke-output] ok gen=1 files=2 components=1')).toBeNull();
    expect(parseOutputSmokeLine('[smoke-output] failed(Failed to fetch)')).toBe('Failed to fetch');
    expect(parseOutputSmokeLine('[smoke-output] garbage')).toBe('unreadable line: garbage');
    expect(parseOutputSmokeLine('[scripts] something')).toBeUndefined();
    expect(parseOutputSmokeLine('')).toBeUndefined();
  });
});

describe('PK1 output script smoke: waiting for the line', () => {
  afterEach(() => vi.useRealTimers());

  it('settles on the first smoke line and ignores other console lines', async () => {
    const w = createOutputSmokeWait(1000);
    w.feed('[webgpu-smoke] adapter');
    w.feed('[smoke-output] ok gen=1 files=2 components=1');
    w.feed('[smoke-output] failed(late)');
    await expect(w.result).resolves.toBeNull();
  });

  it('a failure of the window settles it with the reason', async () => {
    const w = createOutputSmokeWait(1000);
    w.fail('renderer gone (crashed)');
    w.feed('[smoke-output] ok');
    await expect(w.result).resolves.toBe('renderer gone (crashed)');
  });

  it('times out when the output never reports', async () => {
    vi.useFakeTimers();
    const w = createOutputSmokeWait(5000);
    vi.advanceTimersByTime(5000);
    await expect(w.result).resolves.toBe('no report from the output window within 5 s');
  });

  it('the default timeout is bounded below the app smoke timer', () => {
    expect(OUTPUT_SCRIPT_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(OUTPUT_SCRIPT_TIMEOUT_MS).toBeLessThanOrEqual(25_000);
  });
});

describe('PK1 output script smoke: the project', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('copies the sample project and adds the smoke scripts under scripts/', async () => {
    dir = await mkdtemp(join(tmpdir(), 'rr-pk1-test-'));
    const sample = join(dir, 'sample');
    await mkdir(join(sample, 'default'), { recursive: true });
    await writeFile(join(sample, 'project.json'), '{"kind":"render-riff.project"}');
    await writeFile(join(sample, 'default', 'a.glsl'), 'x');
    const dest = join(dir, 'project');
    await prepareSmokeProject(sample, dest);
    expect(await readFile(join(dest, 'project.json'), 'utf8')).toContain('render-riff.project');
    expect(await readFile(join(dest, 'default', 'a.glsl'), 'utf8')).toBe('x');
    const files = Object.keys(SMOKE_PROJECT_SCRIPTS);
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      expect(f.startsWith('scripts/')).toBe(true);
      expect(await readFile(join(dest, f), 'utf8')).toBe(SMOKE_PROJECT_SCRIPTS[f]);
    }
  });

  it('the scripts import the API by name and each other relatively (both rewrites are used)', () => {
    const all = Object.values(SMOKE_PROJECT_SCRIPTS).join('\n');
    expect(all).toContain("from 'render-riff'");
    expect(all).toMatch(/from '\.\/[a-z-]+'/);
    expect(all).toContain('defineComponent');
  });
});
