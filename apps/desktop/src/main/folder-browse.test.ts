import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkNewTarget,
  checkOpenTarget,
  createFolder,
  defaultPlaces,
  listFolders,
} from './folder-browse';

const tmp = mkdtempSync(join(tmpdir(), 'rr-ui04-browse-'));
const names = (r: Awaited<ReturnType<typeof listFolders>>) =>
  r.ok ? r.listing.entries.map((e) => e.name) : null;

beforeAll(() => {
  mkdirSync(join(tmp, 'b-plain'));
  mkdirSync(join(tmp, 'A-proj'));
  writeFileSync(join(tmp, 'A-proj', 'project.json'), '{}');
  mkdirSync(join(tmp, '.hidden'));
  writeFileSync(join(tmp, 'a-file.txt'), 'x');
  mkdirSync(join(tmp, 'target'));
  symlinkSync(join(tmp, 'target'), join(tmp, 'link-to-target'));
  symlinkSync(join(tmp, 'a-file.txt'), join(tmp, 'link-to-file'));
  symlinkSync(join(tmp, 'gone'), join(tmp, 'dangling'));
  // a loop: loop-a -> loop-b -> loop-a
  symlinkSync(join(tmp, 'loop-b'), join(tmp, 'loop-a'));
  symlinkSync(join(tmp, 'loop-a'), join(tmp, 'loop-b'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('listFolders (UI04)', () => {
  it('lists folders only, sorted, marks projects and links, hides dot folders', async () => {
    const r = await listFolders(tmp);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(names(r)).toEqual(['A-proj', 'b-plain', 'link-to-target', 'target']);
    const byName = Object.fromEntries(r.listing.entries.map((e) => [e.name, e]));
    expect(byName['A-proj']).toMatchObject({ project: true, link: false });
    expect(byName['b-plain']).toMatchObject({ project: false, link: false });
    expect(byName['link-to-target']).toMatchObject({ link: true });
    expect(r.listing.truncated).toBeNull();
    expect(r.listing.parent).not.toBeNull();
  });

  it('shows hidden folders only when asked', async () => {
    expect(names(await listFolders(tmp, { showHidden: true }))).toContain('.hidden');
    expect(names(await listFolders(tmp))).not.toContain('.hidden');
  });

  it('skips dangling and looping links inside a listing, never lists files', async () => {
    const n = names(await listFolders(tmp))!;
    for (const bad of ['dangling', 'loop-a', 'loop-b', 'link-to-file', 'a-file.txt'])
      expect(n).not.toContain(bad);
  });

  it('refuses a symlink loop as the folder itself', async () => {
    const r = await listFolders(join(tmp, 'loop-a'));
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toMatch(/loop/);
  });

  it('answers the canonical path of a link, so links never grow a path', async () => {
    const r = await listFolders(join(tmp, 'link-to-target'));
    expect(r.ok && r.listing.path.endsWith('target')).toBe(true);
    expect(r.ok && r.listing.path).not.toContain('link-to-target');
  });

  it('refuses relative paths, files and missing folders with a reason', async () => {
    expect(await listFolders('rel/dir')).toMatchObject({ ok: false });
    expect(await listFolders(join(tmp, 'a-file.txt'))).toMatchObject({ ok: false });
    expect(await listFolders(join(tmp, 'nope'))).toMatchObject({ ok: false });
  });

  it('is bounded: the folder limit, the scan limit and the time limit mark `truncated`', async () => {
    const big = join(tmp, 'big');
    mkdirSync(big);
    for (let i = 0; i < 12; i++) mkdirSync(join(big, `d${String(i).padStart(2, '0')}`));
    const cut = await listFolders(big, { maxFolders: 5 });
    expect(cut.ok && cut.listing.entries).toHaveLength(5);
    expect(cut.ok && cut.listing.truncated).toBe('entries');
    const scan = await listFolders(big, { maxScanned: 3 });
    expect(scan.ok && scan.listing.truncated).toBe('entries');
    const slow = await listFolders(big, { timeLimitMs: -1 });
    expect(slow.ok && slow.listing.truncated).toBe('time');
    const all = await listFolders(big);
    expect(all.ok && all.listing.entries).toHaveLength(12);
  });

  it('the file system root has no parent', async () => {
    const r = await listFolders(parse(tmp).root);
    expect(r.ok && r.listing.parent).toBeNull();
  });
});

describe('createFolder / targets (UI04)', () => {
  it('creates a folder, never over an existing name, never with a path in the name', async () => {
    const made = await createFolder(tmp, ' fresh ');
    expect(made).toEqual({ ok: true, path: expect.stringMatching(/fresh$/) });
    expect(names(await listFolders(tmp))).toContain('fresh');
    expect(await createFolder(tmp, 'fresh')).toMatchObject({ ok: false });
    expect(await createFolder(tmp, 'a-file.txt')).toMatchObject({ ok: false });
    for (const bad of ['', '..', 'a/b', 'a\\b', 'x:y', 'trail.', 'nul\u0000'])
      expect(await createFolder(tmp, bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect(await createFolder(join(tmp, 'missing'), 'x')).toMatchObject({ ok: false });
  });

  it('Open takes an existing folder, New takes a new or empty one', async () => {
    expect(await checkOpenTarget(join(tmp, 'A-proj'))).toMatchObject({ ok: true });
    expect(await checkOpenTarget(join(tmp, 'a-file.txt'))).toMatchObject({ ok: false });
    expect(await checkNewTarget(join(tmp, 'brand-new'))).toMatchObject({ ok: true });
    expect(await checkNewTarget(join(tmp, 'fresh'))).toMatchObject({ ok: true }); // empty
    expect(await checkNewTarget(join(tmp, 'A-proj'))).toMatchObject({ ok: false }); // not empty
    expect(await checkNewTarget(join(tmp, 'a-file.txt'))).toMatchObject({ ok: false });
    expect(await checkNewTarget(join(tmp, 'no-parent', 'x'))).toMatchObject({ ok: false });
  });

  it('quick places: home first, only the folders that exist', async () => {
    mkdirSync(join(tmp, 'Documents'));
    const p = await defaultPlaces(tmp, 'linux');
    expect(p.map((x) => x.name)).toEqual(['Home', 'Documents']);
  });
});
