// M3c: a material file in the shared selection, and the readers that expect an entity.
import { describe, expect, it } from 'vitest';
import { selectionGet } from '../api/editor/document';
import { selectedEntityIds as linkedIds } from '../host/selection-link';
import { entityItems, selectedEntityIds } from '../hierarchy/hierarchy-state';
import { selectionSections } from '../inspector/inspector-model';
import { liveTargetOf } from '../vfx-stack/live';
import {
  dropDeletedMaterial,
  followRenamedMaterial,
  materialIdOfPath,
  materialItem,
  selectedMaterialId,
  selectMaterial,
} from './material-selection';
import { createSelection, setSelection } from './selection';

const selected = (id: string) => {
  const s = createSelection();
  selectMaterial(s, id);
  return s;
};

describe('a material in the selection', () => {
  it('is the file directly in materials/ with a valid id', () => {
    expect(materialIdOfPath('materials/wash.material.json')).toBe('wash');
    for (const p of [
      'materials/a/wash.material.json',
      'post/wash.material.json',
      'materials/wash.glsl',
      'materials/a b.material.json',
      'materials',
    ])
      expect(materialIdOfPath(p)).toBeNull();
  });

  it('replaces the selected entity, and the other way round', () => {
    const s = createSelection();
    setSelection(s, entityItems(['box']));
    expect(selectedMaterialId(s.items)).toBeNull();
    selectMaterial(s, 'wash');
    expect(s.items).toEqual([{ kind: 'material', id: 'wash' }]);
    setSelection(s, entityItems(['box']));
    expect(selectedMaterialId(s.items)).toBeNull();
  });

  it('follows the rename of its file, and goes when the new name is no material', () => {
    const s = selected('wash');
    followRenamedMaterial(s, { from: 'materials/other.material.json', to: 'materials/x.json' });
    followRenamedMaterial(s, { from: 'materials/was', to: 'materials/x' });
    expect(selectedMaterialId(s.items)).toBe('wash');
    followRenamedMaterial(s, {
      from: 'materials/wash.material.json',
      to: 'materials/veil.material.json',
    });
    expect(selectedMaterialId(s.items)).toBe('veil');
    followRenamedMaterial(s, { from: 'materials/veil.material.json', to: 'materials/veil.json' });
    expect(s.items).toEqual([]);
  });

  it('goes with its file or its folder; an entity stays', () => {
    const s = selected('wash');
    dropDeletedMaterial(s, 'materials/other.material.json');
    expect(s.items).toHaveLength(1);
    dropDeletedMaterial(s, 'materials/wash.material.json');
    expect(s.items).toEqual([]);
    selectMaterial(s, 'wash');
    dropDeletedMaterial(s, 'materials');
    expect(s.items).toEqual([]);
    setSelection(s, entityItems(['wash']));
    dropDeletedMaterial(s, 'materials/wash.material.json');
    expect(s.items).toHaveLength(1);
  });

  it('is no entity for the readers of the selection', () => {
    const items = [materialItem('box')];
    // Hierarchy, scene view, delete / duplicate / copy / rename; the link to the output
    expect(selectedEntityIds(items)).toEqual([]);
    expect(linkedIds(items)).toEqual([]);
    const scene = { version: 8, entities: [{ id: 'box', components: [] }] } as never;
    expect(liveTargetOf(scene, items)).toBeNull();
    expect(selectionSections(items, () => [])).toEqual([]);
    expect(selectionGet(items)).toEqual({ items: [{ kind: 'material', id: 'box' }] });
  });
});
