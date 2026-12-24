// X1-4 (decision 0030 §2 / §3): every editable function the app registers edits one catalogue slot
// (`slotOfFunctionId`, packages/features slots.ts), so an export target can say which slots it
// wraps. A new function kind needs a slot id (and its `slot:<id>` feature) first.
import { describe, expect, it } from 'vitest';
import { SLOT_IDS, slotOfFunctionId } from '@render-riff/features';
import {
  createAppFunctionRegistry,
  materialFunction,
  sdfMapFunction,
  vfxModuleFunction,
} from './app-functions';
import { postShaderFunction } from '../../functions/function-table';
import { listFunctionRegistry } from './registry';

describe('app function ids -> catalogue slot ids', () => {
  it('every registered function (and an SDF map / VFX module / material / post pass function) maps to a slot', () => {
    const reg = createAppFunctionRegistry({ defaultText: () => '' });
    const ids = [
      ...listFunctionRegistry(reg).map((f) => f.id),
      sdfMapFunction('sphere.glsl').id,
      vfxModuleFunction('pointcloudUpdate.glsl').id,
      materialFunction('stripes.glsl').id,
      postShaderFunction('scanlines.glsl').id,
    ];
    const slots = new Set<string>();
    for (const id of ids) {
      const slot = slotOfFunctionId(id);
      expect(slot, `${id}: no slot (add it to FUNCTION_SLOTS in packages/features)`).toBeDefined();
      slots.add(slot!);
    }
    expect([...slots].sort()).toEqual([...SLOT_IDS].sort());
  });
});
