import { describe, expect, it } from 'vitest';
import { applyDocOps, type DocOp, type DocPath } from '@render-riff/doc-ops';
import { fullTimeline } from './test-fixtures';
import type { TimelineAsset } from './types';
import { validateTimeline, validateTimelineEdit } from './validate';

type Obj = Record<string, unknown>;

/** Seeded PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function apply(doc: unknown, ops: DocOp[]): unknown {
  const r = applyDocOps(doc, ops);
  if (!r.ok) throw new Error(r.error.message);
  return r.doc;
}

const expectSame = (prev: unknown, next: unknown): void => {
  expect(validateTimelineEdit(prev, next)).toEqual(validateTimeline(next));
};

describe('validateTimelineEdit: targeted cases', () => {
  it('accepts a valid edit of one track and returns the document', () => {
    const prev = fullTimeline();
    const next = apply(prev, [
      {
        op: 'set',
        path: ['tracks', 'bloom', 'clips', 0, 'curves', 0, 'keys', 1, 'value'],
        value: 2,
      },
    ]);
    const r = validateTimelineEdit(prev, next);
    expect(r).toEqual({ ok: true, timeline: next });
  });

  it('reports a duplicate id at the unchanged track that comes later in the file', () => {
    const prev = fullTimeline();
    // The changed track (cam-move, index 0) takes the id of a marker in the unchanged track 3.
    const next = apply(prev, [{ op: 'set', path: ['tracks', 0, 'clips', 1, 'id'], value: 'm2' }]);
    const r = validateTimelineEdit(prev, next);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.map((e) => e.path)).toEqual(['$.tracks[3].markers[1].id']);
    expectSame(prev, next);
  });

  it('reports a duplicate id at the changed track when it comes later', () => {
    const prev = fullTimeline();
    const next = apply(prev, [{ op: 'set', path: ['tracks', 3, 'markers', 0, 'id'], value: 'c1' }]);
    expectSame(prev, next);
    expect(validateTimelineEdit(prev, next).ok).toBe(false);
  });

  it('re-checks every track when easings change (custom easing references)', () => {
    const prev = fullTimeline();
    const next = apply(prev, [{ op: 'remove', path: ['easings', 'snap'] }]);
    const r = validateTimelineEdit(prev, next);
    expect(r.ok).toBe(false);
    expectSame(prev, next);
  });

  it('checks document-wide fields (time model, top-level keys, track count)', () => {
    const prev = fullTimeline();
    for (const ops of [
      [{ op: 'set', path: ['duration'], value: 0 }],
      [{ op: 'set', path: ['displayRate', 'num'], value: 7 }],
      [{ op: 'set', path: ['extra'], value: 1 }],
      [{ op: 'remove', path: ['format'] }],
      [{ op: 'set', path: ['tracks'], value: 3 }],
    ] as DocOp[][])
      expectSame(prev, apply(prev, ops));
  });

  it('checks tempo and audio.volume edits (0037 §1): set, bad value, remove', () => {
    const prev = fullTimeline();
    const withTempo = apply(prev, [{ op: 'set', path: ['tempo'], value: { bpm: 128 } }]);
    expect(validateTimelineEdit(prev, withTempo).ok).toBe(true);
    expectSame(prev, withTempo);
    for (const ops of [
      [{ op: 'set', path: ['tempo', 'bpm'], value: 5 }],
      [{ op: 'set', path: ['tempo', 'beatsPerBar'], value: 0 }],
      [{ op: 'set', path: ['audio', 'volume'], value: 2 }],
    ] as DocOp[][]) {
      const next = apply(withTempo, ops);
      expect(validateTimelineEdit(withTempo, next).ok, JSON.stringify(ops)).toBe(false);
      expectSame(withTempo, next);
    }
    const removed = apply(withTempo, [{ op: 'remove', path: ['tempo'] }]);
    expect(validateTimelineEdit(withTempo, removed).ok).toBe(true);
  });

  it('fully checks a track that was moved to another index or reinserted', () => {
    const prev = fullTimeline();
    const t0 = prev.tracks[0]!;
    // Reordering keeps track objects (they stay known valid); their paths follow the new index.
    const next = { ...prev, tracks: [prev.tracks[3]!, prev.tracks[1]!, prev.tracks[2]!, t0] };
    expectSame(prev, next);
    const dup = { ...prev, tracks: [...prev.tracks, t0] };
    expectSame(prev, dup);
    expect(validateTimelineEdit(prev, dup).ok).toBe(false);
  });

  // EE4: an edit of easing key data (same easing names) re-checks only the changed easings and
  // trusts the tracks of the valid previous document; renames / deletes / new names do not.
  it('an easing key edit with the same names: same result as the full check', () => {
    const prev = fullTimeline();
    const edits: DocOp[][] = [
      [{ op: 'set', path: ['easings', 'snap', 'keys', 1, 'y'], value: 0.4 }],
      [{ op: 'set', path: ['easings', 'snap', 'keys', 1, 'x'], value: 1.5 }],
      [{ op: 'set', path: ['easings', 'snap', 'keys', 0, 'x'], value: 0.1 }],
      [{ op: 'set', path: ['easings', 'snap', 'keys', 1, 'interpolation'], value: 'bogus' }],
      [{ op: 'remove', path: ['easings', 'snap', 'keys', 1] }],
      [{ op: 'set', path: ['easings', 'snap', 'keys'], value: [] }],
    ];
    for (const ops of edits) expectSame(prev, apply(prev, ops));
    expect(
      validateTimelineEdit(
        prev,
        apply(prev, [{ op: 'set', path: ['easings', 'snap', 'keys', 1, 'y'], value: 0.4 }]),
      ).ok,
    ).toBe(true);
  });

  /** A valid prev whose first track is broken afterwards, in place (white box: never in the app). */
  const prevWithBrokenTrack = () => {
    const prev = fullTimeline();
    expect(validateTimeline(prev).ok).toBe(true);
    (prev.tracks[0] as unknown as Obj)['bogus'] = 1;
    return prev;
  };

  it('an easing key edit with the same names does not re-walk the shared tracks', () => {
    const prev = prevWithBrokenTrack();
    const next = apply(prev, [
      { op: 'set', path: ['easings', 'snap', 'keys', 1, 'y'], value: 0.4 },
    ]);
    expect(validateTimelineEdit(prev, next).ok).toBe(true); // the broken track was trusted
    expect(validateTimeline(next).ok).toBe(false);
  });

  const fullPathEdits: [string, DocOp[]][] = [
    ['a delete', [{ op: 'remove', path: ['easings', 'snap'] }]],
    [
      'a new name',
      [
        {
          op: 'set',
          path: ['easings', 'other'],
          value: {
            keys: [
              { x: 0, y: 0, interpolation: 'linear' },
              { x: 1, y: 1, interpolation: 'linear' },
            ],
          },
        },
      ],
    ],
    [
      'a rename',
      [{ op: 'set', path: ['easings'], value: { snap2: fullTimeline().easings!['snap'] } }],
    ],
    ['easings removed', [{ op: 'remove', path: ['easings'] }]],
  ];
  for (const [what, ops] of fullPathEdits)
    it(`${what} takes the full path (every track re-checked)`, () => {
      const prev = prevWithBrokenTrack();
      const r = validateTimelineEdit(prev, apply(prev, ops));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.map((e) => e.path)).toContain('$.tracks[0].bogus');
    });

  it('falls back to the full check when prev is not valid', () => {
    const bad = apply(fullTimeline(), [
      { op: 'set', path: ['tracks', 0, 'clips', 0, 'id'], value: 'm1' },
    ]);
    const next = apply(bad, [{ op: 'set', path: ['duration'], value: 100 }]);
    expectSame(bad, next);
    expectSame(42, next);
    expectSame(fullTimeline(), null);
  });
});

