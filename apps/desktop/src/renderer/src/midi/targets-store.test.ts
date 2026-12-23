// VM1: the page's MIDI targets: the defaults, then main's state; a failed save changes nothing.
import { expect, it, vi } from 'vitest';
import type { MidiTargetsApi } from '../../../shared/preload-api';
import type { ProjectMidiTargets } from '../../../shared/project-midi';
import { createMidiTargetsStore, setMidiTarget, subscribeMidiTargets } from './targets-store';

const DEFAULTS = ['a.a', 'a.b', null];
const own = (overrides: Record<number, string | null>): ProjectMidiTargets => ({
  overrides,
  problems: [],
});
function fake(first: Promise<ProjectMidiTargets>) {
  let push: (t: ProjectMidiTargets) => void = () => {};
  const set = vi.fn<NonNullable<MidiTargetsApi['set']>>(async () => ({ problem: null }));
  const api: MidiTargetsApi = { get: () => first, set, onChanged: (cb) => ((push = cb), () => {}) };
  return { api, set, push: (t: ProjectMidiTargets) => push(t) };
}

it("the defaults, then the project's assignments; every change is heard", async () => {
  const f = fake(Promise.resolve(own({ 0: 'x.y' })));
  const s = createMidiTargetsStore(f.api, DEFAULTS);
  const cb = vi.fn();
  subscribeMidiTargets(s, cb);
  expect(s.view.targets).toEqual(DEFAULTS);
  await vi.waitFor(() => expect(s.view.targets).toEqual(['x.y', 'a.b', null]));
  f.push(own({ 1: null }));
  expect(s.view.targets).toEqual(['a.a', null, null]);
  expect(s.view.custom).toEqual([false, true, false]);
  expect(cb).toHaveBeenCalledTimes(2);
});

it('a push that comes before the first answer is the newer one', async () => {
  let answer: (t: ProjectMidiTargets) => void = () => {};
  const f = fake(new Promise((r) => (answer = r)));
  const s = createMidiTargetsStore(f.api, DEFAULTS);
  f.push(own({ 0: 'new.er' }));
  answer(own({ 0: 'old.er' }));
  await Promise.resolve();
  await Promise.resolve();
  expect(s.view.targets[0]).toBe('new.er');
});

it('a save that fails: the targets stay and the reason is kept until one works', async () => {
  const f = fake(Promise.resolve(own({})));
  const s = createMidiTargetsStore(f.api, DEFAULTS);
  f.set.mockResolvedValueOnce({ problem: 'read-only' });
  await setMidiTarget(s, 1, { id: 'x.y' });
  expect(s.view.targets).toEqual(DEFAULTS);
  expect(s.view.saveProblem).toEqual({ slot: 1, reason: 'read-only' });
  await setMidiTarget(s, 1, 'default');
  expect(s.view.saveProblem).toBeNull();
  // without main (the design reference) it says so
  const alone = createMidiTargetsStore(undefined, DEFAULTS);
  await setMidiTarget(alone, 0, { id: null });
  expect(alone.view.saveProblem?.slot).toBe(0);
});
