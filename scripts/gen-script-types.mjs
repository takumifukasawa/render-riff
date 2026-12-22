#!/usr/bin/env node
// SB04 (decision 0022 E): the `.d.ts` files the app writes into a project's `.render-riff/types/`,
// generated from the TypeScript sources of packages/scene (declaration emit), never hand-copied:
// `apps/desktop/resources/script-types/` (committed; electron-builder ships it as the
// `script-types` resource). Layout:
//   core/index.d.ts      what `import ... from 'render-riff'` gives (the runtime shim's exports)
//   core/<file>.d.ts     the emitted declarations of the scene sources the index reaches
//   modules/<name>.d.ts  `render-riff/<name>`: one per built-in module other than the core
// Usage: node scripts/gen-script-types.mjs [--check]
//   (no flag)  rewrite apps/desktop/resources/script-types
//   --check    exit 1 when the committed files differ from what the sources generate
// A test (scripts/gen-script-types.test.mjs) runs the same check. Fix: `npm run gen:script-types`.
import console from 'node:console';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(root, 'packages', 'scene', 'src');
export const SCRIPT_TYPES_DIR = join(root, 'apps', 'desktop', 'resources', 'script-types');

/**
 * Values `render-riff` exports at runtime (renderer/src/scripts/script-api.ts: CORE_API + the core
 * module's `exports`), by the file that defines them. A test compares this list with the real API
 * object, so a runtime export without a type (or the other way round) fails.
 */
const CORE_VALUES = [
  ['script', ['defineComponent', 'prop']],
  ['modules', ['defineModule']],
  ['types', ['Entity']],
  ['core-components', ['Orbit', 'Follow']],
  ['rotation', ['fromQuat', 'toQuat']],
];
/** Types besides every type of script.ts that scripts meet. */
const CORE_TYPES = [
  [
    'types',
    [
      'Vec3',
      'Quat',
      'EulerDeg',
      'Transform',
      'JsonObject',
      'ComponentItem',
      'EntityToken',
      'Animatable',
    ],
  ],
  ['modules', ['ModuleSpec', 'ModuleDefinition', 'SystemDef', 'SystemStage', 'SystemOrder']],
];
/**
 * SC02: `render-riff/midi` (packages/scene/src/midi.ts). Self-contained (a project has only these
 * files); a test checks it against the runtime's types (`MidiScriptApi`, `MidiNoteEvent`).
 */
const MIDI_TYPES = `// render-riff/midi: MIDI input (a plugin module: when it is disabled this file is not written).
// The values are latched at the start of each frame: every hook of one frame (each fixedUpdate
// step, update, lateUpdate) reads the same CC values and note events. onEnable / start see the
// previous frame's (on the first frame of a Play: the CC values at Play, no notes).

/** One note event of the current frame. */
export type MidiNoteEvent = {
  /** \`off\` also for a note on with velocity 0. */
  readonly type: 'on' | 'off';
  /** 1..16. */
  readonly channel: number;
  /** 0..127 (60 = middle C). */
  readonly note: number;
  /** 0..1 (raw / 127). */
  readonly velocity: number;
  /** 0..127. */
  readonly velocityRaw: number;
};

/**
 * The latest value of control change \`controller\` (0..127) on \`channel\` (1..16, as the MIDI
 * panel shows it), normalised to 0..1. 0 until the control moves. Throws on an argument out of range.
 */
export declare function cc(channel: number, controller: number): number;
/** Same as \`cc\`, raw: an integer 0..127. */
export declare function ccRaw(channel: number, controller: number): number;
/** The note on / off events of this frame, in arrival order (empty when none came). */
export declare function notes(): readonly MidiNoteEvent[];
`;

/**
 * SC04b: `render-riff/vfx` (packages/scene/src/vfx-module.ts). Self-contained; a test checks it
 * against the runtime's types (`VfxScriptApi`, `VfxTarget`) and compiles a script using it.
 */
