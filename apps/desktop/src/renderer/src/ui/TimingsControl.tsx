// Per-pass GPU time and frame span (R404, spec 段階4 "パスごとの GPU 時間は表示する"). Collapsed by
// default; the numbers ride the existing 4 Hz `hud.tick` (`engine.host.timings`).
import { useEngineEvent } from '../host/engine-client';
import { timingsHeadline, timingsLines } from './timings-model';

export function TimingsControl({ testId = 'timings' }: { testId?: string }) {
  const t = useEngineEvent('hud.tick')?.engine.host.timings;
  return (
    <details data-testid={testId} className="w-full text-xs">
      <summary className="cursor-pointer text-neutral-400" data-testid={`${testId}-head`}>
        GPU timings: {timingsHeadline(t)}
      </summary>
      <ul className="font-mono text-neutral-300" data-testid={`${testId}-passes`}>
        {timingsLines(t).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}
