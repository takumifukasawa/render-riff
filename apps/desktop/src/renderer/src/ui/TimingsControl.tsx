// Per-pass GPU time and frame span (R404, spec 段階4 "パスごとの GPU 時間は表示する"). Collapsed by
// default; opened, it takes its own row in the Controls panel (U02: a dock panel that scrolls; a
// popup floating above it would be clipped). The numbers ride the
// existing 4 Hz `hud.tick` (`engine.host.timings`).
import { useEngineEvent } from '../host/engine-client';
import { timingsHeadline, timingsLines } from './timings-model';

export function TimingsControl({ testId = 'timings' }: { testId?: string }) {
  const t = useEngineEvent('hud.tick')?.engine.host.timings;
  return (
    <details data-testid={testId} className="text-xs open:basis-full">
      <summary className="cursor-pointer text-neutral-400">GPU timings</summary>
      <div className="border-vj-panel-border bg-vj-panel mt-1 max-w-full border p-2 text-neutral-300">
        <div data-testid={`${testId}-head`}>{timingsHeadline(t)}</div>
        <ul className="font-mono" data-testid={`${testId}-passes`}>
          {timingsLines(t).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
    </details>
  );
}
