// Scripted dev verification (VITE_RENDER_RIFF_SELFTEST=1 ELECTRON_ENABLE_LOGGING=1 npm run dev).
// Drives window.__renderRiffTest through the stage-1 scenarios and logs one
// `[selftest]` line per check. Not part of the shipped behaviour.
import { ENGINE_LAYOUT } from '../engine/layout';
import type { RenderRiffTestHook } from './test-hooks';

const FLOATS = ENGINE_LAYOUT.particle.size / 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFrames(hook: RenderRiffTestHook, n: number): Promise<void> {
  const start = hook.engineStats().frames;
  for (let i = 0; i < 500 && hook.engineStats().frames < start + n; i++) await sleep(10);
}

function maxPosDelta(a: number[], b: number[]): number {
  let m = 0;
  for (let i = 0; i + 2 < a.length; i += FLOATS) {
    for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(a[i + k]! - b[i + k]!));
  }
  return m;
}

export async function runSelftest(hook: RenderRiffTestHook, base: string): Promise<void> {
  const log = (...a: unknown[]) => console.log('[selftest]', ...a);
  const summary = (o: Awaited<ReturnType<RenderRiffTestHook['apply']>>) =>
    JSON.stringify({
      rev: o.revision,
      status: o.status,
      diagnostics: (o.diagnostics ?? []).map((d) => ({
        stage: d.stage,
        message: d.message.slice(0, 160),
        range: d.range,
        wgslPos: d.wgsl?.position ?? null,
        wgslRange: d.wgsl?.range ?? null,
      })),
    });
  const underlines = async () => {
    await sleep(100); // let React + CodeMirror paint
    return JSON.stringify(hook.underlines());
  };

  for (let i = 0; i < 300 && hook.engineStats().frames < 60; i++) await sleep(20);
  log('engine', JSON.stringify(hook.engineStats()));

  // 1. Edit the default sketch: motion changes, particle state kept.
  const edited = base.replace('* 0.5;', '* 2.5;').replace('velocity * 0.1', 'velocity * 0.4');
  const before = await hook.readParticles(8);
  const r1 = await hook.apply(edited);
  const after = await hook.readParticles(8);
  log('1 edit', summary(r1), 'computeRevision', hook.engineStats().computeRevision);
  log(
    '1 particle max |dpos| across apply',
    maxPosDelta(before, after).toFixed(5),
    '(small = state kept; a reseed would jump)',
  );
  await waitFrames(hook, 30);
  const later = await hook.readParticles(8);
  log('1 particles still moving', maxPosDelta(after, later).toFixed(5));

  // 2. Undefined variable (Naga): underline on the identifier, visuals continue.
  const revBefore = hook.engineStats().computeRevision;
  const framesBefore = hook.engineStats().frames;
  const bad = edited.replace('velocity * 0.4', 'vel * 0.4');
  const r2 = await hook.apply(bad);
  log('2 undefined variable', summary(r2), 'underlines', await underlines());
  await waitFrames(hook, 30);
  log(
    '2 visuals continue',
    JSON.stringify({
      computeRevision: hook.engineStats().computeRevision,
      unchanged: hook.engineStats().computeRevision === revBefore,
      framesAdvanced: hook.engineStats().frames - framesBefore,
    }),
  );

  // 3. SUBSTITUTION TEST: WebGPU-sourced positioned error mapped to GLSL.
  const r3 = await hook.apply(edited, { substitution: 'undefined-identifier' });
  log('3 SUBSTITUTION TEST undefined-identifier', summary(r3), 'underlines', await underlines());
  log('3 visuals continue', 'computeRevision', hook.engineStats().computeRevision);

  // 4. SUBSTITUTION TEST: pipeline error without position -> panel only.
  const r4 = await hook.apply(edited, { substitution: 'no-entry-point' });
  log('4 SUBSTITUTION TEST no-entry-point', summary(r4), 'underlines', await underlines());

  // 5. Natural candidates: naga accepts, WebGPU (Tint) may reject.
  const natural: [string, string][] = [
    ['smoothstep-equal-edges', 'return vec3(smoothstep(1.0, 1.0, 0.5)) - velocity;'],
    ['ldexp-overflow', 'return vec3(ldexp(1.0, 200)) - velocity;'],
    ['int-overflow', 'int x = 2147483647 + 1; return vec3(float(x)) * 0.0 - velocity;'],
  ];
  for (const [name, body] of natural) {
    const src = `vec3 acceleration(vec3 position, vec3 velocity, float time) {\n    // 自然発生の候補（日本語コメント）\n    ${body}\n}\n`;
    const r = await hook.apply(src);
    log(`5 natural ${name}`, summary(r), 'underlines', await underlines());
  }

  // 6. Out-of-order: two applies in flight, only the latest surfaces.
  const pa = hook.apply(bad);
  const pb = hook.apply(edited);
  const [ra, rb] = await Promise.all([pa, pb]);
  log(
    '6 overlap',
    JSON.stringify({ first: ra.status, second: rb.status, shown: hook.diagnostics().length }),
  );

  // Restore the loaded sketch.
  const r7 = await hook.apply(base);
  log('7 restore', summary(r7));
  log(
    'metrics',
    JSON.stringify(
      hook.metrics().map((s) => ({
        rev: s.revision,
        outcome: s.outcome,
        total: +s.totalMs.toFixed(2),
        convert: s.convertMs,
        ipc: s.ipcRoundTripMs,
        pipeline: s.pipelineMs,
        firstFrame: s.firstFrameAt === null ? null : +(s.firstFrameAt - s.pressedAt).toFixed(2),
      })),
    ),
  );
  log('done');
}
