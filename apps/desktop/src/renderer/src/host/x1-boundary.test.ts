// Renderer-neutrality ratchets C1-C6 (decision 0030 §4, tasks X1-1 / X1-2): the editor value graph
// and main / shared / preload / utility gain no new coupling to the renderer packages
// (`@render-riff/{gpu-pass,render-graph,vfx,field}`) or renderer directories (C1-C3, C6); the
// protocol imports only neutral modules (C4); per-file counts of GPU identifiers / `'WebGPU'` /
// WGSL in editor-visible code do not grow (C5). Today's hits are in the generated baseline
// `x1-boundary.baseline.json`; it only shrinks.
//   shrink after a fix:   X1_UPDATE_BASELINE=1 npx vitest run apps/desktop/src/renderer/src/host/x1-boundary.test.ts
//   accept a new hit:     X1_UPDATE_BASELINE=all X1_BASELINE_DECISION=00NN ... (00NN names
//                         docs/decisions/00NN-*.md; new entries land in `leak` and under `_growth`,
//                         move one to `misplaced` by hand when it is neutral data waiting to move
//                         to packages/features). Growth without a recorded decision fails (M1).
// Fix for a new hit: move the neutral data to packages/features, or send a protocol message; the
// failure text names the rule and the fix.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as prettier from 'prettier';
import { describe, expect, it } from 'vitest';
import { createGraphIo, type GraphIo } from './import-graph';
import {
  ACCEPT_WITH_DECISION,
  BASELINE_FORMAT,
  baselineGrowth,
  C5_TARGET_DECLARATION,
  collectX1Hits,
  compareX1Baseline,
  emptyBaseline,
  REGENERATE,
  stripComments,
  unclassifiedHostFiles,
  unrecordedGrowth,
  updateX1Baseline,
  X1_RULES,
  type X1Baseline,
} from './x1-boundary';

const DESKTOP_SRC = path.join(__dirname, '..', '..', '..');
const REPO_ROOT = path.join(DESKTOP_SRC, '..', '..', '..');
const BASELINE_FILE = path.join(__dirname, 'x1-boundary.baseline.json');
const BASELINE_REL = 'apps/desktop/src/renderer/src/host/x1-boundary.baseline.json';

const META = {
  _format: BASELINE_FORMAT,
  _regenerate: REGENERATE,
  _accept: `${ACCEPT_WITH_DECISION} (only with a decision; records the new entries under _growth)`,
  _classes:
    'leak = renderer coupling that stays until a DTO / protocol message replaces it; misplaced = neutral data or editor code that lives in a renderer package / directory and moves out (decision 0030 §5 X1-4 / X1-5); C4 / C5 misplaced = a neutral type outside the modules the protocol may import (moves to host/protocol/** or packages/features), or renderer-only code outside the renderer directories (moves into them)',
};

type StoredBaseline = X1Baseline & { _format?: number };

function parseBaseline(text: string): StoredBaseline {
  const raw = JSON.parse(text) as Partial<StoredBaseline>;
  const out: StoredBaseline = emptyBaseline();
  for (const r of X1_RULES) if (raw[r]) Object.assign(out, { [r]: raw[r] });
  if (raw._growth) out._growth = raw._growth;
  if (raw._format) out._format = raw._format;
  return out;
}

function readBaseline(): StoredBaseline {
  return parseBaseline(fs.readFileSync(BASELINE_FILE, 'utf8'));
}

/** `docs/decisions/<id>-*.md` exists (`id` = the 4-digit number). */
function decisionExists(id: string): boolean {
  return (
    /^\d{4}$/.test(id) &&
    fs.readdirSync(path.join(REPO_ROOT, 'docs', 'decisions')).some((f) => f.startsWith(`${id}-`))
  );
}

/** For the tests that read the real tree or git history: seconds under machine load (default: 5 s). */
const SCAN = { timeout: 30_000 };

