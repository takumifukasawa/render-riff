// Per-pass GPU time and frame span (R404, spec 段階4 "パスごとの GPU 時間は表示する"), in the
// developer panel (U03). The numbers ride the existing 4 Hz `hud.tick` (`engine.host.timings`).
import { useEngineEvent } from '../host/engine-client';
import { timingsHeadline, timingsLines } from './timings-model';

export function TimingsControl({ testId = 'timings' }: { testId?: string }) {
  const t = useEngineEvent('hud.tick')?.engine.host.timings;
  return (
    <div data-testid={testId} className="text-vj-panel-fg px-2 text-xs">
      <div data-testid={`${testId}-head`}>{timingsHeadline(t)}</div>
      <ul className="font-mono" data-testid={`${testId}-passes`}>
        {timingsLines(t).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
