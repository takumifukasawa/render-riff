/**
 * PK1 (`RENDER_RIFF_SMOKE`): the output window imports a project script over `rr-script:` in this
 * build. Main copies the sample project to a temp folder, adds the scripts below, serves them with
 * the real loader (scripts-ipc.ts `installScripts`, no trust prompt: the scripts are built in) and
 * opens the output window with `smoke=script`; its renderer runs the real `loadScripts` and prints
 * one `[smoke-output]` console line (renderer/src/scripts/script-smoke.ts). Plain data + functions;
 * the Electron wiring is in index.ts.
 */
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** How long main waits for the output's line (the loader's own steps time out at 15 s). */
export const OUTPUT_SCRIPT_TIMEOUT_MS = 20_000;

/** The renderer's console line (renderer/src/scripts/script-smoke.ts OUTPUT_SMOKE_PREFIX). */
const PREFIX = '[smoke-output] ';

/**
 * The scripts the output imports: the API by name (rewritten to the `rr-script://api/` shim) and a
 * relative import (rewritten to `./util.ts`), so the component is only found when both modules
 * were fetched over the scheme and evaluated.
 */
export const SMOKE_PROJECT_SCRIPTS: Readonly<Record<string, string>> = {
  'scripts/smoke/spin.ts': [
    "import { defineComponent, prop } from 'render-riff';",
    "import { SPEED } from './util';",
    'const speed: number = SPEED;',
    "export const SmokeSpin = defineComponent({ id: 'rr-smoke-spin', props: { speed: prop.number({ default: speed }) } });",
    '',
  ].join('\n'),
  'scripts/smoke/util.ts': 'export const SPEED: number = 90;\n',
};

/** Copies the sample project to `dest` and writes `SMOKE_PROJECT_SCRIPTS` into it. */
export async function prepareSmokeProject(sampleDir: string, dest: string): Promise<void> {
  await cp(sampleDir, dest, { recursive: true });
  for (const [rel, text] of Object.entries(SMOKE_PROJECT_SCRIPTS)) {
    const file = join(dest, ...rel.split('/'));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
}

/**
 * One console message of the output window: undefined = not the smoke line, null = ok, else the
 * problem the renderer reported.
 */
export function parseOutputSmokeLine(message: string): string | null | undefined {
  if (!message.startsWith(PREFIX)) return undefined;
  const rest = message.slice(PREFIX.length).trim();
  if (rest === 'ok' || rest.startsWith('ok ')) return null;
  const failed = /^failed\((.*)\)$/s.exec(rest);
  return failed ? failed[1]! : `unreadable line: ${rest}`;
}

export type OutputSmokeWait = {
  /** A console message of the output window. */
  feed(message: string): void;
  /** The window failed (did not load, renderer gone). */
  fail(reason: string): void;
  /** Null = imported and evaluated, else the problem (the first answer wins). */
  readonly result: Promise<string | null>;
};

export function createOutputSmokeWait(
  timeoutMs: number = OUTPUT_SCRIPT_TIMEOUT_MS,
): OutputSmokeWait {
  let settle: (v: string | null) => void = () => {};
  let done = false;
  const result = new Promise<string | null>((r) => (settle = r));
  const finish = (v: string | null) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    settle(v);
  };
  const timer = setTimeout(
    () => finish(`no report from the output window within ${timeoutMs / 1000} s`),
    timeoutMs,
  );
  return {
    feed: (message) => {
      const r = parseOutputSmokeLine(message);
      if (r !== undefined) finish(r);
    },
    fail: (reason) => finish(reason),
    result,
  };
}
