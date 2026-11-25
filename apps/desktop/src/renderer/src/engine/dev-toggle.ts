// TEMPORARY dev-only toggle (until the editor + compiler host land, T04/T07):
//   Alt+1  apply the default acceleration fixture
//   Alt+2  apply the alternate acceleration fixture
//   Alt+3  apply WGSL with a compile error (keeps the last good pipeline)
//   Alt+4  apply WGSL that compiles but has no `main` (pipeline creation fails)
// Also exposes the engine as `window.__renderRiffEngine` for devtools / CDP checks.
import altWgsl from '../fixtures/acceleration-alt.wgsl?raw';
import defaultWgsl from '../fixtures/acceleration-default.wgsl?raw';
import type { Engine } from './engine';

const BROKEN = `${defaultWgsl}\nfn renderRiffBroken() -> f32 { return renderRiffUndefined; }\n`;
const NO_MAIN = defaultWgsl.replace('fn main(', 'fn notMain(');

export const DEV_SHADERS: Record<string, { name: string; wgsl: string }> = {
  Digit1: { name: 'default', wgsl: defaultWgsl },
  Digit2: { name: 'alt', wgsl: altWgsl },
  Digit3: { name: 'compile-error', wgsl: BROKEN },
  Digit4: { name: 'no-entry-point', wgsl: NO_MAIN },
};

export function installDevToggle(engine: Engine): void {
  let revision = 0;
  const apply = async (key: string) => {
    const s = DEV_SHADERS[key];
    if (!s) return null;
    const r = await engine.applyCompute(s.wgsl, ++revision);
    console.log(`[engine/dev] apply ${s.name} rev ${r.revision}: ${r.status}`, r);
    return r;
  };
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || !(e.code in DEV_SHADERS)) return;
    e.preventDefault();
    void apply(e.code);
  });
  Object.assign(window, { __renderRiffEngine: engine, __renderRiffApply: apply });
}