// ---- randomized equivalence ---------------------------------------------------------------------

const EASES = ['linear', 'quadOut', 'sineInOut', 'custom:snap', 'custom:nope', 'bogus'];
const INTERPS = ['constant', 'linear', 'cubic', 'ease', 'smooth'];

/** A valid timeline with several tracks of every kind, from the seed. */
function baseTimeline(rnd: () => number): TimelineAsset {
  const t = fullTimeline();
  const tracks: unknown[] = [...t.tracks];
  const n = 3 + Math.floor(rnd() * 6);
  for (let i = 0; i < n; i++) {
    const kind = ['property', 'param', 'activation', 'event'][Math.floor(rnd() * 4)]!;
    const nk = 1 + Math.floor(rnd() * 6);
    const keys = Array.from({ length: nk }, (_, k) => ({
      tick: k * 100,
      value: k,
      interpolation: 'linear',
    }));
    if (kind === 'property')
      tracks.push({
        id: `pt${i}`,
        kind,
        binding: `E${i}`,
        clips: [
          {
            id: `pc${i}a`,
            start: 0,
            duration: 1000,
            curves: [{ property: 'transform.r', channel: 1, keys }],
          },
          { id: `pc${i}b`, start: 2000, duration: 500, curves: [] },
        ],
      });
    else if (kind === 'param')
      tracks.push({
        id: `qt${i}`,
        kind,
        param: `p.${i}`,
        clips: [{ id: `qc${i}`, start: 10, duration: 1000, curves: [{ keys }] }],
      });
    else if (kind === 'activation')
      tracks.push({
        id: `at${i}`,
        kind,
        binding: `A${i}`,
        clips: [
          { id: `ac${i}a`, start: 0, duration: 10 },
          { id: `ac${i}b`, start: 20, duration: 10 },
        ],
      });
    else
      tracks.push({
        id: `et${i}`,
        kind,
        binding: 'Director',
        markers: [{ id: `em${i}`, tick: 5, event: 'go' }],
      });
  }
  return { ...t, tracks } as TimelineAsset;
}

