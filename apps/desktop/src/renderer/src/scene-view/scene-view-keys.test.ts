// SC04: the focused Scene view tab's keys (Unity): W = Move tool, WASDQE fly only while the right
// mouse button is held, X = world / local, F / V / C / B / O as before; none is an editor keymap row.
import { describe, expect, it } from 'vitest';
import { matchChord, parseChord } from '../commands/chord';
import { keymapFor } from '../commands/keymap';
import { SCENE_VIEW_KEYS, sceneViewKey } from './scene-view-keys';

const key = (k: string, o: Partial<{ meta: boolean; shift: boolean; alt: boolean }> = {}) => ({
  key: o.shift ? k.toUpperCase() : k,
  code: `Key${k.toUpperCase()}`,
  metaKey: !!o.meta,
  ctrlKey: false,
  shiftKey: !!o.shift,
  altKey: !!o.alt,
});

describe('scene view keys (SC04)', () => {
  it('W = Move tool, E = Rotate tool (G401); with the right button held W / A / S / D / Q / E fly', () => {
    expect(sceneViewKey(key('w'), false, false)).toEqual({
      kind: 'command',
      command: 'sceneView.moveTool',
    });
    expect(sceneViewKey(key('e'), false, false)).toEqual({
      kind: 'command',
      command: 'sceneView.rotateTool',
    });
    expect(sceneViewKey(key('w'), false, true)).toEqual({
      kind: 'input',
      input: { kind: 'cameraKey', dolly: 0.15 },
    });
    // the fly keys win while the right button is held: E = up, not the rotate tool
    expect(sceneViewKey(key('e'), false, true)).toEqual({
      kind: 'input',
      input: { kind: 'cameraKey', lift: expect.any(Number) },
    });
    expect(sceneViewKey(key('e', { shift: true }), false, false)).toBeNull();
    for (const k of ['a', 's', 'd', 'q']) {
      expect(sceneViewKey(key(k), false, false)).toEqual({ kind: 'swallow' });
      expect(sceneViewKey(key(k), false, true)?.kind).toBe('input');
    }
    expect(sceneViewKey(key('e'), true, false)).toBeNull(); // a text field
  });

  it('SV02g: R = Scale tool; not with a modifier (Mod+Alt+R = Restart), Shift or in a text field', () => {
    expect(sceneViewKey(key('r'), false, false)).toEqual({
      kind: 'command',
      command: 'sceneView.scaleTool',
    });
    expect(sceneViewKey(key('r'), false, true)).toEqual({
      kind: 'command',
      command: 'sceneView.scaleTool',
    });
    expect(sceneViewKey(key('r', { meta: true, alt: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('r', { meta: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('r', { shift: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('r'), true, false)).toBeNull();
  });

  it('X toggles world / local; F / V / C / B / O keep their stage-3 meaning', () => {
    expect(sceneViewKey(key('x'), false, false)).toEqual({ kind: 'toggleSpace' });
    expect(sceneViewKey(key('f'), false, false)).toEqual({
      kind: 'input',
      input: { kind: 'cameraKey', reframe: true },
    });
    expect(sceneViewKey(key('v'), false, false)).toEqual({
      kind: 'command',
      command: 'camera.next',
    });
    expect(sceneViewKey(key('c'), false, false)).toEqual({
      kind: 'input',
      input: { kind: 'action', action: 'placeCube' },
    });
  });

  it('modified keys and text fields are not ours (Mod+D duplicate, Mod+Z undo reach the keymap)', () => {
    expect(sceneViewKey(key('d', { meta: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('z', { meta: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('w'), true, false)).toBeNull();
    expect(sceneViewKey(key('x', { alt: true }), false, false)).toBeNull();
    expect(sceneViewKey(key('Delete'), false, false)).toBeNull();
    expect(sceneViewKey(key('F2'), false, false)).toBeNull();
  });

  it('no scene view key is also an editor keymap row', () => {
    // TB5: panel-scoped rows (the Timeline's F / K / Space) act only with that panel focused
    const rows = keymapFor('editor').filter((r) => r.scope === undefined);
    for (const k of SCENE_VIEW_KEYS) {
      // FX1: Escape is the one shared key: `scene.deselect` is disabled while a gizmo drag / Pilot
      // holds an Escape claim (scene-view-overlay.ts), so the view's cancel wins
      if (k.key === 'Escape') {
        expect(rows.filter((r) => r.key === 'Escape').map((r) => r.command)).toEqual([
          'scene.deselect',
        ]);
        continue;
      }
      const hit = rows.filter((r) => matchChord(parseChord(r.key), key(k.key), 'mac'));
      expect(
        hit.map((r) => r.command),
        k.key,
      ).toEqual([]);
    }
  });
});
