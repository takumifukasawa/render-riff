// PF02 F3 (decision 0016 "Review fixes PF02"): the scene notice under the header, in every
// layout. A failed Open / New Scene, a scene whose edits are not saved, and the question before
// opening another scene over edits that could not be saved are said here, in the editor (the
// Console keeps the line too), never in a native dialog (background mode: nothing may come to
// the front). PF04: the project switch asks its questions here too. Same look as the Project
// panel's confirm strip (PB02). The strip takes the room only while it shows something.
import { useEffect, useRef } from 'react';
import { dismissSceneNotice, getSceneNotices, useSceneNotice } from '../scene/scene-notice';

const BTN =
  'shrink-0 rounded border border-[var(--vj-control-border)] bg-[var(--vj-control-bg)] px-2 text-[var(--vj-control-fg)] hover:bg-neutral-700 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--vj-control-border)]';

export function SceneNoticeStrip({ large }: { large: boolean }) {
  const notice = useSceneNotice();
  const okRef = useRef<HTMLButtonElement>(null);
  const asking = notice?.kind === 'ask';
  useEffect(() => {
    if (asking) okRef.current?.focus();
  }, [asking, notice]);
  if (!notice) return null;
  const target = large ? 'min-h-8' : 'min-h-6';
  const ask = notice.kind === 'ask' ? notice : null;
  return (
    <div
      data-slot="scene-notice"
      data-kind={notice.kind}
      role={ask ? 'alertdialog' : 'alert'}
      aria-label={ask ? 'Confirm' : 'Scene'}
      aria-describedby="scene-notice-text"
      className={`flex shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1 text-xs ${
        ask
          ? // PF04: a question stays above the first-start project picker's overlay (z-50), which
            // runs the project switch and its questions too
            'relative z-[60] border-[var(--vj-control-border)] bg-[var(--vj-panel-header)]'
          : 'border-red-500 bg-red-950 text-red-100'
      }`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          dismissSceneNotice(getSceneNotices());
        }
      }}
    >
      <p id="scene-notice-text" className="min-w-0 flex-1 text-[var(--vj-fg)]">
        {notice.message}
      </p>
      {ask ? (
        <>
          <button
            ref={okRef}
            type="button"
            className={`${BTN} ${target}`}
            data-testid="scene-notice-ok"
            onClick={() => ask.answer(true)}
          >
            {ask.ok}
          </button>
          <button
            type="button"
            className={`${BTN} ${target}`}
            data-testid="scene-notice-cancel"
            onClick={() => ask.answer(false)}
          >
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          className={`${BTN} ${target}`}
          data-testid="scene-notice-dismiss"
          onClick={() => dismissSceneNotice(getSceneNotices())}
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
