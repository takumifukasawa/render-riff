// DG3: docs/design/guidelines/ stays free of this project (scripts/check-design-portable.mjs).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { designPortableViolations } from './check-design-portable.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** `<tmp>/design/guidelines` holding `files` ({ name: text }), plus a sibling project file */
function guidelines(files) {
  const root = mkdtempSync(join(tmpdir(), 'design-portable-'));
  roots.push(root);
  const dir = join(root, 'design', 'guidelines');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'design', 'project.md'), '# project\n');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('design guidelines are portable', () => {
  it('passes generic rules, links inside the folder and external URLs', () => {
    const dir = guidelines({
      'README.md':
        '# Rules\n\nSee [tokens](tokens.md#grey) and [vernia-ui](https://www.npmjs.com/package/vernia-ui).\n',
      'tokens.md': '# Tokens\n\n`controlHeight` 18 px.\n',
    });
    expect(designPortableViolations(dir)).toEqual([]);
  });

  it('fails the project name, a repository path, a decision number and the project token prefix', () => {
    const dir = guidelines({
      'a.md': [
        'In render-riff the bar is orange.',
        'See `apps/desktop/src/kit`.',
        '決定 0013 の下限。',
        'Uses var(--vj-size).',
        'Open the ui-lab page.',
        '',
      ].join('\n'),
    });
    const v = designPortableViolations(dir);
    expect(v).toHaveLength(5);
    expect(v[0]).toContain('a.md:1: the project name');
    expect(v[1]).toContain('a.md:2: a repository path');
    expect(v[2]).toContain('a.md:3: a decision number');
    expect(v[3]).toContain("a.md:4: the project's own token prefix");
    expect(v[4]).toContain('a.md:5: the project lab app');
    for (const line of v) expect(line).toContain('->');
  });

  it('fails a link that leaves the folder and a broken link', () => {
    const dir = guidelines({
      'a.md': 'See [project](../project.md) and [gone](missing.md).\n',
    });
    const v = designPortableViolations(dir);
    expect(v).toHaveLength(2);
    expect(v[0]).toContain('link leaves the guidelines folder (../project.md)');
    expect(v[1]).toContain('broken link (missing.md)');
  });

  it('passes the real docs/design/guidelines', () => {
    expect(designPortableViolations('docs/design/guidelines')).toEqual([]);
  });
});
