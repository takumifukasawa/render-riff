/** VX3b2: the VFX panel with fixture data: a refused edit in its strip and the open value table. */
import { useState } from 'react';
import type { VfxSampleResult, VfxSampleRow } from '../../../shared/api/methods-vfx';
import type { StackDoc, StackModuleInfo } from '../vfx-stack/model';
import { createVfxStackStore, useVfxStack } from '../vfx-stack/store';
import { createValueTable } from '../vfx-stack/value-table';
import { ValueTable } from '../vfx-stack/ValueTable';
import { VfxStackView } from '../vfx-stack/VfxStackPanel';

const TARGET = { entity: 'cloud', name: 'cloud' };
const never = () => new Promise<never>(() => {});

const DOC: StackDoc = {
  emitter: [{ id: 'rate', module: 'SpawnRate' }],
  initialize: [{ id: 'spawn', module: 'SpherePosition' }],
  update: [
    { id: 'gain', module: 'Value', params: { value: 1.5 } },
    { id: 'drag', module: 'Drag', params: { coefficient: { bind: 'local.gain' } } },
  ],
  render: [{ id: 'out', module: 'OutputQuad' }],
};
const MODULES = (['emitter', 'initialize', 'update', 'render'] as const).flatMap((stage) =>
  DOC[stage].map(
    (m) =>
      ({ module: m.module, stage, doc: '', reads: [], writes: [], params: [] }) as StackModuleInfo,
  ),
);
const REFUSAL =
  'update.drag.coefficient: reads local.gain, but no earlier module of the stage writes it';

const row = (i: number): VfxSampleRow => ({
  slot: i * 128,
  state: i === 2 ? 'dead' : i === 4 ? 'empty' : 'alive',
  born: i,
  position: [0.125 * i, i === 3 ? 'NaN' : -1.5 + i, 12.25],
  velocity: [0.00004 * i, 1234.5, -0.25],
  age: 0.25 * i,
  lifetime: 4,
  color: [1, 0.5, 0.25, 1],
  size: 0.01,
  random: 0.03 * i,
  user: [0, 0, 0, 0],
  values: [i === 1 ? 'NaN' : i === 3 ? null : 1.5],
});
const TABLE: VfxSampleResult = {
  entity: TARGET.entity,
  lane: TARGET.entity,
  effect: TARGET.name,
  status: 'ok',
  running: true,
  revision: 2,
  frame: 4821,
  alive: 3950,
  capacity: 4096,
  stride: 128,
  columns: [{ stage: 'update', id: 'gain' }],
  rows: Array.from({ length: 32 }, (_, i) => row(i)),
};

export function VfxValuesFixture() {
  const [s] = useState(() => {
    const store = createVfxStackStore({ call: never, send: () => false });
    store.linked = true;
    store.state = {
      ...store.state,
      name: TARGET.name,
      status: 'ready',
      doc: DOC,
      modules: MODULES,
      errors: [REFUSAL],
      notice: REFUSAL,
      refused: 'apply',
    };
    return store;
  });
  const [t] = useState(() => {
    const table = createValueTable(never); // not connected: it never asks
    table.state = {
      ...table.state,
      open: true,
      onlyValues: false,
      linked: true,
      target: TARGET,
      table: TABLE,
      note: { kind: 'answer', status: 'ok', running: true, reason: null },
    };
    return table;
  });
  return (
    <VfxStackView
      s={s}
      st={useVfxStack(s)}
      effects={[{ name: TARGET.name, status: 'ok', lanes: [TARGET.entity] }]}
      users={[{ id: TARGET.entity, name: 'Cloud' }]}
      onSelectEntity={() => {}}
      table={<ValueTable t={t} target={TARGET} effect={TARGET.name} users={1} />}
    />
  );
}