describe('renderer neutrality ratchets C1-C6 (decision 0030 §4)', () => {
  it('the tree matches the generated baseline (no new hit, no stale entry)', SCAN, async () => {
    const io = createGraphIo(fs, path);
    const hits = collectX1Hits(io, DESKTOP_SRC);
    const mode = process.env['X1_UPDATE_BASELINE'];
    if (mode === '1' || mode === 'all') {
      const decision = process.env['X1_BASELINE_DECISION'];
      if (mode === 'all' && !(decision && decisionExists(decision)))
        throw new Error(
          `X1_UPDATE_BASELINE=all needs X1_BASELINE_DECISION=<00NN> naming an existing docs/decisions/<00NN>-*.md (got '${decision ?? ''}'): ${ACCEPT_WITH_DECISION}`,
        );
      const prev = fs.existsSync(BASELINE_FILE) ? readBaseline() : emptyBaseline();
      const next = updateX1Baseline(hits, prev, mode === 'all' ? 'all' : 'shrink', decision);
      // written in the repo's Prettier style, so the regenerated file passes the format check
      const options = (await prettier.resolveConfig(BASELINE_FILE)) ?? {};
      const text = JSON.stringify({ ...META, ...next }, null, 2);
      fs.writeFileSync(BASELINE_FILE, await prettier.format(text, { ...options, parser: 'json' }));
    }
    const problems = [
      ...compareX1Baseline(hits, readBaseline()),
      ...unclassifiedHostFiles(io, DESKTOP_SRC),
    ];
    expect(problems, 'renderer neutrality (X1): see docs/architecture.md').toEqual([]);
  });

  // M1: the working tree against HEAD, and every commit that changed the baseline against its
  // parent (from format 2 on): an entry added or a C5 count raised needs a `_growth` decision.
  it('the baseline grows only with a recorded decision (working tree and history)', SCAN, () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const at = (rev: string): StoredBaseline | null => {
      try {
        return parseBaseline(git('show', `${rev}:${BASELINE_REL}`));
      } catch {
        return null; // not in that commit (created there) or no history (shallow clone)
      }
    };
    const pairs: [string, StoredBaseline | null, StoredBaseline | null][] = [
      ['working tree vs HEAD', at('HEAD'), readBaseline()],
    ];
    for (const sha of git('log', '--format=%H', '--', BASELINE_REL).split('\n').filter(Boolean))
      pairs.push([`commit ${sha.slice(0, 10)}`, at(`${sha}^`), at(sha)]);
    const problems = pairs.flatMap(([label, prev, next]) =>
      prev && next && (prev._format ?? 1) >= BASELINE_FORMAT
        ? unrecordedGrowth(prev, next, decisionExists).map((m) => `${label}: ${m}`)
        : [],
    );
    expect(problems).toEqual([]);
  });

  it('H1: a new type name from a target the protocol already imports is a new C4 hit', SCAN, () => {
    const real = createGraphIo(fs, path);
    const protocol = path.join(__dirname, 'protocol.ts');
    const text = fs.readFileSync(protocol, 'utf8');
    const probe = text.replace(
      "import type { GraphCapture } from '@render-riff/render-graph';",
      "import type { GraphCapture, GpuTimingSample } from '@render-riff/render-graph';",
    );
    expect(probe).not.toBe(text);
    const io = { ...real, read: (f: string) => (f === protocol ? probe : real.read(f)) };
    const problems = compareX1Baseline(collectX1Hits(io, DESKTOP_SRC), readBaseline());
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      'C4 new hit: the protocol imports a type from outside the neutral modules',
    );
    expect(problems[0]).toContain(
      'renderer/src/host/protocol.ts -> @render-riff/render-graph {GpuTimingSample}',
    );
    expect(problems[0]).toContain('plain DTO');
  });
});