const VFX_TYPES = `// render-riff/vfx: actions on VFX components (always on). Works in Play on the output only.

/**
 * A VFX as a script holds one: an entity (a view from a \`ref(Entity)\` prop, \`ctx.findEntity\`,
 * \`self.entity\`, or its id: its first VFX component) or a VFX component view
 * (\`ctx.getComponent(e, 'particles')\`).
 */
export type VfxTarget = string | { readonly id: string };

/**
 * Spawns \`n\` particles (an integer >= 0) on the VFX lane of \`vfx\` this frame, whatever the
 * lane's Throttle (a sleeping lane wakes for at least a second; nothing spawns without a live
 * capture). Not in Play, no VFX (an unset ref), no / a disabled / a non-VFX component, or the free
 * particles: nothing happens and the Console gets one warning (again after Play / Restart); the
 * script keeps running. Throws when \`n\` is not an integer >= 0.
 */
export declare function burst(vfx: VfxTarget | null | undefined, n: number): void;
`;

/**
 * `render-riff/<name>` modules that ship with the app, by the text of their `.d.ts`. A built-in
 * module of the registry without an entry here fails the test.
 */
const MODULE_TYPES = {
  // SC01 (packages/scene/src/iphone-module.ts): the exports of `iphoneModuleParts`
  'render-riff/iphone': `// render-riff/iphone: the iPhone plugin (decision 0022 D). Off in the project: no types, and importing it is a Play diagnostic.
import type { ComponentDefinition, EulerDeg, Quat, Vec3 } from 'render-riff';

/** disconnected: no phone link and no clip playing; connected: linked, no pose yet; tracking: a fresh pose; lost: a pose arrived before, no fresh frame now. */
export type IphoneTrackingState = 'disconnected' | 'connected' | 'tracking' | 'lost';

/** The capture pose in the scene's conventions (world space, right-handed, +Y up, the camera looking down -Z). Frozen. */
export type IphonePose = {
  readonly position: Readonly<Vec3>;
  /** Euler degrees, order YXZ (as \`transform.r\`). */
  readonly rotation: Readonly<EulerDeg>;
  readonly quaternion: Readonly<Quat>;
  /** Camera-to-world, column-major 16 numbers. */
  readonly matrix: readonly number[];
};

/** The iPhone Camera's component (it writes the capture pose into the entity's transform in Play). */
export declare const IphoneCamera: ComponentDefinition<Record<never, never>>;
/** This frame's capture pose (the same for every script of the frame), or null before a pose arrived. The last pose stays while the state is \`lost\`. */
export declare function getPose(): IphonePose | null;
/** This frame's tracking state. */
export declare function getTrackingState(): IphoneTrackingState;
`,
  'render-riff/vfx': VFX_TYPES,
  'render-riff/midi': MIDI_TYPES,
  // F5-7 (packages/scene/src/iphone-module.ts REMOTE_MODULE): the iPhone remote's gate, no exports in v1
  'render-riff/remote': `// render-riff/remote: iPhone remote control (a plugin module over render-riff/iphone). It has no script API: scripts read the params the phone writes. Off in the project: no types.
export {};
`,
};

const HEADER =
  '// Generated by the render-riff app from its own sources. Do not edit: it is rewritten.\n';
