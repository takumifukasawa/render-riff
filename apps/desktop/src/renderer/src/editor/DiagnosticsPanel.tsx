import { useState } from 'react';
import { isCompilerUnavailable, splitWgsl, type EditorDiagnostic } from './diagnostics';

/** Read-only generated WGSL with the referenced range highlighted. */
export function WgslView({ text, range }: { text: string; range?: { from: number; to: number } }) {
  const { before, mark, after } = splitWgsl(text, range);
  return (
    <pre className="max-h-48 overflow-auto rounded bg-neutral-950 p-2 text-xs whitespace-pre-wrap">
      {before}
      {mark && <mark className="bg-red-500/40 text-inherit">{mark}</mark>}
      {after}
    </pre>
  );
}

function Row({ d, large }: { d: EditorDiagnostic; large: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-neutral-800 px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-2 text-xs">
        <span className="rounded bg-red-900/60 px-1.5 py-0.5 font-semibold">{d.stage}</span>
        <span className="font-mono text-neutral-400">{d.path}</span>
        {/* V01: neutral-400 on neutral-900 is 6.9:1 (neutral-500 was 3.79:1, under 4.5:1) */}
        {!d.range && <span className="text-neutral-400">(no source position)</span>}
        {d.wgsl?.position && (
          <span className="font-mono text-neutral-400">
            WGSL {d.wgsl.position.line}:{d.wgsl.position.column}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm whitespace-pre-wrap">{d.message}</p>
      {d.wgsl && (
        <div className="mt-1">
          <button
            type="button"
            className={`text-xs text-sky-400 underline ${large ? 'min-h-8' : ''}`}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? 'Hide generated WGSL' : 'Show generated WGSL'}
          </button>
          {open && <WgslView text={d.wgsl.text} range={d.wgsl.range} />}
        </div>
      )}
    </li>
  );
}

/**
 * Lists every diagnostic (located or not) with path, stage, message and WGSL access. After the
 * compiler host gave up, a "Restart compiler" action sits on top.
 */
export function DiagnosticsPanel({
  diagnostics,
  onRestartCompiler,
  large = false,
}: {
  diagnostics: readonly EditorDiagnostic[];
  onRestartCompiler?: () => void;
  /** Show layout: buttons >= 32 px (V01, decision 0013). */
  large?: boolean;
}) {
  if (diagnostics.length === 0) return null;
  return (
    <div className="bg-neutral-900 text-neutral-100">
      {onRestartCompiler && isCompilerUnavailable(diagnostics) && (
        <div className="border-b border-neutral-800 px-3 py-1.5">
          <button
            type="button"
            data-slot="restart-compiler"
            className={`rounded border border-[var(--vj-control-border)] bg-neutral-700 px-2 text-xs hover:bg-neutral-600 ${large ? 'min-h-8 py-1' : 'py-0.5'}`}
            onClick={onRestartCompiler}
          >
            Restart compiler
          </button>
        </div>
      )}
      <ul aria-label="Diagnostics" className="max-h-60 overflow-auto">
        {diagnostics.map((d, i) => (
          <Row key={`${i}:${d.stage}:${d.message}`} d={d} large={large} />
        ))}
      </ul>
    </div>
  );
}
