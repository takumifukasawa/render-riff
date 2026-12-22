import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkExportTarget } from './export-target';

let root = '';
let ctx = { projectDir: '', userDataDir: '' };
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'rr-export-target-')));
  ctx = { projectDir: join(root, 'project'), userDataDir: join(root, 'user-data') };
  await mkdir(ctx.projectDir);
  await mkdir(ctx.userDataDir);
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('checkExportTarget', () => {
  it('accepts a new folder (its parent exists), an empty one and a previous export', async () => {
    expect(await checkExportTarget(join(root, 'site'), ctx)).toEqual({
      ok: true,
      path: join(root, 'site'),
    });
    await mkdir(join(root, 'empty'));
    expect(await checkExportTarget(join(root, 'empty'), ctx)).toMatchObject({ ok: true });
    await mkdir(join(root, 'old'));
    await writeFile(join(root, 'old/export.json'), '{}');
    await writeFile(join(root, 'old/index.html'), '');
    expect(await checkExportTarget(join(root, 'old'), ctx)).toMatchObject({ ok: true });
  });

  it('refuses what the writer would refuse, with the reason for the browser', async () => {
    const reason = async (p: unknown) => {
      const r = await checkExportTarget(p, ctx);
      return r.ok ? null : r.reason;
    };
    expect(await reason('site')).toBe('The folder path must be absolute');
    expect(await reason(1)).toBe('The folder path must be absolute');
    expect(await reason(join(ctx.projectDir, 'export'))).toContain('inside the project');
    expect(await reason(ctx.projectDir)).toContain('inside the project');
    expect(await reason(join(ctx.userDataDir, 'x'))).toContain('inside the app data folder');
    expect(await reason(join(root, 'no-parent', 'site'))).not.toBeNull();
    await mkdir(join(root, 'full'));
    await writeFile(join(root, 'full/photo.jpg'), '');
    expect(await reason(join(root, 'full'))).toContain('not empty');
    expect(await reason(join(root, 'full/photo.jpg'))).toBe('That is a file, not a folder');
    // a link that leads into the project
    await symlink(ctx.projectDir, join(root, 'link'));
    expect(await reason(join(root, 'link', 'export'))).toContain('inside the project');
  });

  it("F6-R2: a folder holding only fallback media or a stopped run's temp folder counts as empty", async () => {
    await mkdir(join(root, 'fb'));
    await writeFile(join(root, 'fb/fallback.mp4'), '');
    expect(await checkExportTarget(join(root, 'fb'), ctx)).toMatchObject({ ok: true });
    await mkdir(join(root, 'stale/.rr-export.tmp'), { recursive: true });
    await writeFile(join(root, 'stale/.rr-export.tmp/x.js'), '');
    expect(await checkExportTarget(join(root, 'stale'), ctx)).toMatchObject({ ok: true });
  });
});
