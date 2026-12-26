import { describe, expect, it } from 'vitest';
import { DOC_FOLDERS, renameInDoc, touchesDocFolder } from './project-doc-folders';
import {
  renamedTexture,
  renameTextureInOp,
  textureOfPath,
  texturesOfDoc,
} from './project-texture-refs';

const materials = DOC_FOLDERS.find((f) => f.folder === 'materials')!;
const doc = {
  version: 1,
  id: 'a',
  textures: { color: 'wood.png', mask: 'wood.png', normal: 'n.png' },
};
const wood = { from: 'textures/wood.png', to: 'textures/oak.jpg' };

describe('images in material files (M4U)', () => {
  it('a rename changes every entry that names the image, and no other', () => {
    expect(renameInDoc(materials, 'a.material.json', doc, wood)).toEqual({
      doc: { ...doc, textures: { color: 'oak.jpg', mask: 'oak.jpg', normal: 'n.png' } },
      count: 2,
    });
    for (const other of [{ id: 'b' }, { textures: 3 }, { textures: { color: 'x.png' } }])
      expect(renameInDoc(materials, 'b.material.json', other, wood)).toEqual({
        doc: other,
        count: 0,
      });
  });

  it('a name that does not load is refused when a material uses the image, also by its folder', () => {
    for (const to of ['textures/a b.png', 'textures/oak.gif', 'textures/oak'])
      expect(renameInDoc(materials, 'a.material.json', doc, { ...wood, to })).toHaveProperty(
        'problem',
      );
    const folder = { from: 'textures', to: 'images' };
    expect(renameInDoc(materials, 'a.material.json', doc, folder)).toHaveProperty('problem');
    expect(renameInDoc(materials, 'b.material.json', { id: 'b' }, folder)).toMatchObject({
      count: 0,
    });
  });

  it('only the materials are read for it', () => {
    expect(DOC_FOLDERS.filter((f) => touchesDocFolder(f, wood)).map((f) => f.folder)).toEqual([
      'materials',
    ]);
    expect(touchesDocFolder(materials, { from: 'sdf/wood.png', to: 'sdf/oak.png' })).toBe(false);
  });

  it('names and paths', () => {
    expect(textureOfPath('textures/a.webp')).toBe('a.webp');
    for (const p of ['textures/sub/a.png', 'other/a.png', 'textures/a.gif'])
      expect(textureOfPath(p)).toBeNull();
    expect(texturesOfDoc(doc)).toEqual(['wood.png', 'n.png']);
    expect(texturesOfDoc(null)).toEqual([]);
    expect(renamedTexture(wood)).toEqual({ from: 'wood.png', to: 'oak.jpg' });
    expect(renamedTexture({ ...wood, to: 'textures/a b.png' })).toBeNull();
  });

  it('the ops of an undo step: the whole file, `textures`, one entry; a value of that text stays', () => {
    const n = { from: 'wood.png', to: 'oak.jpg' };
    const set = (path: string[], value: unknown) => ({ op: 'set' as const, path, value });
    expect(renameTextureInOp(set([], { textures: { color: 'wood.png' } }), n)).toEqual(
      set([], { textures: { color: 'oak.jpg' } }),
    );
    expect(renameTextureInOp(set(['textures'], { mask: 'wood.png' }), n)).toEqual(
      set(['textures'], { mask: 'oak.jpg' }),
    );
    expect(renameTextureInOp(set(['textures', 'color'], 'wood.png'), n)).toEqual(
      set(['textures', 'color'], 'oak.jpg'),
    );
    const other = set(['values', 'x'], 'wood.png');
    expect(renameTextureInOp(other, n)).toBe(other);
  });
});
