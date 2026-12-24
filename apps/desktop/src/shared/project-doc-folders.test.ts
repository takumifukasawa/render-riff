import { describe, expect, it } from 'vitest';
import {
  DOC_FOLDERS,
  docOfParam,
  renamedParams,
  renameInDoc,
  renameTrackOps,
  touchesDocFolder,
  type DocFolder,
} from './project-doc-folders';

/** Another folder of the same kind, without live params (the rules are data, not `post`). */
const things: DocFolder = {
  folder: 'things',
  suffix: '.thing.json',
  what: 'thing',
  idOf: (f) => /^([a-z]+)\.thing\.json$/.exec(f)?.[1] ?? null,
  isShader: (f) => /^[a-z]+\.glsl$/.test(f),
};
const rename = (from: string, to: string) => ({ from, to });
const doc = { version: 1, id: 'a', shader: 's.glsl', extra: true };

describe.each([...DOC_FOLDERS, things])('documents of $folder/ (G5P4)', (f) => {
  const own = `a${f.suffix}`;
  const at = (name: string) => `${f.folder}/${name}`;

  it('its own file: the id follows, everything else stays; a name that does not load is refused', () => {
    expect(renameInDoc(f, own, doc, rename(at(own), at(`b${f.suffix}`)))).toEqual({
      doc: { ...doc, id: 'b' },
      count: 1,
    });
    for (const to of [`b c${f.suffix}`, 'b.json'])
      expect(renameInDoc(f, own, doc, rename(at(own), at(to)))).toHaveProperty('problem');
    expect(renameInDoc(f, own, [], rename(at(own), at(`b${f.suffix}`)))).toHaveProperty('problem');
  });

  it('its shader: `shader` follows in a file that names it only; a bad name is refused', () => {
    const item = rename(at('s.glsl'), at('t.glsl'));
    expect(renameInDoc(f, own, doc, item)).toEqual({ doc: { ...doc, shader: 't.glsl' }, count: 1 });
    expect(renameInDoc(f, own, { ...doc, shader: 'u.glsl' }, item)).toMatchObject({ count: 0 });
    for (const to of ['t t.glsl', 't.txt'])
      expect(renameInDoc(f, own, doc, rename(at('s.glsl'), at(to)))).toHaveProperty('problem');
  });

  it('the folder keeps its name while it has files; other files are nobody`s business', () => {
    expect(renameInDoc(f, own, doc, rename(f.folder, 'x'))).toHaveProperty('problem');
    expect(touchesDocFolder(f, rename(at('s.glsl'), at('t.glsl')))).toBe(true);
    expect(touchesDocFolder(f, rename('sdf/s.glsl', 'sdf/t.glsl'))).toBe(false);
  });
});

describe('the params of a post file (G5P4)', () => {
  it('a built-in slot`s file is no shader of a pass', () => {
    const item = rename('post/s.glsl', 'post/grade.glsl');
    expect(renameInDoc(DOC_FOLDERS[0]!, 'a.post.json', doc, item)).toHaveProperty('problem');
  });

  it('prefixes, the file of a param id, and the tracks that follow', () => {
    const item = rename('post/a.post.json', 'post/b.post.json');
    expect(renamedParams(item)).toEqual({ from: 'post.a.', to: 'post.b.' });
    expect(renamedParams(rename('post/a.glsl', 'post/b.glsl'))).toBeNull();
    expect(docOfParam('post.a.mix')).toBe('post/a.post.json');
    const material = rename('materials/a.material.json', 'materials/b.material.json');
    expect(renamedParams(material)).toEqual({ from: 'material.a.', to: 'material.b.' }); // M3a
    expect(docOfParam('material.a.roughness')).toBe('materials/a.material.json');
    expect(docOfParam('post.exposure')).toBeNull(); // a built-in param
    expect(docOfParam('bloom.a.mix')).toBeNull();
    const track = (id: string, param: string) => ({ id, kind: 'param' as const, param, clips: [] });
    expect(
      renameTrackOps(
        { tracks: [track('t1', 'post.a.mix'), track('t2', 'post.ab.mix')] },
        { from: 'post.a.', to: 'post.b.' },
      ),
    ).toEqual([{ op: 'set', path: ['tracks', 't1', 'param'], value: 'post.b.mix' }]);
  });
});