// the sources use `any` in a few generic bounds; the lint config checks these files like any other
const ANY_DIRECTIVE = '/* eslint-disable @typescript-eslint/no-explicit-any */\n';
const header = (text) =>
  (/\bany\b/.test(text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')) ? ANY_DIRECTIVE : '') + HEADER;

function emitDeclarations() {
  const files = new Map();
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noUncheckedIndexedAccess: true,
    lib: ['lib.es2022.d.ts'],
    types: [],
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: SRC,
    outDir: '/out',
  };
  const roots = [...CORE_VALUES, ...CORE_TYPES].map(([f]) => join(SRC, `${f}.ts`));
  const program = ts.createProgram([...new Set(roots)], options);
  program.emit(undefined, (path, text) => files.set(relative('/out', path), text));
  const checker = program.getTypeChecker();
  const script = program.getSourceFile(join(SRC, 'script.ts'));
  const scriptTypes = checker
    .getExportsOfModule(checker.getSymbolAtLocation(script))
    .filter((s) => !(s.flags & ts.SymbolFlags.Value))
    .map((s) => s.name)
    .sort();
  return { files, scriptTypes };
}

function indexText(scriptTypes) {
  const lines = [
    HEADER.trimEnd(),
    '// `render-riff`: what a script imports (the API the output window gives it).',
  ];
  for (const [file, names] of CORE_VALUES)
    lines.push(`export { ${names.join(', ')} } from './${file}';`);
  lines.push(`export type { ${scriptTypes.join(', ')} } from './script';`);
  for (const [file, names] of CORE_TYPES)
    lines.push(`export type { ${names.join(', ')} } from './${file}';`);
  return `${lines.join('\n')}\n`;
}

/** Declaration files reachable from the index through relative imports. */
function reachable(files) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = files.get(name) ?? '';
    for (const m of text.matchAll(/(?:from|import\()\s*['"]\.\/([\w-]+)['"]/g))
      visit(`${m[1]}.d.ts`);
  };
  for (const [file] of [...CORE_VALUES, ...CORE_TYPES]) visit(`${file}.d.ts`);
  return [...seen].filter((n) => files.has(n)).sort();
}

/** Every file of the bundle: path (relative to the bundle root, `/`) -> text. */
export async function generateScriptTypes() {
  const { files, scriptTypes } = emitDeclarations();
  const out = new Map();
  out.set('core/index.d.ts', indexText(scriptTypes));
  for (const n of reachable(files)) out.set(`core/${n}`, header(files.get(n)) + files.get(n));
  for (const [name, text] of Object.entries(MODULE_TYPES))
    out.set(`modules/${name.slice('render-riff/'.length)}.d.ts`, header(text) + text);
  // formatted like the rest of the repo, so format / lint checks have nothing to say about them
  const prettierOptions = (await resolveConfig(join(SCRIPT_TYPES_DIR, 'x.d.ts'))) ?? {};
  for (const [path, text] of out)
    out.set(path, await format(text, { ...prettierOptions, parser: 'typescript' }));
  return out;
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(relative(base, p).split('\\').join('/'));
  }
  return out.sort();
}

/** The differences between the committed bundle and `generated` (empty = up to date). */
export async function scriptTypesDrift(generated, dir = SCRIPT_TYPES_DIR) {
  generated ??= await generateScriptTypes();
  const have = new Set();
  try {
    for (const f of listFiles(dir)) have.add(f);
  } catch {
    // no folder yet
  }
  const problems = [];
  for (const [path, text] of generated) {
    if (!have.has(path)) problems.push(`missing ${path}`);
    else if (readFileSync(join(dir, path), 'utf8') !== text) problems.push(`changed ${path}`);
  }
  for (const f of have) if (!generated.has(f)) problems.push(`stale ${f}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const generated = await generateScriptTypes();
  if (process.argv.includes('--check')) {
    const problems = await scriptTypesDrift(generated);
    if (problems.length > 0) {
      console.error(
        `script types are out of date (${problems.join(', ')}). Fix: npm run gen:script-types`,
      );
      process.exit(1);
    }
    console.log('script types: up to date');
  } else {
    rmSync(SCRIPT_TYPES_DIR, { recursive: true, force: true });
    for (const [path, text] of generated) {
      mkdirSync(dirname(join(SCRIPT_TYPES_DIR, path)), { recursive: true });
      writeFileSync(join(SCRIPT_TYPES_DIR, path), text);
    }
    console.log(`wrote ${generated.size} files to ${relative(root, SCRIPT_TYPES_DIR)}`);
  }
}