/** Every path into the value, with the value there. */
function collect(v: unknown, path: DocPath, out: [DocPath, unknown][]): void {
  out.push([path, v]);
  if (Array.isArray(v)) v.forEach((c, i) => collect(c, [...path, i], out));
  else if (v !== null && typeof v === 'object')
    for (const [k, c] of Object.entries(v as Obj)) collect(c, [...path, k], out);
}

function allIds(doc: TimelineAsset): string[] {
  const ids: string[] = [];
  const all: [DocPath, unknown][] = [];
  collect(doc.tracks, [], all);
  for (const [p, v] of all) if (p[p.length - 1] === 'id' && typeof v === 'string') ids.push(v);
  return ids;
}

/** A value for the leaf at `key`: often plausible, sometimes broken. */
function randomValue(rnd: () => number, key: unknown, old: unknown, ids: string[]): unknown {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  const r = rnd();
  switch (key) {
    case 'id':
      return r < 0.5 ? pick(ids) : r < 0.9 ? `n${Math.floor(rnd() * 1000)}` : '';
    case 'tick':
    case 'start':
    case 'duration':
    case 'ticks':
      return r < 0.8 ? Math.floor(rnd() * 3000) - 200 : r < 0.9 ? 2 ** 31 : 1.5;
    case 'ease':
      return pick(EASES);
    case 'interpolation':
      return pick(INTERPS);
    case 'value':
      return r < 0.7 ? rnd() * 10 : r < 0.8 ? 'str' : r < 0.9 ? true : null;
    case 'kind':
      return pick(['property', 'param', 'activation', 'event', 'other']);
    case 'channel':
      return Math.floor(rnd() * 5) - 1;
    default:
      if (typeof old === 'number') return r < 0.7 ? old + Math.floor(rnd() * 10) - 5 : -1;
      if (typeof old === 'string') return r < 0.7 ? `${old}x` : '';
      if (typeof old === 'boolean') return !old;
      return r < 0.5 ? 1 : 'x';
  }
}

