import { DEFAULT_SDF_MAP_GLSL, DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import {
  SDF_MAP_FRAGMENT_ID,
  MATERIAL_FRAGMENT_PREFIX,
  type CompileRequest,
  type CompileResponse,
} from '../shared/compiler-protocol';

/**
 * Honoured in packaged builds on purpose: `npm run smoke:packaged` depends on it. Acceptable
 * because smoke mode can only compile the bundled default sketch (and the built-in default
 * surface() / SDF map(p) texts) through the utility, print one line and exit. Its one window is the output window of the PK1 check (background
 * mode: off-screen, never focused) on a temp copy of the sample project; it takes no input and
 * writes no files from the environment.
 */
export function isSmokeMode(env: Record<string, string | undefined>): boolean {
  return env['RENDER_RIFF_SMOKE'] === '1';
}

export interface SmokeDeps {
  compile(req: CompileRequest): Promise<CompileResponse>;
  loadDefaultSketch(): Promise<string>;
  wasmEntry: string;
  isPackaged: boolean;
  log(line: string): void;
  /**
   * RV01: the sample project a New Project copies (packaged: Resources/sample-project): null =
   * usable, else the problem. Logged as `sample=ok|missing`; a problem fails the smoke.
   */
  checkSampleProject?(): Promise<string | null>;
  /**
   * R702 (S6): whether the external API endpoint would open in this run (the same decision main
   * makes at startup). Logged as `api=on|off`; the packaged smoke asserts `api=off` by default.
   */
  apiEndpoint?: boolean;
  /**
   * SB02: transform one built-in project script through the loader's main side (strip types,
   * es-module-lexer rewrite): null = served as expected, else the problem. Logged as
   * `script=ok|failed`; a problem fails the smoke (the packaged app bundles the lexer).
   */
  checkScript?(): Promise<string | null>;
  /**
   * SB04: write the project type definitions from the shipped bundle (a temp project): null =
   * written, else the problem. Logged as `types=ok|failed`; a problem fails the smoke.
   */
  checkTypes?(): Promise<string | null>;
  /**
   * PK1: open the output window (background mode: off-screen, never focused) on a copy of the
   * sample project with smoke scripts and let its renderer import them over `rr-script:`
   * (main/smoke-output.ts): null = imported and evaluated, else the problem. Logged as
   * `outputScript=ok|failed(<reason>)`; a problem fails the smoke.
   */
  checkOutputScript?(): Promise<string | null>;
}

/** A failure reason as it goes into the one `[smoke]` line: one line, at most 200 characters. */
export function smokeReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Stage-4 templates compiled after the stage-1 sketch (R413, review 4b F7: T414 / T416 added them
 * and naga wgsl-in): the built-in default texts, so the packaged WASM is proven on every template
 * a fresh scene uses. Logged as `<name>=ok|failed`.
 */
const STAGE4_TEMPLATES: ReadonlyArray<{ name: string; fragmentId: string; code: string }> = [
  // M2c: a material's surface() (template `fragmentMaterial`)
  {
    name: 'surface',
    fragmentId: `${MATERIAL_FRAGMENT_PREFIX}default`,
    code: DEFAULT_SURFACE_GLSL,
  },
  { name: 'map', fragmentId: SDF_MAP_FRAGMENT_ID, code: DEFAULT_SDF_MAP_GLSL },
];

const compiled = (res: CompileResponse): boolean =>
  res.result?.ok === true && res.hostError === null;

/**
 * Compile the default sketch once through the real utility process, then the stage-4 templates.
 * Returns the exit code.
 */
export async function runSmoke(deps: SmokeDeps): Promise<number> {
  const code = await deps.loadDefaultSketch();
  const res = await deps.compile({
    sketchPath: 'smoke.riff',
    fragmentId: 'acceleration',
    code,
    revision: 1,
  });
  let ok = compiled(res);
  const templates: string[] = [];
  let revision = 1;
  for (const { name, ...t } of STAGE4_TEMPLATES) {
    const r = await deps.compile({ sketchPath: 'smoke.riff', ...t, revision: ++revision });
    const good = compiled(r);
    ok &&= good;
    templates.push(`${name}=${good ? 'ok' : 'failed'}`);
  }
  if (deps.checkSampleProject) {
    const problem = await deps.checkSampleProject().catch((e: unknown) => String(e));
    ok &&= problem === null;
    templates.push(problem === null ? 'sample=ok' : `sample=missing(${problem})`);
  }
  if (deps.apiEndpoint !== undefined) templates.push(`api=${deps.apiEndpoint ? 'on' : 'off'}`);
  if (deps.checkScript) {
    const problem = await deps.checkScript().catch((e: unknown) => String(e));
    ok &&= problem === null;
    templates.push(problem === null ? 'script=ok' : `script=failed(${problem})`);
  }
  if (deps.checkTypes) {
    const problem = await deps.checkTypes().catch((e: unknown) => String(e));
    ok &&= problem === null;
    templates.push(problem === null ? 'types=ok' : `types=failed(${problem})`);
  }
  if (deps.checkOutputScript) {
    const problem = await deps.checkOutputScript().catch((e: unknown) => String(e));
    ok &&= problem === null;
    templates.push(
      problem === null ? 'outputScript=ok' : `outputScript=failed(${smokeReason(problem)})`,
    );
  }
  deps.log(
    `[smoke] ok=${String(ok)} wgslLen=${res.result?.wgsl?.length ?? 0} wasmLoads=${res.wasmLoads} ` +
      `hostError=${String(res.hostError)} packaged=${String(deps.isPackaged)} wasm=${deps.wasmEntry} ` +
      templates.join(' '),
  );
  return ok ? 0 : 1;
}
