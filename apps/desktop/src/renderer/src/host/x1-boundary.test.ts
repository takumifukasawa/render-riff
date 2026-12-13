// Renderer-neutrality ratchets C1-C6 (decision 0030 §4, tasks X1-1 / X1-2): the editor value graph
// and main / shared / preload / utility gain no new coupling to the renderer packages
// (`@render-riff/{gpu-pass,render-graph,vfx,field}`) or renderer directories (C1-C3, C6); the
// protocol imports only neutral modules (C4); per-file counts of GPU identifiers / `'WebGPU'` /
// WGSL in editor-visible code do not grow (C5). Today's hits are in the generated baseline
// `x1-boundary.baseline.json`; it only shrinks.
//   shrink after a fix:   X1_UPDATE_BASELINE=1 npx vitest run apps/desktop/src/renderer/src/host/x1-boundary.test.ts
//   accept a new hit:     X1_UPDATE_BASELINE=all ... (only with a decision in docs/decisions; new
//                         entries land in `leak`, move one to `misplaced` by hand when it is neutral
//                         data waiting to move to packages/features)
// Fix for a new hit: move the neutral data to packages/features, or send a protocol message; the
// failure text names the rule and the fix.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as prettier from 'prettier';
import { describe, expect, it } from 'vitest';
import { createGraphIo, type GraphIo } from './import-graph';
import {
  C5_TARGET_DECLARATION,
  collectX1Hits,
  compareX1Baseline,
  emptyBaseline,
  REGENERATE,
  stripComments,
  updateX1Baseline,
  X1_RULES,
  type X1Baseline,
} from './x1-boundary';

const DESKTOP_SRC = path.join(__dirname, '..', '..', '..');
const BASELINE_FILE = path.join(__dirname, 'x1-boundary.baseline.json');

const META = {
  _regenerate: REGENERATE,
  _classes:
    'leak = renderer coupling that stays until a DTO / protocol message replaces it; misplaced = neutral data or editor code that lives in a renderer package / directory and moves out (decision 0030 §5 X1-4 / X1-5); C4 / C5 misplaced = a neutral type outside the modules the protocol may import (moves to host/protocol/** or packages/features), or renderer-only code outside the renderer directories (moves into them)',
};

function readBaseline(): X1Baseline {
  const raw = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as Partial<X1Baseline>;
  const out = emptyBaseline();
  for (const r of X1_RULES) if (raw[r]) Object.assign(out, { [r]: raw[r] });
  return out;
}

describe('renderer neutrality ratchets C1-C6 (decision 0030 §4)', () => {
  it('the tree matches the generated baseline (no new hit, no stale entry)', async () => {
    const hits = collectX1Hits(createGraphIo(fs, path), DESKTOP_SRC);
    const mode = process.env['X1_UPDATE_BASELINE'];
    if (mode === '1' || mode === 'all') {
      const prev = fs.existsSync(BASELINE_FILE) ? readBaseline() : emptyBaseline();
      const next = updateX1Baseline(hits, prev, mode === 'all' ? 'all' : 'shrink');
      // written in the repo's Prettier style, so the regenerated file passes the format check
      const options = (await prettier.resolveConfig(BASELINE_FILE)) ?? {};
      const text = JSON.stringify({ ...META, ...next }, null, 2);
      fs.writeFileSync(BASELINE_FILE, await prettier.format(text, { ...options, parser: 'json' }));
      if (mode === 'all') return;
    }
    const problems = compareX1Baseline(hits, readBaseline());
    expect(problems, 'renderer neutrality (X1): see docs/architecture.md').toEqual([]);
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
      'C2 renderer/src/a.ts -> @render-riff/render-graph',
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
      'C3 main/smoke.ts -> @render-riff/render-graph',
      'C3 shared/types.ts -> @render-riff/render-graph',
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
    expect(updateX1Baseline(hits, base, 'all').C3).toEqual({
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
      'renderer/src/host/protocol.ts -> @render-riff/render-graph',
      'renderer/src/host/protocol.ts -> renderer/src/host/render-host.ts',
      'renderer/src/host/protocol.ts -> renderer/src/midi/mapping.ts',
      'renderer/src/host/protocol/dto.ts -> renderer/src/stage3/x.ts',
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
    const base = updateX1Baseline(collectX1Hits(tree(real), '/d'), emptyBaseline(), 'all');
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
    expect(updateX1Baseline(grown, base, 'all').C5.misplaced).toEqual({ 'main/a.ts [GPU*]': 5 });
  });
});