/** One random edit of the timeline (most into tracks, some document-wide). */
function randomOps(rnd: () => number, doc: TimelineAsset): DocOp[] {
  const r = rnd();
  const ids = allIds(doc);
  if (r < 0.05) {
    // Document-wide.
    const choices: DocOp[] = [
      { op: 'set', path: ['duration'], value: Math.floor(rnd() * 3) - 1 },
      { op: 'set', path: ['evaluation'], value: rnd() < 0.5 ? 'frameLocked' : 'bad' },
      { op: 'remove', path: ['easings', 'snap'] },
      {
        op: 'set',
        path: ['easings', 'other'],
        value: {
          keys: [
            { x: 0, y: 0, interpolation: 'linear' },
            { x: 1, y: 1, interpolation: 'linear' },
          ],
        },
      },
      { op: 'set', path: ['displayRate', 'den'], value: 7 },
      // EE4: easing key edits with the same names (the incremental path)
      { op: 'set', path: ['easings', 'snap', 'keys', 1, 'y'], value: rnd() * 2 - 0.5 },
      { op: 'set', path: ['easings', 'snap', 'keys', 1, 'x'], value: rnd() * 1.4 - 0.2 },
      { op: 'set', path: ['easings', 'snap', 'keys', 1, 'ease'], value: 'custom:snap' },
      { op: 'remove', path: ['easings', 'snap', 'keys', 1] },
    ];
    return [choices[Math.floor(rnd() * choices.length)]!];
  }
  const ti = Math.floor(rnd() * doc.tracks.length);
  const leaves: [DocPath, unknown][] = [];
  collect(doc.tracks[ti], ['tracks', ti], leaves);
  const [path, v] = leaves[Math.floor(rnd() * leaves.length)]!;
  const last = path[path.length - 1];
  if (r < 0.15 && Array.isArray(v) && v.length > 0) {
    // Insert a copy of an item (duplicate ids, order problems) or a changed copy.
    const item = JSON.parse(JSON.stringify(v[Math.floor(rnd() * v.length)])) as Obj;
    if (rnd() < 0.5 && item && typeof item === 'object' && 'id' in item)
      item['id'] = `x${Math.floor(rnd() * 1e6)}`;
    if (item && typeof item === 'object' && 'tick' in item) item['tick'] = Math.floor(rnd() * 1000);
    return [{ op: 'insert', path, index: Math.floor(rnd() * (v.length + 1)), value: item }];
  }
  if (r < 0.22 && typeof last === 'number') return [{ op: 'remove', path }];
  if (r < 0.27 && v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const keys = Object.keys(v as Obj);
    const k = keys[Math.floor(rnd() * keys.length)];
    if (k && k !== 'id') return [{ op: 'remove', path: [...path, k] }];
    return [{ op: 'set', path: [...path, 'unknownKey'], value: 1 }];
  }
  if (path.length === 2) return [{ op: 'remove', path }];
  if (Array.isArray(v) || (v !== null && typeof v === 'object'))
    return [{ op: 'set', path, value: rnd() < 0.5 ? [] : {} }];
  // Ids that address array items must stay; give the item a sibling's id via a set on the parent.
  if (last === 'id') {
    const parent = path.slice(0, -1);
    const item = leaves.find(
      ([p]) => p.length === parent.length && p.every((s, i) => s === parent[i]),
    )![1] as Obj;
    return [{ op: 'set', path: parent, value: { ...item, id: randomValue(rnd, 'id', v, ids) } }];
  }
  return [{ op: 'set', path, value: randomValue(rnd, last, v, ids) }];
}

describe('validateTimelineEdit: randomized equivalence with validateTimeline', () => {
  it('gives the same verdict and problems for 20 000 seeded edits', () => {
    let invalid = 0;
    let valid = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = rng(seed);
      let prev = baseTimeline(rnd);
      expect(validateTimeline(prev).ok).toBe(true);
      for (let i = 0; i < 100; i++) {
        let ops: DocOp[] = randomOps(rnd, prev);
        // A failed op (e.g. id clash on set) is retried with another edit.
        let r = applyDocOps(prev, ops);
        for (let tries = 0; !r.ok && tries < 5; tries++)
          r = applyDocOps(prev, (ops = randomOps(rnd, prev)));
        if (!r.ok) continue;
        const next = r.doc;
        const full = validateTimeline(next);
        const inc = validateTimelineEdit(prev, next);
        if (JSON.stringify(inc) !== JSON.stringify(full))
          throw new Error(
            `seed ${seed} step ${i}: ops ${JSON.stringify(ops)}\nfull ${JSON.stringify(full)}\ninc ${JSON.stringify(inc)}`,
          );
        expect(inc.ok).toBe(full.ok);
        if (full.ok) {
          valid++;
          prev = next as TimelineAsset; // chain from valid states (as a drag start would)
        } else invalid++;
      }
    }
    // The generator must exercise both verdicts.
    expect(valid).toBeGreaterThan(2000);
    expect(invalid).toBeGreaterThan(2000);
  });
});