/** In-memory tree for the fixture tests (posix paths under /d = apps/desktop/src). */
function fixtureIo(files: Record<string, string>): GraphIo {
  // keys starting with `/` are absolute (e.g. `/packages/...`: packages sit at /d/../../../packages)
  const abs = Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k.startsWith('/') ? k : `/d/${k}`, v]),
  );
  const p = path.posix;
  return {
    read: (f) => abs[f] ?? '',
    exists: (f) => f in abs,
    list: (d) => {
      const names = new Map<string, boolean>();
      for (const f of Object.keys(abs)) {
        if (!f.startsWith(`${d}/`)) continue;
        const [head, ...rest] = f.slice(d.length + 1).split('/');
        names.set(head!, rest.length > 0);
      }
      return [...names].map(([name, dir]) => ({ name, dir }));
    },
    dirname: p.dirname,
    resolve: p.resolve,
    join: p.join,
    relative: p.relative,
    isAbsolute: p.isAbsolute,
  };
}

const ENTRY = 'renderer/src/editor-main.tsx';

describe('X1 ratchet rules on fixtures', () => {
  it('C1: an editor file value-importing @render-riff/vfx fails, naming the rule and the fix', () => {
    const io = fixtureIo({
      [ENTRY]: "import './inspector/panel';\n",
      'renderer/src/inspector/panel.ts': "import { THROTTLE_PARAM } from '@render-riff/vfx';\n",
    });
    const problems = compareX1Baseline(collectX1Hits(io, '/d'), emptyBaseline());
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('C1 new hit');
    expect(problems[0]).toContain('renderer/src/inspector/panel.ts -> @render-riff/vfx');
    expect(problems[0]).toContain('move the neutral data / function to packages/features');
  });

  it('C1 counts value imports only; C2 records a direct `import type` (type edges not followed)', () => {
    const io = fixtureIo({
      [ENTRY]: "import './a';\nimport type { X } from './typed-only';\n",
      'renderer/src/a.ts': "import type { GraphCapture } from '@render-riff/render-graph';\n",
      'renderer/src/typed-only.ts':
        "import { DEFAULT_SDF } from '@render-riff/render-graph/standard';\n",
    });
    const hits = collectX1Hits(io, '/d');
    expect(hits.map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C2 renderer/src/a.ts -> @render-riff/render-graph {GraphCapture}',
    ]);
    expect(compareX1Baseline(hits, emptyBaseline())[0]).toContain('DTO');
  });

  it('C3: main / shared / preload / utility imports count (type imports too); *.test.ts ignored', () => {
    const io = fixtureIo({
      [ENTRY]: '',
      'main/smoke.ts':
        "import { DEFAULT_SDF_MAP_GLSL } from '@render-riff/render-graph/standard';\n",
      'shared/types.ts': "import type { GraphCapture } from '@render-riff/render-graph';\n",
      'utility/x.test.ts': "import { FREE_LAYOUT } from '@render-riff/vfx';\n",
      'main/ok.ts': "import { SDF_MAP_SKETCH } from '@render-riff/scene';\n",
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C3 main/smoke.ts -> @render-riff/render-graph {DEFAULT_SDF_MAP_GLSL}',
      'C3 shared/types.ts -> @render-riff/render-graph {GraphCapture}',
    ]);
  });

  it('C6: the editor reaching a renderer-directory file is a hit, with the chain', () => {
    const io = fixtureIo({
      [ENTRY]: "import './show/deck';\n",
      'renderer/src/show/deck.ts':
        "import '../stage3/camera/mat4';\nimport '../host/render-host';\nimport '../host/protocol';\n",
      'renderer/src/stage3/camera/mat4.ts': '',
      'renderer/src/host/render-host.ts': '',
      'renderer/src/host/protocol.ts': '',
    });
    const hits = collectX1Hits(io, '/d');
    expect(hits.map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C6 renderer/src/host/render-host.ts',
      'C6 renderer/src/stage3/camera/mat4.ts',
    ]);
    expect(hits[1]!.detail).toContain('renderer/src/show/deck.ts <- renderer/src/editor-main.tsx');
  });

  it('a baseline entry that no longer occurs fails and names the regenerate command', () => {
    const base = emptyBaseline();
    base.C1.misplaced.push('renderer/src/host/post-params.ts -> @render-riff/render-graph');
    const problems = compareX1Baseline([], base);
    expect(problems).toEqual([
      `C1 baseline entry no longer occurs: renderer/src/host/post-params.ts -> @render-riff/render-graph. Shrink the baseline: ${REGENERATE}`,
    ]);
  });

  it('update: shrink drops stale entries, keeps classes, adds nothing; all adds new hits as leak', () => {
    const base = emptyBaseline();
    base.C3.misplaced.push('main/a.ts -> @render-riff/vfx', 'main/gone.ts -> @render-riff/vfx');
    const hits = [
      { rule: 'C3' as const, key: 'main/a.ts -> @render-riff/vfx', detail: '' },
      { rule: 'C3' as const, key: 'main/new.ts -> @render-riff/vfx', detail: '' },
    ];
    expect(updateX1Baseline(hits, base, 'shrink').C3).toEqual({
      leak: [],
      misplaced: ['main/a.ts -> @render-riff/vfx'],
    });
    expect(updateX1Baseline(hits, base, 'all', '0030').C3).toEqual({
      leak: ['main/new.ts -> @render-riff/vfx'],
      misplaced: ['main/a.ts -> @render-riff/vfx'],
    });
  });
});

