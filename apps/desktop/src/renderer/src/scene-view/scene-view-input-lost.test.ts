// @vitest-environment jsdom
// Review state M3 (0031 D6): the pointer capture taken away mid gizmo drag (window blur, ...)
// CANCELS a record drag (`GizmoMove.lost`) and still ends a scene drag (R412: a move without
// `lost`); detaching the view mid-drag is the same.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GizmoMove } from './gizmo-scene';
import { attachSceneViewInput, type SceneViewInput } from './scene-view-input';

let canvas: HTMLDivElement;
let root: HTMLDivElement;
let input: SceneViewInput | null = null;
beforeEach(() => {
  canvas = document.createElement('div');
  root = document.createElement('div');
  document.body.append(root, canvas);
});
afterEach(() => {
  input?.detach();
  input = null;
  canvas.remove();
  root.remove();
});

const pointer = (type: string) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};

function attach(move: GizmoMove) {
  input = attachSceneViewInput({
    canvas,
    root,
    send: () => {},
    hit: () => 'x',
    ray: () => ({ o: [0, 0, 0], d: [0, 0, -1] }),
    beginMove: () => move,
    click: () => {},
    snap: () => ({ move: 1, rotate: 15, scale: 0.1 }) as never,
    toggleSpace: () => {},
    setHandles: () => {},
  });
  canvas.dispatchEvent(pointer('pointerdown'));
  expect(input.dragging()).toBe(true);
  return input;
}

const moveOf = (withLost: boolean) => ({
  handle: 'x' as const,
  update: vi.fn(),
  end: vi.fn(),
  cancel: vi.fn(),
  ...(withLost ? { lost: vi.fn() } : {}),
});

describe('gizmo drag: lost pointer capture', () => {
  it('a move with lost (a record drag) gets lost, not end', () => {
    const m = moveOf(true);
    attach(m);
    canvas.dispatchEvent(pointer('lostpointercapture'));
    expect(m.lost).toHaveBeenCalledOnce();
    expect(m.end).not.toHaveBeenCalled();
    expect(input!.dragging()).toBe(false);
  });

  it('a move without lost (a scene drag) ends: what was done stays (R412)', () => {
    const m = moveOf(false);
    attach(m);
    canvas.dispatchEvent(pointer('lostpointercapture'));
    expect(m.end).toHaveBeenCalledOnce();
    expect(m.cancel).not.toHaveBeenCalled();
  });

  it('detach mid-drag is a lost capture too; a normal release still ends', () => {
    const m = moveOf(true);
    attach(m).detach();
    input = null;
    expect(m.lost).toHaveBeenCalledOnce();
    const n = moveOf(true);
    attach(n);
    canvas.dispatchEvent(pointer('pointerup'));
    expect(n.end).toHaveBeenCalledOnce();
    expect(n.lost).not.toHaveBeenCalled();
  });
});
