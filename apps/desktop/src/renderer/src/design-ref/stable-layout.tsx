/**
 * Layout stability harness (UI08, decision 0017 "Implemented (UI08)"): a block is a kit part (or a
 * real screen) rendered with a text and a state. The page measures the boxes of the block's items
 * for each variant; e2e/design-stable.spec.ts compares them with the baseline variant (the first
 * text, state `default`): nothing may move or resize (0.5 px), except an item the block lists in
 * `grows`, which may get wider (never taller, never off its place, never past the frame).
 * A new part / screen gets the check by adding ONE entry to `STABLE_BLOCKS`
 * (stability-blocks.tsx / stability-screens.tsx); no e2e edit.
 *
 * Page API (`window.__stable`, read by the e2e): `meta()` lists the blocks, `measure(id, text,
 * state)` applies a variant and returns the boxes.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DialogContainer } from '../kit';

export const STABLE_STATES = [
  'default',
  'hover',
  'focus-visible',
  'pressed',
  'selected',
  'disabled',
  'error',
  'loading',
] as const;
export type StableState = (typeof STABLE_STATES)[number];

export type StableCtx = {
  text: string;
  state: StableState;
  /** Prop helpers for the part under test (a state is a prop, never a different layout). */
  disabled: boolean;
  pressed: boolean;
  invalid: boolean;
  busy: boolean;
};

export type StableBlock = {
  id: string;
  title: string;
  /** The first text is the baseline. Default: the kit set (short, empty, long, unbroken, Japanese). */
  texts?: readonly string[];
  /** States to try besides `default` (the baseline). `[]` = text only. */
  states?: readonly StableState[];
  /** CSS selector of the items whose boxes are compared. */
  items: string;
  /** Items (a subset of `items`) that may get WIDER with the text: a slot sized by its content. */
  grows?: string;
  /** Where `data-force` goes for hover / focus-visible (default: the items). */
  force?: string;
  /** A frame size of a screen block (`rr-gallery-frame[data-size]`); parts use the part frame. */
  frame?: 'bar' | 'strip' | 'tight' | 'narrow' | 'panel' | 'wide' | 'dialog';
  /** Puts `text` into a store the real panel reads (screens); runs before the measure. */
  apply?: (text: string, state: StableState) => void | Promise<void>;
  /** A dialog block needs its frame as the dialog container. */
  dialog?: boolean;
  render: (ctx: StableCtx) => ReactNode;
};

export const TEXT_SHORT = 'Cube';
export const TEXT_UNBROKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(4);
export const TEXT_LONG =
  'A very long actor name that does not fit in any slot of the editor and must truncate';
export const TEXT_JAPANESE = 'メインカメラ（長い名前のテスト用アクター）';
export const KIT_TEXTS = [TEXT_SHORT, '', TEXT_LONG, TEXT_UNBROKEN, TEXT_JAPANESE] as const;
export const KIT_STATES = [
  'hover',
  'focus-visible',
  'pressed',
  'selected',
  'disabled',
  'error',
  'loading',
] as const;

export type Box = { key: string; x: number; y: number; w: number; h: number; grows: boolean };
export type Measure = { frame: { w: number; h: number }; boxes: Box[] };
export type StableMeta = {
  id: string;
  title: string;
  texts: readonly string[];
  states: readonly StableState[];
  grows: string | null;
};

type Handle = {
  block: StableBlock;
  root: () => HTMLElement | null;
  set: (text: string, state: StableState) => Promise<void>;
};
const handles = new Map<string, Handle>();

const frames = () =>
  new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

function collect(block: StableBlock, root: HTMLElement): Measure {
  const at = root.getBoundingClientRect();
  const grows = block.grows ? new Set(root.querySelectorAll(block.grows)) : new Set<Element>();
  const boxes = [...root.querySelectorAll(block.items)].map((el, i) => {
    const r = el.getBoundingClientRect();
    const name = el.getAttribute('data-stable') ?? el.getAttribute('data-testid') ?? '';
    return {
      key: `${i}:${name || el.tagName.toLowerCase()}`,
      x: r.left - at.left,
      y: r.top - at.top,
      w: r.width,
      h: r.height,
      grows: grows.has(el),
    };
  });
  return { frame: { w: at.width, h: at.height }, boxes };
}

declare global {
  interface Window {
    __stable?: {
      meta: () => StableMeta[];
      measure: (id: string, text: string, state: StableState) => Promise<Measure>;
    };
  }
}

export function installStableApi(blocks: readonly StableBlock[]): void {
  window.__stable = {
    meta: () =>
      blocks.map((b) => ({
        id: b.id,
        title: b.title,
        texts: b.texts ?? KIT_TEXTS,
        states: b.states ?? KIT_STATES,
        grows: b.grows ?? null,
      })),
    measure: async (id, text, state) => {
      const h = handles.get(id);
      if (!h) throw new Error(`stable block ${id} is not on the page`);
      await h.set(text, state);
      await document.fonts.ready;
      for (let i = 0; i < 4; i++) await frames();
      const root = h.root();
      if (!root) throw new Error(`stable block ${id} has no root`);
      return collect(h.block, root);
    },
  };
}

export function StableBlockView({ block }: { block: StableBlock }) {
  const texts = block.texts ?? KIT_TEXTS;
  const [v, setV] = useState<{ text: string; state: StableState }>({
    text: texts[0] ?? '',
    state: 'default',
  });
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    rootRef.current = container;
  }, [container]);
  const pending = useRef<(() => void) | null>(null);
  const want = useRef(v);

  useLayoutEffect(() => {
    const handle: Handle = {
      block,
      root: () => rootRef.current,
      set: async (text, state) => {
        // the stores are shared by the blocks of a page: every measure puts its own text back first
        await block.apply?.(text, state);
        if (want.current.text === text && want.current.state === state) return;
        await new Promise<void>((resolve) => {
          pending.current = resolve;
          want.current = { text, state };
          setV({ text, state });
        });
      },
    };
    handles.set(block.id, handle);
    return () => {
      handles.delete(block.id);
    };
  }, [block]);

  // force hover / focus-visible with data-force (the kit draws the same as the real state)
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const targets = [...root.querySelectorAll(block.force ?? block.items)];
    for (const el of targets) el.removeAttribute('data-force');
    if (v.state === 'hover' || v.state === 'focus-visible')
      for (const el of targets) el.setAttribute('data-force', v.state);
  });
  useLayoutEffect(() => {
    const done = pending.current;
    pending.current = null;
    done?.();
  }, [v]);

  const ctx: StableCtx = {
    ...v,
    disabled: v.state === 'disabled',
    pressed: v.state === 'pressed' || v.state === 'selected',
    invalid: v.state === 'error',
    busy: v.state === 'loading',
  };
  return (
    <section className="rr-stable" aria-label={block.title} data-testid={`stable-${block.id}`}>
      <h2>{block.title}</h2>
      <div
        ref={setContainer}
        className={block.frame ? 'rr-gallery-frame' : 'rr-stable-frame'}
        data-size={block.frame}
        data-testid={`stable-${block.id}-frame`}
      >
        {(!block.dialog || container) && (
          <DialogContainer.Provider value={container}>{block.render(ctx)}</DialogContainer.Provider>
        )}
      </div>
    </section>
  );
}
