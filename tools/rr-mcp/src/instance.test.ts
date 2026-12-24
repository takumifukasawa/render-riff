import { describe, expect, it } from 'vitest';
import { RENDER_RIFF_API_IDENTITY } from '../../../apps/desktop/src/main/api/app-identity';
import type { ApiInstance } from '../../../apps/desktop/src/main/api/discovery';
import { chooseInstance } from './instance';

const inst = (pid: number, over: Partial<ApiInstance> = {}): ApiInstance => ({
  kind: 'render-riff-instance',
  version: 1,
  pid,
  socket: `/tmp/rr-${pid}.sock`,
  token: 't',
  projectRoot: `/proj/${pid}`,
  worktreeRoot: null,
  appVersion: '0',
  apiVersion: 1,
  mode: 'dev',
  startedAt: pid,
  ...over,
});

describe('chooseInstance', () => {
  it('none: says so and suggests dev:bg (never launches)', () => {
    const r = chooseInstance(RENDER_RIFF_API_IDENTITY, [], { cwd: '/x' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/npm run dev:bg/);
  });

  it('the instance whose worktree root contains the cwd wins over others', () => {
    const a = inst(1, { worktreeRoot: '/work/a' });
    const b = inst(2, { worktreeRoot: '/work/b' });
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/b/apps/desktop' }),
    ).toEqual({
      ok: true,
      instance: b,
    });
  });

  it('project root contains the cwd too', () => {
    const a = inst(1, { projectRoot: '/proj/one' });
    const b = inst(2, { projectRoot: '/proj/two' });
    expect(chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/proj/two/sketch' })).toEqual({
      ok: true,
      instance: b,
    });
  });

  it('a sibling directory with the same prefix does not match', () => {
    const a = inst(1, { worktreeRoot: '/work/a' });
    const b = inst(2, { worktreeRoot: '/work/ab' });
    expect(chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/ab/x' })).toEqual({
      ok: true,
      instance: b,
    });
  });

  it('nested roots: the deepest one wins; a tie goes to the newest', () => {
    const outer = inst(1, { worktreeRoot: '/work' });
    const inner = inst(2, { worktreeRoot: '/work/sub' });
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [outer, inner], { cwd: '/work/sub/x' }),
    ).toEqual({
      ok: true,
      instance: inner,
    });
    const old = inst(3, { worktreeRoot: '/w', startedAt: 1 });
    const fresh = inst(4, { worktreeRoot: '/w', startedAt: 9 });
    expect(chooseInstance(RENDER_RIFF_API_IDENTITY, [old, fresh], { cwd: '/w' })).toEqual({
      ok: true,
      instance: fresh,
    });
  });

  it('no match: the only instance is taken', () => {
    const a = inst(1);
    expect(chooseInstance(RENDER_RIFF_API_IDENTITY, [a], { cwd: '/elsewhere' })).toEqual({
      ok: true,
      instance: a,
    });
  });

  it('no match, several: an error listing them with pid / roots', () => {
    const r = chooseInstance(
      RENDER_RIFF_API_IDENTITY,
      [inst(1), inst(2, { worktreeRoot: '/work/b' })],
      {
        cwd: '/elsewhere',
      },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain('1');
      expect(r.message).toContain('/work/b');
      expect(r.message).toMatch(/--instance/);
    }
  });

  it('cwd "/" (Claude Desktop): several are listed, never guessed, even one rooted at "/"', () => {
    const a = inst(1, { projectRoot: '/' });
    const b = inst(2, { projectRoot: '/' });
    for (const list of [
      [a, b],
      [a, inst(3)],
      [inst(3), inst(4)],
    ]) {
      const r = chooseInstance(RENDER_RIFF_API_IDENTITY, list, { cwd: '/' });
      expect(r.ok).toBe(false);
      if (!r.ok) for (const i of list) expect(r.message).toContain(`pid ${i.pid} `);
    }
    expect(chooseInstance(RENDER_RIFF_API_IDENTITY, [a], { cwd: '/' })).toEqual({
      ok: true,
      instance: a,
    });
  });

  it('--instance <pid> overrides the cwd', () => {
    const a = inst(1, { worktreeRoot: '/work/a' });
    const b = inst(2, { worktreeRoot: '/work/b' });
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/a', instance: '2' }),
    ).toEqual({
      ok: true,
      instance: b,
    });
  });

  it('--instance <path> picks by that path; unknown ones are errors', () => {
    const a = inst(1, { worktreeRoot: '/work/a' });
    const b = inst(2, { worktreeRoot: '/work/b' });
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/a', instance: '/work/b' }),
    ).toEqual({
      ok: true,
      instance: b,
    });
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/a', instance: '99' }).ok,
    ).toBe(false);
    expect(
      chooseInstance(RENDER_RIFF_API_IDENTITY, [a, b], { cwd: '/work/a', instance: '/nowhere' }).ok,
    ).toBe(false);
  });
});