const PROTOCOL = 'renderer/src/host/protocol.ts';

describe('X1-2 ratchets C4 (protocol imports) and C5 (GPU / WGSL identifiers) on fixtures', () => {
  it('C4: the protocol may import scene / timeline / params / features, shared/** and protocol/**', () => {
    const io = fixtureIo({
      [ENTRY]: "import './host/protocol';\n",
      [PROTOCOL]: [
        "import type { Scene } from '@render-riff/scene';",
        "import type { DocOp } from '@render-riff/timeline';",
        "import type { ParamValue } from '@render-riff/params';",
        "import type { FeatureId } from '@render-riff/features/ids';",
        "import type { MonitorName } from '../../../shared/monitors';",
        "import type { Dto } from './protocol/dto';",
        "import type { GraphCapture } from '@render-riff/render-graph';",
        "import type { HostStats } from './render-host';",
        "import type { MidiBinding } from '../midi/mapping';",
        '',
      ].join('\n'),
      'renderer/src/host/protocol/dto.ts': "export type { X } from '../../stage3/x';\n",
      'renderer/src/host/render-host.ts': '',
      'renderer/src/midi/mapping.ts': '',
      'renderer/src/stage3/x.ts': '',
      'shared/monitors.ts': '',
    });
    const c4 = collectX1Hits(io, '/d').filter((h) => h.rule === 'C4');
    expect(c4.map((h) => h.key)).toEqual([
      'renderer/src/host/protocol.ts -> @render-riff/render-graph {GraphCapture}',
      'renderer/src/host/protocol.ts -> renderer/src/host/render-host.ts {HostStats}',
      'renderer/src/host/protocol.ts -> renderer/src/midi/mapping.ts {MidiBinding}',
      'renderer/src/host/protocol/dto.ts -> renderer/src/stage3/x.ts {X}',
    ]);
    const problems = compareX1Baseline(c4, emptyBaseline());
    expect(problems[0]).toContain('C4 new hit');
    expect(problems[0]).toContain('plain DTO');
  });

  it('C5: comments are stripped, strings are not', () => {
    expect(stripComments('a // GPUTexture\nb /* wgsl */ c \'// x\' "/* y */" `//z`')).toBe(
      'a \nb  c \'// x\' "/* y */" `//z`',
    );
  });

  it("C5: adding 'WebGPU' or a GPUTextureFormat field to the real protocol.ts fails", () => {
    const real = fs.readFileSync(path.join(__dirname, 'protocol.ts'), 'utf8');
    const tree = (protocol: string) =>
      fixtureIo({ [ENTRY]: "import './host/protocol';\n", [PROTOCOL]: protocol });
    const base = updateX1Baseline(collectX1Hits(tree(real), '/d'), emptyBaseline(), 'all', '0030');
    expect(compareX1Baseline(collectX1Hits(tree(real), '/d'), base)).toEqual([]);

    const backend = `${real}\nexport type BackendInfo = { backend: 'WebGPU' };\n`;
    const backendProblems = compareX1Baseline(collectX1Hits(tree(backend), '/d'), base);
    expect(backendProblems).toHaveLength(1);
    expect(backendProblems[0]).toContain(`C5 count grew: ${PROTOCOL} ['WebGPU']`);
    expect(backendProblems[0]).toContain('catalogue feature / param / slot id');

    const field = real.replace(
      /export type EngineCommand =/,
      'export type Fmt = { format: GPUTextureFormat };\nexport type EngineCommand =',
    );
    expect(field).not.toBe(real);
    const fieldProblems = compareX1Baseline(collectX1Hits(tree(field), '/d'), base);
    expect(fieldProblems).toHaveLength(1);
    expect(fieldProblems[0]).toContain(`C5 count grew: ${PROTOCOL} [GPU*]`);
  });

  it('C5: a new file under packages/scene mentioning wgsl fails; packages outside the scope do not', () => {
    const io = fixtureIo({
      [ENTRY]: '',
      '/packages/scene/src/shader-text.ts': "export const language = 'wgsl';\n",
      '/packages/scene/src/shader-text.test.ts': "export const language = 'wgsl';\n",
      '/packages/render-graph/src/x.ts': 'export const t: GPUTexture | null = null; // wgsl\n',
      'main/gpu.ts': 'export const hasGpu = !!navigator.gpu;\n',
    });
    const hits = collectX1Hits(io, '/d');
    expect(hits.map((h) => `${h.rule} ${h.key} ${h.count}`)).toEqual([
      'C5 main/gpu.ts [navigator.gpu] 1',
      'C5 packages/scene/src/shader-text.ts [wgsl] 1',
    ]);
    const problems = compareX1Baseline(hits, emptyBaseline());
    expect(problems[1]).toBe(
      "C5 count grew: packages/scene/src/shader-text.ts [wgsl]: 1 (baseline 0): editor-visible code names a GPU / WGSL / 'WebGPU' identifier. Fix: refer to the renderer by catalogue feature / param / slot id, tag shader text with its language ({language, text}) in a protocol DTO, or keep the code in the renderer (decision 0030 §4 C5).",
    );
  });

  it("C5 exemption: only the profile module's shaderTarget values are target declarations (X1-4)", () => {
    const io = fixtureIo({
      [ENTRY]: '',
      [`/${C5_TARGET_DECLARATION.file}`]: [
        "export type ShaderTarget = 'wgsl' | 'glsl-es-300' | 'three';",
        "export const WEBGPU_PROFILE = { id: 'webgpu', shaderTarget: 'wgsl' };",
        "export const OTHER = { shaderTarget: 'glsl-es-300', template: 'wgsl' };",
        '',
      ].join('\n'),
      '/packages/features/src/slots.ts': "export const P = { shaderTarget: 'wgsl' };\n",
    });
    const hits = collectX1Hits(io, '/d');
    // Other wgsl text in the profile module and any shaderTarget outside it still count.
    expect(hits.map((h) => `${h.rule} ${h.key} ${h.count}`)).toEqual([
      'C5 packages/features/src/profiles.ts [wgsl] 1',
      'C5 packages/features/src/slots.ts [wgsl] 1',
    ]);
    expect(compareX1Baseline(hits, emptyBaseline())).toHaveLength(2);
  });

  it('C5: a count that fell fails until the baseline shrinks; update keeps classes and lowers counts', () => {
    const base = emptyBaseline();
    base.C5.misplaced['main/a.ts [GPU*]'] = 3;
    base.C5.leak['main/gone.ts [wgsl]'] = 1;
    const hits = [{ rule: 'C5' as const, key: 'main/a.ts [GPU*]', detail: '', count: 2 }];
    expect(compareX1Baseline(hits, base)).toEqual([
      `C5 count fell: main/a.ts [GPU*]: 2 (baseline 3). Shrink the baseline: ${REGENERATE}`,
      `C5 count fell: main/gone.ts [wgsl]: 0 (baseline 1). Shrink the baseline: ${REGENERATE}`,
    ]);
    expect(updateX1Baseline(hits, base, 'shrink').C5).toEqual({
      leak: {},
      misplaced: { 'main/a.ts [GPU*]': 2 },
    });
    const grown = [{ ...hits[0]!, count: 5 }];
    expect(updateX1Baseline(grown, base, 'shrink').C5.misplaced).toEqual({ 'main/a.ts [GPU*]': 3 });
    expect(updateX1Baseline(grown, base, 'all', '0030').C5.misplaced).toEqual({
      'main/a.ts [GPU*]': 5,
    });
  });
});

