/**
 * F6-6: the plan's "失敗時の動き" table (docs/plans/completed/f6-export.md). Every row is a visible
 * text (never a black screen) and a console line; `fatal` rows stop the player (full-page message),
 * the others are one line in the corner while drawing goes on. Pure: the page shows them
 * (status-view.ts).
 */

/** What may go wrong while the player boots or runs. */
export type PlayerFailure =
  | { kind: 'no-webgpu' }
  | { kind: 'no-adapter'; detail?: string }
  | { kind: 'limits'; short: LimitShortfall[] }
  | { kind: 'fetch'; path: string; status?: number; fileProtocol?: boolean }
  | { kind: 'shader-missing'; shader: string; source: string }
  | { kind: 'device-lost'; recovered: boolean; message: string }
  | { kind: 'audio'; file: string; reason: string }
  | { kind: 'diagnostics'; id: string; message: string }
  /** F6-R1: an uncaptured WebGPU error (the browser's WGSL compiler, pipeline validation). */
  | { kind: 'gpu-error'; message: string }
  /** F6-R1: a project script that failed to load (404, import error) or (PA1) threw while it ran. */
  | { kind: 'script'; file: string; line: number | null; message: string };

export type LimitShortfall = { name: string; need: number; have: number };

export type FailureMessage = { text: string; fatal: boolean };

export function failureMessage(f: PlayerFailure): FailureMessage {
  switch (f.kind) {
    case 'no-webgpu':
      return {
        fatal: true,
        text: 'This player needs WebGPU. Open it in a desktop Chrome / Edge, or Safari 26 or later.',
      };
    case 'no-adapter':
      return {
        fatal: true,
        text: `This browser has WebGPU but could not get a GPU adapter or device${f.detail ? ` (${f.detail})` : ''}. Check that hardware acceleration is on.`,
      };
    case 'limits':
      return {
        fatal: true,
        text: `The scene does not run on this device's GPU: ${f.short
          .map((s) => `${s.name} needs ${s.need}, the GPU has ${s.have}`)
          .join('; ')}.`,
      };
    case 'fetch':
      return {
        fatal: true,
        text: f.fileProtocol
          ? `Opened from file:// : the player must be served over http(s) (for example \`npx serve <folder>\`). Could not read ${f.path}.`
          : `Could not read ${f.path}${f.status ? ` (HTTP ${f.status})` : ''}. The folder must be served over http(s) with every exported file.`,
      };
    case 'shader-missing':
      return {
        fatal: false,
        text: `Shader ${f.shader} (${f.source}) is not in the export; that part does not draw. Export again.`,
      };
    case 'device-lost':
      return f.recovered
        ? { fatal: false, text: `The GPU device was lost (${f.message}); recovering.` }
        : {
            fatal: true,
            text: `The GPU device was lost (${f.message}) and did not come back. Reload the page.`,
          };
    case 'audio':
      return {
        fatal: false,
        text: `Playing without sound: ${f.file} (${f.reason}). This browser may not decode the format.`,
      };
    case 'diagnostics':
      return { fatal: false, text: `${f.id}: ${f.message}` };
    case 'gpu-error':
      return { fatal: false, text: `WebGPU error: ${f.message}` };
    case 'script':
      return {
        fatal: false,
        text: `Script ${f.file}${f.line !== null ? `:${f.line}` : ''}: ${f.message}`,
      };
  }
}

/** The limits `need` asks for that `have` does not reach (a limit `have` lacks counts as 0). */
export function limitShortfalls(
  have: Readonly<Record<string, number>>,
  need: Readonly<Record<string, number>>,
): LimitShortfall[] {
  const out: LimitShortfall[] = [];
  for (const [name, n] of Object.entries(need)) {
    const h = typeof have[name] === 'number' ? have[name] : 0;
    if (h < n) out.push({ name, need: n, have: h });
  }
  return out;
}

/** What `probeGpu` needs of `navigator.gpu`. */
export type GpuLike = {
  requestAdapter(o?: { powerPreference?: 'high-performance' }): Promise<{
    limits: unknown;
  } | null>;
};

/** Reads `limits` (a GPUSupportedLimits keeps its values on the prototype: read by name). */
function limitsOf(l: unknown, names: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const o = (l ?? {}) as Record<string, unknown>;
  for (const n of names) if (typeof o[n] === 'number') out[n] = o[n];
  return out;
}

/** WebGPU present, an adapter, and its limits reach what the export needs (`export.json`). */
export async function probeGpu(
  gpu: GpuLike | undefined,
  need: Readonly<Record<string, number>>,
): Promise<{ ok: true } | { ok: false; failure: PlayerFailure }> {
  if (!gpu) return { ok: false, failure: { kind: 'no-webgpu' } };
  let adapter: { limits: unknown } | null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (e) {
    return { ok: false, failure: { kind: 'no-adapter', detail: String(e) } };
  }
  if (!adapter) return { ok: false, failure: { kind: 'no-adapter' } };
  const short = limitShortfalls(limitsOf(adapter.limits, Object.keys(need)), need);
  return short.length > 0 ? { ok: false, failure: { kind: 'limits', short } } : { ok: true };
}

const AUDIO_WARN = /^\[timeline\] (.+?): (?:silent \((.*)\)|(.*?); the clock runs on host time)/;

/** The timeline audio warning (`timeline-audio.ts`: a file that cannot sound); null for others. */
export function audioWarning(message: string): { file: string; reason: string } | null {
  const m = AUDIO_WARN.exec(message);
  if (!m) return null;
  return { file: m[1]!, reason: (m[2] ?? m[3])! };
}
