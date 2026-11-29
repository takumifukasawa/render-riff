import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_RECENT_PROJECTS,
  clearRecentProjects,
  removeMissingProjects,
  removeRecentProject,
  PROJECTS_FILE,
  emptyProjects,
  parseProjects,
  projectsPath,
  readProjectsSync,
  recordOpenedProject,
  serializeProjects,
  writeProjects,
} from './projects-file';

const a = resolve('/p/a');
const b = resolve('/p/b');

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-projects-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('projects.json in userData (PJ01: recent list + last)', () => {
  it('lives in userData', () => {
    expect(PROJECTS_FILE).toBe('projects.json');
    expect(projectsPath('/u')).toBe(join('/u', 'projects.json'));
  });

  it('recording an open puts it first, dedups, sets last, caps the list', () => {
    let p = recordOpenedProject(emptyProjects(), a);
    p = recordOpenedProject(p, b);
    p = recordOpenedProject(p, a);
    expect(p).toEqual({ last: a, recent: [a, b] });
    for (let i = 0; i < MAX_RECENT_PROJECTS + 5; i++)
      p = recordOpenedProject(p, resolve(`/q/${i}`));
    expect(p.recent).toHaveLength(MAX_RECENT_PROJECTS);
    expect(p.recent[0]).toBe(resolve(`/q/${MAX_RECENT_PROJECTS + 4}`));
    expect(() => recordOpenedProject(p, 'relative/dir')).toThrow(/absolute/);
  });

  it('round-trips; a corrupt / foreign / newer file reads as empty; bad entries are dropped', () => {
    const p = recordOpenedProject(recordOpenedProject(emptyProjects(), a), b);
    expect(parseProjects(serializeProjects(p))).toEqual(p);
    expect(parseProjects('{')).toEqual(emptyProjects());
    expect(parseProjects('{"kind":"x"}')).toEqual(emptyProjects());
    expect(
      parseProjects(
        JSON.stringify({ kind: 'render-riff.projects', version: 9, last: a, recent: [a] }),
      ),
    ).toEqual(emptyProjects());
    expect(
      parseProjects(
        JSON.stringify({
          kind: 'render-riff.projects',
          version: 1,
          last: 'rel',
          recent: [a, 'rel', 3, a, b],
        }),
      ),
    ).toEqual({ last: null, recent: [a, b] });
  });

  it('reads sync (missing = empty) and writes atomically', async () => {
    const dir = tmp();
    const file = projectsPath(dir);
    expect(readProjectsSync(file)).toEqual(emptyProjects());
    const p = recordOpenedProject(emptyProjects(), a);
    await writeProjects(file, p);
    expect(readProjectsSync(file)).toEqual(p);
    expect(JSON.parse(readFileSync(file, 'utf8')).kind).toBe('render-riff.projects');
    writeFileSync(file, 'x'.repeat(1024 * 1024));
    expect(readProjectsSync(file)).toEqual(emptyProjects()); // oversized
  });
});

describe('PJ02: editing the recent list', () => {
  const c = resolve('/p/c');
  const p = { last: a, recent: [a, b, c] };
  it('removes one entry and keeps last', () => {
    expect(removeRecentProject(p, b)).toEqual({ last: a, recent: [a, c] });
    expect(removeRecentProject(p, resolve('/p/x'))).toEqual(p);
  });
  it('clears the list and keeps last', () => {
    expect(clearRecentProjects(p)).toEqual({ last: a, recent: [] });
  });
  it('drops the missing folders only', () => {
    expect(removeMissingProjects(p, (d) => d !== b)).toEqual({ last: a, recent: [a, c] });
  });
});
