import { useState } from 'react';
import type { RemoteControl } from '@render-riff/frame-format';
import { selectBridge, type RemoteBridge } from './bridge';
import { Fader, PressButton, Toggle, XYPad, type ControlProps } from './controls';
import {
  ACTIONS,
  MODE_TEXT,
  controlDisabledReason,
  displayN,
  fixedPresses,
  isHeld,
  recallAction,
} from './model';
import { useRemote, type RemoteApi } from './use-remote';

const btn = 'min-h-[44px] min-w-[44px] rounded bg-neutral-800/80 px-3 text-sm disabled:opacity-40';

function ControlView({ r, c }: { r: RemoteApi; c: RemoteControl }) {
  const surface = r.model.surface!;
  const reason = controlDisabledReason(surface, c);
  const props: ControlProps = {
    params: c.params.map((id) => surface.params[id]!).filter(Boolean),
    n: c.params.map((id) => displayN(r.model, id)),
    held: c.params.map((id) => isHeld(r.model, id)),
    enabled: !reason && r.mode === 'live' && !r.model.locked,
    reason,
    onDown: r.down,
    onMove: r.move,
    onUp: r.up,
    onPress: r.press,
  };
  switch (c.type) {
    case 'fader':
      return <Fader {...props} />;
    case 'xy':
      return <XYPad {...props} />;
    case 'toggle':
      return <Toggle {...props} />;
    case 'button':
      return <PressButton {...props} />;
    default:
      return null;
  }
}

export function RemoteScreen({
  connected,
  onClose,
  bridge: given,
}: {
  connected: boolean;
  onClose(): void;
  bridge?: RemoteBridge | null;
}) {
  const [bridge] = useState(() => (given === undefined ? selectBridge() : given));
  const r = useRemote(bridge, connected);
  const [page, setPage] = useState(0);
  const surface = r.model.surface;
  const live = r.mode === 'live';
  const usable = live && !r.model.locked;
  const pageIdx = surface && page < surface.pages.length ? page : 0;
  const pg = surface?.pages[pageIdx];

  return (
    <main
      data-testid="remote"
      className="flex h-full flex-col gap-2 overflow-hidden pt-[max(env(safe-area-inset-top),0.5rem)] pr-[max(env(safe-area-inset-right),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.5rem)] pl-[max(env(safe-area-inset-left),0.75rem)]"
    >
      <header className="flex items-center gap-2">
        <button className={btn} data-testid="remote-close" onClick={onClose}>
          Back
        </button>
        <span
          data-testid="remote-mode"
          data-mode={r.mode}
          className={`min-w-0 flex-1 truncate rounded px-2 py-2 text-xs ${live ? 'bg-emerald-800/70' : 'bg-red-800/80'}`}
        >
          {MODE_TEXT[r.mode]}
        </span>
        <button
          className={btn}
          disabled={!usable}
          data-testid="act-rewind"
          onClick={() => r.act(ACTIONS.rewind)}
        >
          |&lt;
        </button>
        <button
          className={btn}
          disabled={!usable}
          data-testid="act-play"
          onClick={() => r.act(ACTIONS.play)}
        >
          Play
        </button>
        <button
          className={btn}
          disabled={!usable}
          data-testid="act-pause"
          onClick={() => r.act(ACTIONS.pause)}
        >
          Pause
        </button>
        <button
          className={btn}
          disabled={!usable}
          data-testid="act-stop"
          onClick={() => r.act(ACTIONS.stop)}
        >
          Stop
        </button>
        <button
          className={`${btn} ${r.model.locked ? 'bg-amber-600 text-black' : ''}`}
          aria-pressed={r.model.locked}
          data-testid="remote-lock"
          onClick={() => r.setLocked(!r.model.locked)}
        >
          {r.model.locked ? 'Locked' : 'Lock'}
        </button>
      </header>

      {fixedPresses(surface).length > 0 && (
        <div className="flex items-center gap-2" aria-label="scene" data-testid="remote-fixed">
          <span className="px-1 text-xs text-neutral-300">Scene</span>
          {fixedPresses(surface).map((p) => (
            <button
              key={p.id}
              className={btn}
              disabled={!usable}
              data-testid={`fixed-${p.id}`}
              onClick={() => r.press(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {surface && (
        <nav className="flex gap-2 overflow-x-auto" aria-label="pages">
          {surface.pages.map((p, i) => (
            <button
              key={p.name + i}
              data-testid={`page-${i}`}
              aria-pressed={i === pageIdx}
              className={`${btn} shrink-0 ${i === pageIdx ? 'bg-sky-600' : ''}`}
              onClick={() => setPage(i)}
            >
              {p.name}
            </button>
          ))}
          {surface.presets.length > 0 && (
            <>
              <span className="self-center px-1 text-xs text-neutral-300">Presets</span>
              {surface.presets.map((name) => (
                <button
                  key={name}
                  disabled={!usable}
                  data-testid={`preset-${name}`}
                  className={`${btn} shrink-0`}
                  onClick={() => r.act(recallAction(name))}
                >
                  {name}
                </button>
              ))}
            </>
          )}
        </nav>
      )}

      <div
        className={`grid min-h-0 flex-1 auto-rows-min grid-cols-2 content-start gap-2 overflow-y-auto sm:grid-cols-4 ${live ? '' : 'pointer-events-none'}`}
        data-testid="remote-controls"
      >
        {pg?.controls.map((c, i) => (
          <ControlView key={`${pageIdx}-${i}`} r={r} c={c} />
        ))}
      </div>
    </main>
  );
}
