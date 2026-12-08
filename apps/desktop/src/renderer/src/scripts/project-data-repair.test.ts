// SB03b: saved prop values that no longer fit a changed script schema go back to the default when
// the schema loads: one authored change (not undoable), one Console line each, never during Play.
import { afterEach, describe, expect, it } from 'vitest';
import {
  componentList,
  defineComponent,
  prop,
  propsMeta,
  syncProjectComponentTypes,
  validateScene,
  type JsonObject,
  type Scene,
} from '@render-riff/scene';
import { createConsoleLog } from '../console/console-log';
import { appSceneRegistry } from '../scene/app-registry';
import { setEntityValue } from '../scene/scene-edits';
import {
  beginPlayEditorScene,
  canUndoEditorScene,
  createEditorScene,
  endPlayEditorScene,
  loadEditorScene,
} from '../scene/scene-store';
import { bindProjectDataRepair, propFixMessage, repairProjectData } from './project-data-repair';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const Spin = defineComponent({
  id: 'sb03b-spin',
  props: { speed: prop.number({ default: 1, min: 0, max: 10 }), mode: prop.enum(['a', 'b']) },
});
const register = () =>
  syncProjectComponentTypes(appSceneRegistry, [
    { id: Spin.id, label: 'Spin', props: propsMeta(Spin) },
  ]);

const sceneOf = (data: JsonObject): Scene => ({
  version: 6,
  entities: [
    testEntity({
      id: 'e1',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 1, 1] },
      components: componentList([Spin.id, data]),
    }),
  ],
});
const dataOf = (s: { doc: { scene: Scene } }) => s.doc.scene.entities[0]!.components.at(-1)!.data;

afterEach(() => void syncProjectComponentTypes(appSceneRegistry, []));

describe('repairProjectData (SB03b)', () => {
  it('resets misfit values, logs one line each, and leaves the history alone', () => {
    // the scene as saved before the schema was known (Missing: kept as-is)
    const store = createEditorScene('main', sceneOf({ speed: 99, mode: 'old' }));
    const log = createConsoleLog();
    expect(repairProjectData(store, { log })).toBe(0); // not registered: Missing, untouched
    register();
    expect(repairProjectData(store, { log })).toBe(2);
    expect(dataOf(store)).toEqual({ speed: 1, mode: 'a' });
    expect(validateScene(store.doc.scene, appSceneRegistry).ok).toBe(true);
    expect(canUndoEditorScene(store)).toBe(false);
    expect(log.lines.map((l) => l.message)).toEqual([
      expect.stringMatching(/^Cube: Spin\.speed 99 -> 1 /),
      expect.stringMatching(/^Cube: Spin\.mode "old" -> "a" /),
    ]);
    expect(log.lines.every((l) => l.source === 'script' && l.level === 'info')).toBe(true);
    expect(repairProjectData(store, { log })).toBe(0); // nothing left: no second line
    expect(log.lines).toHaveLength(2);
  });

  it('keeps a fitting value and lets the next edit through', () => {
    register();
    const store = createEditorScene('main', sceneOf({ speed: 3, mode: 'x' }));
    repairProjectData(store, { log: createConsoleLog() });
    expect(dataOf(store)).toEqual({ speed: 3, mode: 'a' });
    expect(
      setEntityValue(
        store,
        'e1',
        ['components', store.doc.scene.entities[0]!.components.at(-1)!.id, 'data', 'speed'],
        4,
      ),
    ).toBe(true);
  });

  it('does not rewrite the authored scene during Play; Stop repairs it', () => {
    register();
    const store = createEditorScene('main', sceneOf({ speed: 99, mode: 'a' }));
    const log = createConsoleLog();
    bindProjectDataRepair(store, { log });
    beginPlayEditorScene(store);
    expect(repairProjectData(store, { log })).toBe(0);
    expect(log.lines).toHaveLength(0);
    endPlayEditorScene(store);
    expect(dataOf(store)['speed']).toBe(1);
    expect(log.lines).toHaveLength(1);
  });

  it('repairs a scene that is loaded after the schema', () => {
    register();
    const store = createEditorScene('main', sceneOf({ speed: 1, mode: 'a' }));
    const log = createConsoleLog();
    bindProjectDataRepair(store, { log });
    loadEditorScene(store, 'other', sceneOf({ speed: -5, mode: 'a' }));
    expect(dataOf(store)['speed']).toBe(1);
    expect(log.lines).toHaveLength(1);
  });

  it('words the line with the old value and the default', () => {
    expect(
      propFixMessage({
        entityId: 'e1',
        entityName: 'Cube',
        componentId: 'c',
        type: 't',
        label: 'Spin',
        key: 'mode',
        from: 5,
        to: 'a',
        problem: 'must be one of a, b',
      }),
    ).toBe(
      'Cube: Spin.mode 5 -> "a" (the saved value no longer fits the script\'s prop (must be one of a, b); reset to its default)',
    );
  });
});