describe('RX1: hardened ratchets on fixtures', () => {
  it('H1 / C2: a new name from an already-imported renderer package is a new hit', () => {
    const tree = (names: string) =>
      fixtureIo({
        [ENTRY]: "import './fd';\n",
        'renderer/src/fd.ts': `import type { ${names} } from '@render-riff/render-graph';\n`,
      });
    const base = updateX1Baseline(
      collectX1Hits(tree('GraphCapture'), '/d'),
      emptyBaseline(),
      'all',
      '0030',
    );
    expect(compareX1Baseline(collectX1Hits(tree('GraphCapture'), '/d'), base)).toEqual([]);
    const problems = compareX1Baseline(collectX1Hits(tree('GraphCapture, PassRecord'), '/d'), base);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('C2 new hit');
    expect(problems[0]).toContain('renderer/src/fd.ts -> @render-riff/render-graph {PassRecord}');
  });

  it('import names: default, namespace, aliases, inline type, export * / export { } from', () => {
    const io = fixtureIo({
      '/packages/scene/src/a.ts': '',
      [PROTOCOL]: [
        "import D, { type A, B as C } from '@render-riff/vfx';",
        "import * as NS from '@render-riff/field';",
        "export * from '@render-riff/gpu-pass';",
        "export { E as F } from '@render-riff/render-graph';",
        "import '@render-riff/other';",
        '',
      ].join('\n'),
    });
    expect(
      collectX1Hits(io, '/d')
        .filter((h) => h.rule === 'C4')
        .map((h) => h.key.replace('renderer/src/host/protocol.ts -> ', '')),
    ).toEqual([
      '@render-riff/field {*}',
      '@render-riff/gpu-pass {*}',
      '@render-riff/other {*}',
      '@render-riff/render-graph {E}',
      '@render-riff/vfx {A}',
      '@render-riff/vfx {B}',
      '@render-riff/vfx {default}',
    ]);
  });

  it('M2: a comment with \' / " / ; inside a multi-line import list keeps the edge', () => {
    const io = fixtureIo({
      [ENTRY]: [
        'import {',
        "  A, // the renderer's lane id",
        '  B, /* "quoted"; */',
        "} from '@render-riff/vfx';",
        '',
      ].join('\n'),
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C1 renderer/src/editor-main.tsx -> @render-riff/vfx {A}',
      'C1 renderer/src/editor-main.tsx -> @render-riff/vfx {B}',
    ]);
  });

  it('L1: dynamic imports with a comment before the argument or a plain template literal count', () => {
    const io = fixtureIo({
      [ENTRY]: [
        "void import(/* @vite-ignore */ '@render-riff/vfx');",
        'void import(`@render-riff/field`);',
        '',
      ].join('\n'),
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C1 renderer/src/editor-main.tsx -> @render-riff/field {*}',
      'C1 renderer/src/editor-main.tsx -> @render-riff/vfx {*}',
    ]);
  });

  it('L3: a regex literal containing // or quotes does not hide the rest of the line', () => {
    expect(stripComments("const re = /\\/\\//; const t = 'x'; // c")).toBe(
      "const re = /\\/\\//; const t = 'x'; ",
    );
    expect(stripComments('const r = /[\'"]/g, g: GPUTexture = x; // c')).toBe(
      'const r = /[\'"]/g, g: GPUTexture = x; ',
    );
    expect(stripComments('const half = a / 2; // b / c')).toBe('const half = a / 2; ');
    const io = fixtureIo({
      'main/re.ts': 'const re = /\\/\\//; export const t: GPUTexture | null = null;\n',
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key} ${h.count}`)).toEqual([
      'C5 main/re.ts [GPU*] 1',
    ]);
  });

  it('M3 / C2: a renderer type re-exported by a local file outside the value graph counts', () => {
    const io = fixtureIo({
      [ENTRY]: "import './panel';\n",
      'renderer/src/panel.ts': "import type { G, H, Own } from './types';\nexport const p = 1;\n",
      'renderer/src/types.ts': [
        "export type { GraphCapture as G } from '@render-riff/render-graph';",
        "export * from './more';",
        'export type Own = { a: number };',
        '',
      ].join('\n'),
      'renderer/src/more.ts':
        "import type { FieldStats } from '@render-riff/field';\nexport type { FieldStats as H };\n",
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C2 renderer/src/panel.ts -> @render-riff/field {FieldStats}',
      'C2 renderer/src/panel.ts -> @render-riff/render-graph {GraphCapture}',
    ]);
  });

  it('M3 / C4: a renderer type re-exported through src/shared counts; C3 sees shared -> renderer/src', () => {
    const io = fixtureIo({
      [ENTRY]: '',
      [PROTOCOL]: "import type { Pose, Ok } from '../../../shared/probe';\n",
      'shared/probe.ts': [
        "export type { Stage3ViewState as Pose } from '../renderer/src/stage3/view/stage3-view';",
        "export type { Ok } from './ok';",
        '',
      ].join('\n'),
      'shared/ok.ts': 'export type Ok = 1;\n',
      'renderer/src/stage3/view/stage3-view.ts': 'export type Stage3ViewState = {};\n',
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C3 shared/probe.ts -> renderer/src/stage3/view/stage3-view.ts {Stage3ViewState}',
      'C4 renderer/src/host/protocol.ts -> renderer/src/stage3/view/stage3-view.ts {Stage3ViewState}',
    ]);
  });

  it("M4: navigator?.gpu, navigator['gpu'] and 'gpu' in navigator count as navigator.gpu", () => {
    const io = fixtureIo({
      'main/a.ts': [
        'export const a = globalThis.navigator?.gpu;',
        "export const b = navigator['gpu'];",
        "export const c = 'gpu' in navigator;",
        "export const d = 'gpu' in o ? o.gpu : null;",
        '',
      ].join('\n'),
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key} ${h.count}`)).toEqual([
      'C5 main/a.ts [navigator.gpu] 3',
    ]);
  });

  it('L4: the static part of main.tsx is editor code; its role / dev-page imports are not', () => {
    const io = fixtureIo({
      [ENTRY]: '',
      'renderer/src/main.tsx': [
        "import { flag } from './kit/flag';",
        "void import('./output-main');",
        "void import('./spike/sv01');",
        '',
      ].join('\n'),
      'renderer/src/kit/flag.ts': "import { FREE_LAYOUT } from '@render-riff/vfx';\n",
      'renderer/src/output-main.tsx': "import '@render-riff/render-graph';\n",
      'renderer/src/spike/sv01.ts': "import '@render-riff/field';\n",
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C1 renderer/src/kit/flag.ts -> @render-riff/vfx {FREE_LAYOUT}',
    ]);
  });

  it('L5: a host/ file in neither RENDERER_PATHS nor HOST_NON_RENDERER fails with the fix', () => {
    const io = fixtureIo({
      'renderer/src/host/render-host.ts': '',
      'renderer/src/host/protocol.ts': '',
      'renderer/src/host/protocol/dto.ts': '',
      'renderer/src/host/new-pass.ts': '',
      'renderer/src/host/new-pass.test.ts': '',
    });
    const problems = unclassifiedHostFiles(io, '/d');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('renderer/src/host/new-pass.ts is not classified');
    expect(problems[0]).toContain('RENDERER_PATHS');
  });

  it('L6: an editor-graph file named *.test.ts is still checked', () => {
    const io = fixtureIo({
      [ENTRY]: "import './inspector/h.test';\n",
      'renderer/src/inspector/h.test.ts': "import { X } from '@render-riff/vfx';\n",
    });
    expect(collectX1Hits(io, '/d').map((h) => `${h.rule} ${h.key}`)).toEqual([
      'C1 renderer/src/inspector/h.test.ts -> @render-riff/vfx {X}',
    ]);
  });

  it('M1: growth needs a _growth decision; =all needs a decision and records it', () => {
    const prev = emptyBaseline();
    prev.C4.leak.push('p.ts -> @render-riff/vfx {A}');
    prev.C5.leak['main/a.ts [GPU*]'] = 1;
    const next = emptyBaseline();
    next.C4.leak.push('p.ts -> @render-riff/vfx {A}', 'p.ts -> @render-riff/vfx {B}');
    next.C5.misplaced['main/a.ts [GPU*]'] = 2; // moved class and raised
    expect(baselineGrowth(prev, next)).toEqual([
      'C4 p.ts -> @render-riff/vfx {B}',
      'C5 main/a.ts [GPU*]',
    ]);
    const problems = unrecordedGrowth(prev, next, () => true);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(
      'X1 baseline grew: C4 p.ts -> @render-riff/vfx {B} (no decision recorded)',
    );
    expect(problems[0]).toContain('X1_BASELINE_DECISION=<00NN>');
    next._growth = { 'C4 p.ts -> @render-riff/vfx {B}': '0030', 'C5 main/a.ts [GPU*]': '9999' };
    expect(unrecordedGrowth(prev, next, (id) => id === '0030')).toEqual([
      expect.stringContaining('its _growth decision 9999 has no docs/decisions/9999-*.md'),
    ]);
    // shrink-only update: no growth, and a moved class is not growth
    const hits = [{ rule: 'C4' as const, key: 'p.ts -> @render-riff/vfx {A}', detail: '' }];
    expect(baselineGrowth(prev, updateX1Baseline(hits, prev, 'shrink'))).toEqual([]);
    expect(() => updateX1Baseline(hits, prev, 'all')).toThrow('X1_BASELINE_DECISION=<00NN>');
    const more = [
      ...hits,
      { rule: 'C4' as const, key: 'p.ts -> @render-riff/vfx {C}', detail: '' },
    ];
    const accepted = updateX1Baseline(more, prev, 'all', '0030');
    expect(accepted._growth).toEqual({ 'C4 p.ts -> @render-riff/vfx {C}': '0030' });
    expect(unrecordedGrowth(prev, accepted, (id) => id === '0030')).toEqual([]);
    // the record stays while the entry does, and goes with it
    expect(updateX1Baseline(more, accepted, 'shrink')._growth).toEqual(accepted._growth);
    expect(updateX1Baseline(hits, accepted, 'shrink')._growth).toEqual({});
  });
});
