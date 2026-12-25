import { describe, expect, it } from 'vitest';
import { filesNamedInScripts, scriptAssetWarnings, stringLiterals } from './script-names';

describe('script-names (PA1)', () => {
  it('reads the string literals, not the comments', () => {
    const source = [
      `const a = 'gold'; // 'silver'`,
      '/* "iron"',
      ' "tin" */ const b = "http://x"; const c = `blob.glsl`;',
      'const d = `mat-${a}`;',
    ].join('\n');
    expect([...stringLiterals(source)].sort()).toEqual(['blob.glsl', 'gold', 'http://x']);
  });

  it('finds a file by its id, its file name or its path', () => {
    const files = [
      'materials/gold.material.json',
      'materials/red.material.json',
      'materials/gold.glsl',
      'sdf/blob.glsl',
      'vfx/sparks.vfx.json',
      'luts/warm.cube',
      'notes/gold',
    ];
    const scripts = [
      {
        path: 'scripts/a.ts',
        source: `m.material = 'gold'; s.map = "blob.glsl"; burst('sparks');`,
      },
      { path: 'scripts/b.ts', source: `use('luts/warm.cube', 'gold', 'redder', 'warm');` },
    ];
    expect(filesNamedInScripts(scripts, files)).toEqual([
      { path: 'luts/warm.cube', scripts: ['scripts/b.ts'] },
      { path: 'materials/gold.material.json', scripts: ['scripts/a.ts', 'scripts/b.ts'] },
      { path: 'sdf/blob.glsl', scripts: ['scripts/a.ts'] },
      { path: 'vfx/sparks.vfx.json', scripts: ['scripts/a.ts'] },
    ]);
  });

  it('a project without scripts gets no line', () => {
    expect(scriptAssetWarnings([], ['materials/gold.material.json'])).toEqual([]);
  });
});
