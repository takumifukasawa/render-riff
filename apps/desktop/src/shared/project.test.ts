import { describe, expect, it } from 'vitest';
import {
  PROJECT_FILE,
  PROJECT_FILE_KIND,
  PROJECT_FILE_VERSION,
  MAX_PROJECT_FILE_BYTES,
  newProject,
  parseProjectFile,
  projectNameFromFolder,
  serializeProjectFile,
  validateProject,
} from './project';

describe('project.json (PJ01, decision 0016)', () => {
  it('is a versioned envelope like the scene file', () => {
    const text = serializeProjectFile(newProject('Sample'));
    expect(PROJECT_FILE).toBe('project.json');
    expect(JSON.parse(text)).toEqual({
      kind: PROJECT_FILE_KIND,
      version: PROJECT_FILE_VERSION,
      project: { name: 'Sample', settings: {} },
    });
    expect(text.endsWith('\n')).toBe(true);
    expect(parseProjectFile(text)).toEqual({ ok: true, project: newProject('Sample') });
  });

  it('keeps unknown settings keys (room for later settings)', () => {
    const text = JSON.stringify({
      kind: PROJECT_FILE_KIND,
      version: 1,
      project: { name: 'A', settings: { future: { x: 1 } } },
    });
    expect(parseProjectFile(text)).toEqual({
      ok: true,
      project: { name: 'A', settings: { future: { x: 1 } } },
    });
  });

  it('refuses corrupt, foreign, newer or invalid files with a problem', () => {
    const cases: [string, RegExp][] = [
      ['{', /not JSON/],
      ['[]', /not a render-riff project file/],
      [JSON.stringify({ kind: 'render-riff.scene', version: 1 }), /not a render-riff project/],
      [
        JSON.stringify({ kind: PROJECT_FILE_KIND, version: 2, project: newProject('a') }),
        /newer file version 2/,
      ],
      [
        JSON.stringify({ kind: PROJECT_FILE_KIND, version: 0, project: newProject('a') }),
        /unknown file version/,
      ],
      [
        JSON.stringify({
          kind: PROJECT_FILE_KIND,
          version: 1,
          project: { name: '', settings: {} },
        }),
        /name/,
      ],
      [
        JSON.stringify({
          kind: PROJECT_FILE_KIND,
          version: 1,
          project: { name: 'a', settings: 3 },
        }),
        /settings/,
      ],
      [JSON.stringify({ kind: PROJECT_FILE_KIND, version: 1 }), /project/],
    ];
    for (const [text, problem] of cases) {
      const r = parseProjectFile(text);
      expect(r.ok, text).toBe(false);
      if (!r.ok) expect(r.problem).toMatch(problem);
    }
    expect(parseProjectFile('x'.repeat(MAX_PROJECT_FILE_BYTES + 1)).ok).toBe(false);
  });

  it('validates the name: non-empty, at most 128 chars, no control characters', () => {
    expect(validateProject({ name: 'My show 2026', settings: {} }).ok).toBe(true);
    expect(validateProject({ name: 'a'.repeat(129), settings: {} }).ok).toBe(false);
    expect(validateProject({ name: 'a\nb', settings: {} }).ok).toBe(false);
    expect(validateProject({ name: 3, settings: {} }).ok).toBe(false);
    expect(validateProject(null).ok).toBe(false);
  });

  it('a folder without project.json is named after the folder', () => {
    expect(projectNameFromFolder('/x/y/My Show')).toBe('My Show');
    expect(projectNameFromFolder('C:\\work\\Show\\')).toBe('Show');
    expect(projectNameFromFolder('/')).toBe('Project');
    expect(projectNameFromFolder('/x/' + 'a'.repeat(200))).toHaveLength(128);
  });
});
