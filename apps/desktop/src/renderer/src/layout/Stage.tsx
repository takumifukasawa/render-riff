import type { ReactNode } from 'react';
import type { LayoutMode } from './shortcuts';

export interface StageProps {
  mode: LayoutMode;
  /** The visuals (T06 passes the engine canvas here). */
  visual: ReactNode;
  /** The audience-facing code editor. */
  editor: ReactNode;
}

/** Placeholder visual until the engine canvas is wired in. */
export function PlaceholderVisual() {
  return (
    <div
      className="h-full w-full bg-gradient-to-br from-indigo-950 via-fuchsia-950 to-black"
      aria-hidden
    />
  );
}

/**
 * Overlay: visual fills the window, editor floats above it (transparent background).
 * Split: editor | visual side by side. Both slots keep their React position in both modes, so the
 * canvas is not remounted when toggling.
 */
export function Stage({ mode, visual, editor }: StageProps) {
  const split = mode === 'split';
  return (
    <div
      className={split ? 'relative flex h-full w-full' : 'relative h-full w-full'}
      data-layout={mode}
    >
      <div
        data-slot="visual"
        className={split ? 'order-2 h-full min-w-0 flex-1' : 'absolute inset-0'}
      >
        {visual}
      </div>
      <div
        data-slot="editor"
        className={
          split
            ? 'order-1 h-full min-w-0 flex-1 bg-neutral-950'
            : 'absolute inset-0 z-10 overflow-hidden'
        }
      >
        {editor}
      </div>
    </div>
  );
}
