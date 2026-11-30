import { useState } from 'react';
import { Button } from '../kit';
import { isCompilerUnavailable, splitWgsl, type EditorDiagnostic } from './diagnostics';

/** Read-only generated WGSL with the referenced range highlighted. */
export function WgslView({ text, range }: { text: string; range?: { from: number; to: number } }) {
  const { before, mark, after } = splitWgsl(text, range);
  return (
    <pre className="rr-code">
      {before}
      {mark && <mark>{mark}</mark>}
      {after}
    </pre>
  );
}

function Row({ d, large }: { d: EditorDiagnostic; large: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rr-diag-row">
      <div className="rr-row rr-row-loose rr-row-wrap">
        <span className="rr-tag" data-tone="error">
          {d.stage}
        </span>
        <span className="text-vj-panel-fg-muted font-mono">{d.path}</span>
        {/* the muted token is >= 4.5:1 on the panel (styles/contrast.test.ts) */}
        {!d.range && <span className="text-vj-panel-fg-muted">(no source position)</span>}
        {d.wgsl?.position && (
          <span className="text-vj-panel-fg-muted font-mono">
            WGSL {d.wgsl.position.line}:{d.wgsl.position.column}
          </span>
        )}
      </div>
      <p className="rr-diag-message">{d.message}</p>
      {d.wgsl && (
        <div>
          <Button variant="ghost" size={large ? 'lg' : 'md'} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide generated WGSL' : 'Show generated WGSL'}
          </Button>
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
    <div className="rr-diag">
      {onRestartCompiler && isCompilerUnavailable(diagnostics) && (
        <div className="rr-diag-row">
          <Button
            data-slot="restart-compiler"
            size={large ? 'lg' : 'md'}
            onClick={onRestartCompiler}
          >
            Restart compiler
          </Button>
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
