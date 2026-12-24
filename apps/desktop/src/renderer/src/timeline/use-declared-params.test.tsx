// @vitest-environment jsdom
// M3R1 (S6): the list of declared params follows params of files that come and go: a track on a
// material used for the first time, or on a renamed one, is not "not declared by the output".
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { clearLatestEvents, setEngineClient } from '../host/engine-client';
import type { DeclaredParam } from '../host/protocol';
import type { EngineClient } from '../host/transport';
import { useDeclaredParams, type DeclaredParams } from './use-declared-params';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('asks again when params of files come and go, and only then', async () => {
  let ids = ['bloom.knee'];
  let asked = 0;
  let tell: (e: unknown) => void = () => {};
  setEngineClient({
    on: (type: string, cb: (e: unknown) => void) => {
      if (type === 'hud.tick') tell = cb;
      return () => {};
    },
    request: async () => {
      asked++;
      const params = ids.map((id): DeclaredParam => ({
        id,
        type: 'float',
        range: null,
        tuple: 0,
        value: 0,
      }));
      return { params };
    },
  } as unknown as EngineClient);
  const tick = (value = 0) =>
    act(async () =>
      tell({ engine: { post: Object.fromEntries(ids.map((id) => [id, value])) }, stage3: null }),
    );
  let shown: DeclaredParams | null = null;
  function Probe() {
    shown = useDeclaredParams(true).params;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  await tick();
  const start = asked;
  const before = shown!.ids;
  await tick(1);
  expect(asked).toBe(start);
  ids = ['bloom.knee', 'material.wash.roughness'];
  await tick();
  expect(asked).toBe(start + 1);
  expect(shown!.ids.has('material.wash.roughness')).toBe(true);
  expect(shown!.ids).not.toBe(before);
  ids = ['bloom.knee', 'material.foam.roughness'];
  await tick();
  expect([...shown!.ids]).toEqual(ids);
  act(() => root.unmount());
  clearLatestEvents(['hud.tick']);
});
