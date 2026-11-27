import type { CompileResponse } from '../../shared/compiler-protocol';
import type { PreloadApi } from '../../shared/preload-api';
import {
  createRevisionGate,
  issueRevisionGate,
  acceptRevisionGate,
} from '../../shared/revision-gate';

/**
 * Renderer-side compile client. Each (sketchPath, fragmentId) target has its
 * own revision stream; a response is returned only if it is still the latest.
 * Stale responses resolve to `null` and must be ignored by callers (no
 * diagnostics, no pipeline swap).
 */
export function createCompilerClient(
  api: { compiler: Pick<NonNullable<PreloadApi['compiler']>, 'compile'> },
  gate = createRevisionGate(),
) {
  return {
    async compile(
      sketchPath: string,
      fragmentId: string,
      code: string,
    ): Promise<CompileResponse | null> {
      const target = `${sketchPath}\u0000${fragmentId}`;
      const revision = issueRevisionGate(gate, target);
      const res = await api.compiler.compile({ sketchPath, fragmentId, code, revision });
      return acceptRevisionGate(gate, target, res.revision) ? res : null;
    },
  };
}

/** Dev-only smoke: VITE_COMPILER_SMOKE=1 npm run dev logs a few compiles. */
export async function runCompilerSmoke(): Promise<void> {
  if (import.meta.env['VITE_COMPILER_SMOKE'] !== '1' || !window.api?.compiler) return;
  const client = createCompilerClient({ compiler: window.api.compiler });
  const code =
    'vec3 acceleration(vec3 position, vec3 velocity, float time) { return -position; }\n';
  for (let i = 0; i < 5; i++) {
    const r = await client.compile('smoke.riff', 'acceleration', code);
    console.log(
      `[compiler-smoke] #${i} ok=${String(r?.result?.ok)} wgslLen=${r?.result?.wgsl?.length ?? 0} ` +
        `wasmLoads=${r?.wasmLoads} convert=${r?.timing.convertMs.toFixed(2)}ms ` +
        `ipc=${r?.timing.ipcRoundTripMs.toFixed(2)}ms hostError=${String(r?.hostError)}`,
    );
  }
}
