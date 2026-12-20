/** Gallery card of the TreePicker (AT3): the popup (button) and a static panel of the same tree. */
import { useRef, useState } from 'react';
import { Button, TreePicker, TreePickerPanel, type TreeNode } from './index';
import { rectOf } from './use-popup';
import type { Rect } from './position';

export const TREE_DEMO: TreeNode[] = [
  {
    id: 'entities',
    label: 'Entities',
    children: [
      { id: 'e:cube', label: 'Cube' },
      { id: 'e:cam', label: 'Main camera', disabled: true, reason: 'Already in the timeline' },
      { id: 'e:light', label: 'Key light' },
    ],
  },
  {
    id: 'params',
    label: 'Scene params',
    children: [
      {
        id: 'g:vfx',
        label: 'vfx',
        children: [
          {
            id: 'g:vfx.free',
            label: 'free-particles',
            children: [
              { id: 'p:vfx.free.opacity', label: 'opacity', rawId: 'vfx.free-particles.opacity' },
              { id: 'p:vfx.free.size', label: 'size', rawId: 'vfx.free-particles.size' },
            ],
          },
        ],
      },
      { id: 'p:camera.fov', label: 'camera.fov', rawId: 'camera.fov' },
    ],
  },
];

export function GalleryTreePicker() {
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [picked, setPicked] = useState('');
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div className="rr-gallery-row">
        <Button
          ref={btn}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          data-testid="gallery-tree-button"
          onClick={() => btn.current && setAnchor(anchor ? null : rectOf(btn.current))}
        >
          Add track…
        </Button>
        <span data-testid="gallery-tree-picked">{picked}</span>
      </div>
      <TreePickerPanel
        nodes={TREE_DEMO}
        aria-label="Static tree"
        testId="gallery-tree-static"
        initial={{ expanded: ['entities', 'params', 'g:vfx'] }}
        preferredId="e:cube"
        autoFocus={false}
        onPick={setPicked}
        onClose={() => {}}
      />
      {anchor && (
        <TreePicker
          nodes={TREE_DEMO}
          anchor={anchor}
          ignoreRef={btn}
          aria-label="Add track"
          searchLabel="Search tracks"
          testId="gallery-tree"
          initial={{ expanded: ['entities'] }}
          preferredId="e:cube"
          onPick={(id) => {
            setPicked(id);
            setAnchor(null);
            btn.current?.focus({ preventScroll: true });
          }}
          onClose={(refocus) => {
            setAnchor(null);
            if (refocus) btn.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
