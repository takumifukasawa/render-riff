// AT3 (decision 0036 §5): the pure model of the kit TreePicker.
import { describe, expect, it } from 'vitest';
import {
  flattenTree,
  filterTree,
  initialActive,
  matchRanges,
  pickerKey,
  pickerRows,
  queryWords,
  rowStops,
  scrollTopFor,
  windowRange,
  type TreeNode,
} from './tree-picker-model';

const TREE: TreeNode[] = [
  {
    id: 'entities',
    label: 'Entities',
    children: [
      { id: 'e:cube', label: 'Cube' },
      { id: 'e:cam', label: 'Camera', disabled: true, reason: 'Already in the timeline' },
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
              {
                id: 'p:vfx.free-particles.opacity',
                label: 'opacity',
                rawId: 'vfx.free-particles.opacity',
              },
            ],
          },
        ],
      },
      { id: 'p:camera.fov', label: 'camera > fov', rawId: 'camera.fov' },
    ],
  },
];
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('flattenTree', () => {
  it('shows only the children of expanded groups, with depth and path', () => {
    expect(ids(flattenTree(TREE, new Set()))).toEqual(['entities', 'params']);
    const rows = flattenTree(TREE, new Set(['entities', 'params', 'g:vfx']));
    expect(ids(rows)).toEqual([
      'entities',
      'e:cube',
      'e:cam',
      'params',
      'g:vfx',
      'g:vfx.free',
      'p:camera.fov',
    ]);
    const cube = rows.find((r) => r.id === 'e:cube')!;
    expect(cube).toMatchObject({
      depth: 1,
      group: false,
      parentId: 'entities',
      path: ['Entities'],
    });
    expect(rows[0]).toMatchObject({ group: true, expanded: true });
  });
});

describe('search', () => {
  it('splits words, matches in any order on the path and the raw dotted id', () => {
    expect(queryWords('  Free  vfx ')).toEqual(['free', 'vfx']);
    expect(ids(filterTree(TREE, 'vfx.free'))).toEqual(['p:vfx.free-particles.opacity']);
    expect(ids(filterTree(TREE, 'opacity free'))).toEqual(['p:vfx.free-particles.opacity']);
    expect(ids(filterTree(TREE, 'PARAMS fov'))).toEqual(['p:camera.fov']);
    expect(ids(filterTree(TREE, 'nothing'))).toEqual([]);
  });
  it('is a flat list of leaves (taken ones stay) with their path', () => {
    const rows = filterTree(TREE, 'cam');
    expect(ids(rows)).toEqual(['e:cam', 'p:camera.fov']);
    expect(rows[0]).toMatchObject({ depth: 0, group: false, path: ['Entities'] });
  });
  it('RA1 (review C2): an unsearched group label is not matched; an unsearched leaf is never a result', () => {
    const tree: TreeNode[] = [
      {
        id: 'g',
        label: 'Params',
        unsearched: true,
        children: [
          { id: 'x', label: 'fov' },
          { id: 's', label: 'Asking the output…', disabled: true, unsearched: true },
        ],
      },
    ];
    expect(ids(filterTree(tree, 'params'))).toEqual([]);
    expect(ids(filterTree(tree, 'output'))).toEqual([]);
    const [fov] = filterTree(tree, 'fov');
    expect(fov).toMatchObject({ id: 'x', path: ['Params'] }); // still shown with its path
  });
  it('an empty query is the tree', () => {
    expect(pickerRows(TREE, new Set(['entities']), '')).toEqual(
      flattenTree(TREE, new Set(['entities'])),
    );
    expect(ids(pickerRows(TREE, new Set(), 'cube'))).toEqual(['e:cube']);
  });
  it('gives the match ranges of the words, merged', () => {
    expect(matchRanges('free-particles', ['free', 'part'])).toEqual([
      [0, 4],
      [5, 9],
    ]);
    expect(matchRanges('Cube', ['ub', 'cu'])).toEqual([[0, 3]]);
    expect(matchRanges('Cube', [])).toEqual([]);
  });
});

