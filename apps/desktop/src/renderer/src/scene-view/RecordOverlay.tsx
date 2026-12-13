/**
 * Scene view overlay of Record mode (decision 0031 D9 / U3 b, task TBR4): the badge "REC <timeline>
 * f<frame>" (top right, dimmed while suspended) and the key notice "Keyed <Field> at f<frame>" with
 * its Undo (bottom right). Both are drawn over the picture and take no room (layout stability,
 * decision 0017); the notice is the only part that takes pointer input.
 */
import { Button, Tooltip } from '../kit';
import { useEngineEvent } from '../host/engine-client';
import { timelineDoc } from '../timeline/docs';
import { getTimelineDocs } from '../timeline/docs-boot';
import { playheadTick, timelineDirectorView } from '../timeline/state';
import {
  frameOfTick,
  undoPageRecordNotice,
  useRecordNotice,
  useRecordNoticeUndoProblem,
  type RecordNotice,
} from '../timeline/record-notice';
import { useSyncExternalStore } from 'react';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import { getAppRecordState } from '../timeline/record-state';
import { useRecordUi } from '../timeline/record-ui';

/** RR2 (0031 D5): the badge's second line in Play: what stays after Stop and what does not. */
export const RECORD_PLAY_LINE = 'Play: only keys stay after Stop';

/**
 * The REC badge. `frame` null: not known yet. `play`: a Play session is on: its second line tells
 * the keyed edits (they stay) from the Play edits (dropped at Stop).
 */
export function RecordBadge(p: {
  file: string;
  frame: number | null;
  suspended: string | null;
  play?: boolean;
}) {
  const badge = (
    <div
      className="rr-rec-badge"
      role="status"
      data-testid="scene-view-rec-badge"
      data-suspended={p.suspended ? '' : undefined}
    >
      <span>REC</span>
      <span className="rr-truncate">{p.file}</span>
      <span className="rr-rec-badge-frame">{p.frame === null ? '' : `f${p.frame}`}</span>
      {p.play && (
        <span className="rr-rec-badge-play rr-truncate" data-testid="scene-view-rec-play">
          {RECORD_PLAY_LINE}
        </span>
      )}
    </div>
  );
  return p.suspended ? <Tooltip text={`Record suspended: ${p.suspended}`}>{badge}</Tooltip> : badge;
}

/** The key notice with its Undo. */
export function RecordKeyNotice(p: {
  notice: RecordNotice;
  onUndo: () => void;
  /** Why Undo cannot remove exactly that key now (null / absent: it can). */
  undoProblem?: string | null;
}) {
  return (
    <div
      className="rr-rec-notice"
      role="status"
      data-testid="scene-view-key-notice"
      // a new key restarts the notice for assistive tech
      key={p.notice.id}
    >
      <Tooltip text={p.notice.text} ifTruncated>
        <span className="rr-truncate">{p.notice.text}</span>
      </Tooltip>
      <Button
        size="sm"
        data-testid="scene-view-key-undo"
        onClick={p.onUndo}
        disabled={!!p.undoProblem}
        {...(p.undoProblem ? { tip: p.undoProblem } : {})}
      >
        Undo
      </Button>
    </div>
  );
}

/**
 * The page's overlay: badge while Record is on, notice while one is up. The frame is the one of the
 * output's last `timeline.state` (Record writes while the clock is paused, so it does not run).
 */
export function RecordOverlay() {
  const ui = useRecordUi();
  const notice = useRecordNotice();
  const undoProblem = useRecordNoticeUndoProblem();
  const ev = useEngineEvent('timeline.state');
  const state = getAppRecordState();
  const get = () => getEditorScene()?.store ?? null;
  const play = useSyncExternalStore(
    (cb) => subscribeEditorSceneView(get, onEditorSceneReady, cb),
    () => get()?.play != null,
  );
  let frame: number | null = null;
  if (ui.on && state.director && ui.file) {
    const view = timelineDirectorView(ev, state.director.entity, state.director.component);
    const docs = getTimelineDocs();
    const asset = docs ? timelineDoc(docs, ui.file) : null;
    if (view && asset) frame = frameOfTick(asset, playheadTick(view, view.at));
  }
  return (
    <>
      {ui.on && ui.file && (
        <RecordBadge file={ui.file} frame={frame} suspended={ui.suspended} play={play} />
      )}
      {notice && (
        <RecordKeyNotice
          notice={notice}
          onUndo={() => void undoPageRecordNotice()}
          undoProblem={undoProblem}
        />
      )}
    </>
  );
}
