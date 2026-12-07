// SPIKE SB01 (dev / e2e builds with VITE_SPIKE_SCRIPTS=1 only): the output window side of the
// project-scripts loading experiment (decision 0022 E). Runs NEXT TO the normal output page: it
// installs the API object the main process's shim modules read (`rr-script://api/<name>.js` ->
// `globalThis.__sb01Api[name]`) and a driver object for e2e/spike-scripts.spike.ts. It calls a
// loaded component's hooks by hand (no engine, no registry: that is SB02 / SB03).
// Findings: docs/references/scripts-loading-spike.md.
import {
  defaultProps,
  defineComponent,
  defineModule,
  Entity,
  isComponentDefinition,
  prop,
} from '@render-riff/scene';

const SCHEME = 'rr-script';

type ErrInfo = { name: string; message: string; stack: string; rrScript?: unknown };
type Frame = { file: string; line: number; col: number };

function errInfo(e: unknown): ErrInfo {
  const x = e as { name?: string; message?: string; stack?: string; rrScript?: unknown };
  return {
    name: x?.name ?? 'unknown',
    message: x?.message ?? String(e),
    stack: x?.stack ?? '',
    ...(x?.rrScript ? { rrScript: x.rrScript } : {}),
  };
}

/** `rr-script://g3/scripts/a/b.ts:12:5` -> `{file: 'scripts/a/b.ts', line: 12, col: 5}`. */
export function framesOf(stack: string): Frame[] {
  const out: Frame[] = [];
  const re = new RegExp(`${SCHEME}://g\\d+/(?:raw/)?([^\\s:)]+):(\\d+):(\\d+)`, 'g');
  for (const m of stack.matchAll(re)) {
    const raw = m[0].includes('/raw/');
    out.push({ file: `${raw ? 'scripts/' : ''}${m[1]!}`, line: Number(m[2]), col: Number(m[3]) });
  }
  return out;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

async function importUrl(url: string) {
  try {
    const m = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
    return { ok: true as const, keys: Object.keys(m).sort(), mod: m };
  } catch (e) {
    return { ok: false as const, error: errInfo(e), frames: framesOf(errInfo(e).stack) };
  }
}

export function startSb01Spike(): void {
  (globalThis as { __sb01Api?: unknown }).__sb01Api = {
    'render-riff': { defineComponent, defineModule, prop, Entity, defaultProps },
    'render-riff/math': { clamp, lerp },
  };
  const driver = {
    /** import() a URL; the module's export names or the error. */
    async load(url: string) {
      const r = await importUrl(url);
      if (!r.ok) return r;
      const values: Record<string, unknown> = {};
      for (const k of r.keys) {
        const v = r.mod[k];
        values[k] = typeof v === 'number' || typeof v === 'string' ? v : typeof v;
      }
      return { ok: true, keys: r.keys, values };
    },
    /** import() then run `frames` updates of the exported component `name`. */
    async run(url: string, name: string, frames: number) {
      const r = await importUrl(url);
      if (!r.ok) return r;
      const def = r.mod[name];
      if (!isComponentDefinition(def))
        return { ok: false, error: { message: `${name}: not a component` } };
      const self = {
        id: 'c1',
        type: def.id,
        entity: { id: 'e1' },
        props: defaultProps(def) as Record<string, unknown>,
        state: (def.state?.() ?? {}) as Record<string, unknown>,
      };
      const ctx = { dt: 1 / 60, time: 0 };
      // the hooks take the engine's EntityView / ScriptContext; the spike passes a stand-in
      const call = (h: unknown) => (h as (s: unknown, c: unknown) => void)?.(self, ctx);
      try {
        call(def.start);
        for (let i = 0; i < frames; i++) {
          ctx.time += ctx.dt;
          call(def.update);
        }
      } catch (e) {
        const info = errInfo(e);
        return { ok: false, phase: 'hook', error: info, frames: framesOf(info.stack) };
      }
      return {
        ok: true,
        id: def.id,
        props: self.props,
        state: self.state,
        // same realm: the script's `render-riff` import is this window's own function
        sameDefine: (r.mod['usedDefine'] ?? defineComponent) === defineComponent,
      };
    },
    origin: () => location.origin,
    framesOf,
  };
  (globalThis as { __sb01Spike?: typeof driver }).__sb01Spike = driver;
  console.log(`[sb01] spike driver installed (origin ${location.origin})`);
}
