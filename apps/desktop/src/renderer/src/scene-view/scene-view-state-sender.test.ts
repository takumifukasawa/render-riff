// SV02a: the editor sends its Scene view state to the output on change only (not every frame),
// and again on every new link.
import { describe, expect, it } from 'vitest';
import type { EngineCommand } from '../host/protocol';
import type { SceneViewEditorState } from './scene-view-parts';
import { createSceneViewStateSender, offerSceneViewStateSender } from './scene-view-state-sender';

const state = (o: Partial<SceneViewEditorState> = {}): SceneViewEditorState => ({
  selected: ['a'],
  tool: 'move',
  space: 'world',
  gizmos: true,
  hover: null,
  active: null,
  piloted: null,
  viewport: { width: 640, height: 360 },
  ...o,
});

function setup() {
  const sent: EngineCommand[] = [];
  const s = createSceneViewStateSender((cmd) => {
    sent.push(cmd);
  });
  return { s, sent };
}

describe('scene view state sender (SV02a)', () => {
  it('sends the first state, then nothing while it stays the same (one offer per frame)', () => {
    const { s, sent } = setup();
    for (let i = 0; i < 120; i++) offerSceneViewStateSender(s, state(), 1);
    expect(sent).toEqual([{ type: 'sceneView.state', state: state() }]);
  });

  it('sends each change once: selection, tool, space, gizmos, hover, active, pilot, viewport', () => {
    const { s, sent } = setup();
    const steps: Partial<SceneViewEditorState>[] = [
      {},
      { selected: ['a', 'b'] },
      { selected: ['b', 'a'] },
      { tool: 'rotate' },
      { space: 'local' },
      { gizmos: false },
      { hover: 'x' },
      { active: 'x' },
      { piloted: 'cam' },
      { viewport: { width: 641, height: 360 } },
    ];
    let cur = state();
    for (const st of steps) {
      cur = { ...cur, ...st };
      offerSceneViewStateSender(s, cur, 1);
      offerSceneViewStateSender(s, { ...cur, selected: [...cur.selected] }, 1); // same again
    }
    expect(sent).toHaveLength(steps.length);
    const noSelection: Partial<SceneViewEditorState> = { ...cur };
    delete noSelection.selected;
    expect(sent.at(-1)).toEqual({ type: 'sceneView.state', state: noSelection });
    expect(s.sent).toBe(steps.length);
  });

  it('SM01: sends `selected` only when it changed; a viewport-only change has no array', () => {
    const { s, sent } = setup();
    offerSceneViewStateSender(s, state(), 1);
    offerSceneViewStateSender(s, state({ viewport: { width: 800, height: 450 } }), 1);
    offerSceneViewStateSender(s, state({ viewport: { width: 801, height: 450 } }), 1);
    offerSceneViewStateSender(
      s,
      state({ selected: ['b'], viewport: { width: 801, height: 450 } }),
      1,
    );
    const states = sent.map((c) => (c as { state: Record<string, unknown> }).state);
    expect(states[0]!['selected']).toEqual(['a']);
    expect('selected' in states[1]!).toBe(false);
    expect(states[1]!['viewport']).toEqual({ width: 800, height: 450 });
    expect('selected' in states[2]!).toBe(false);
    expect(states[3]!['selected']).toEqual(['b']);
    // a new link starts over with the array
    offerSceneViewStateSender(
      s,
      state({ selected: ['b'], viewport: { width: 801, height: 450 } }),
      2,
    );
    expect((sent.at(-1) as { state: Record<string, unknown> }).state['selected']).toEqual(['b']);
  });

  it('sends a copy (a later mutation of the caller state is a change, not a silent edit)', () => {
    const { s, sent } = setup();
    const st = state();
    offerSceneViewStateSender(s, st, 1);
    st.selected.push('z');
    expect((sent[0] as { state: SceneViewEditorState }).state.selected).toEqual(['a']);
    expect(offerSceneViewStateSender(s, st, 1)).toBe(true);
  });

  it('nothing while unlinked; the same state again on a new link', () => {
    const { s, sent } = setup();
    expect(offerSceneViewStateSender(s, state(), null)).toBe(false);
    expect(sent).toHaveLength(0);
    offerSceneViewStateSender(s, state(), 1);
    offerSceneViewStateSender(s, state(), 2); // a reload of either window: a new link
    expect(sent).toHaveLength(2);
    offerSceneViewStateSender(s, state(), null);
    offerSceneViewStateSender(s, state(), 2);
    expect(sent).toHaveLength(3);
  });

  it('a refused send (false) is not marked sent: the same state is offered again next frame', () => {
    const sent: EngineCommand[] = [];
    let up = false;
    const s = createSceneViewStateSender((cmd) => {
      if (!up) return false;
      sent.push(cmd);
      return true;
    });
    expect(offerSceneViewStateSender(s, state(), 1)).toBe(false);
    expect(s.sent).toBe(0);
    up = true;
    expect(offerSceneViewStateSender(s, state(), 1)).toBe(true);
    expect(sent).toHaveLength(1);
  });
});