describe('active item', () => {
  const rows = flattenTree(TREE, new Set(['entities']));
  it('stops are enabled rows and rows that say why they are not', () => {
    expect(rowStops(rows)).toEqual([true, true, true, true]);
    const plain = flattenTree(
      [
        {
          id: 'a',
          label: 'a',
          children: [
            { id: 'x', label: 'x', disabled: true },
            { id: 'y', label: 'y' },
          ],
        },
      ],
      new Set(['a']),
    );
    expect(rowStops(plain)).toEqual([true, false, true]);
  });
  it('the first enabled row is active, or the preferred one when it is enabled', () => {
    expect(initialActive(rows, null)).toBe('entities');
    expect(initialActive(rows, 'e:cube')).toBe('e:cube');
    expect(initialActive(rows, 'missing')).toBe('entities');
    const flat = filterTree(TREE, 'cam');
    expect(initialActive(flat, null)).toBe('p:camera.fov');
    expect(initialActive([], null)).toBeNull();
  });
});

describe('pickerKey', () => {
  const rows = flattenTree(TREE, new Set(['entities', 'params', 'g:vfx']));
  it('Up / Down / Home / End move over the stops', () => {
    expect(pickerKey(rows, 'e:cube', 'ArrowDown', true)).toEqual({ active: 'e:cam' });
    expect(pickerKey(rows, 'entities', 'ArrowUp', true)).toEqual({ active: 'p:camera.fov' });
    expect(pickerKey(rows, 'e:cube', 'Home', false)).toEqual({ active: 'entities' });
    expect(pickerKey(rows, 'e:cube', 'End', false)).toEqual({ active: 'p:camera.fov' });
  });
  it('Enter runs an enabled leaf, toggles a group, does nothing on a disabled leaf', () => {
    expect(pickerKey(rows, 'e:cube', 'Enter', true)).toEqual({ run: 'e:cube' });
    expect(pickerKey(rows, 'params', 'Enter', true)).toEqual({
      toggle: { id: 'params', expand: false },
    });
    expect(pickerKey(rows, 'e:cam', 'Enter', true)).toEqual({});
    expect(pickerKey(rows, null, 'Enter', true)).toEqual({});
  });
  it('Left / Right act on the tree only while the query is empty', () => {
    expect(pickerKey(rows, 'entities', 'ArrowLeft', true)).toEqual({
      toggle: { id: 'entities', expand: false },
    });
    expect(pickerKey(rows, 'e:cube', 'ArrowLeft', true)).toEqual({ active: 'entities' });
    expect(pickerKey(rows, 'entities', 'ArrowRight', true)).toEqual({ active: 'e:cube' });
    const closed = flattenTree(TREE, new Set());
    expect(pickerKey(closed, 'params', 'ArrowRight', true)).toEqual({
      toggle: { id: 'params', expand: true },
    });
    expect(pickerKey(closed, 'params', 'ArrowLeft', true)).toEqual({});
    expect(pickerKey(rows, 'entities', 'ArrowLeft', false)).toBeNull();
    expect(pickerKey(rows, 'entities', 'ArrowRight', false)).toBeNull();
  });
  it('other keys are not handled', () => {
    expect(pickerKey(rows, 'e:cube', 'a', true)).toBeNull();
  });
});

describe('windowing', () => {
  it('renders the visible rows plus an overscan, clamped', () => {
    expect(windowRange(1000, 0, 200, 20, 3)).toEqual({ start: 0, end: 13 });
    expect(windowRange(1000, 2000, 200, 20, 3)).toEqual({ start: 97, end: 113 });
    expect(windowRange(5, 0, 200, 20, 3)).toEqual({ start: 0, end: 5 });
  });
  it('scrolls the least that brings a row into view', () => {
    expect(scrollTopFor(0, 20, 100, 200)).toBe(0);
    expect(scrollTopFor(20, 20, 100, 200)).toBe(220);
    expect(scrollTopFor(2, 20, 100, 200)).toBe(40);
    expect(scrollTopFor(5, 20, 100, 200)).toBe(100);
  });
});
