// PF02 F3 (decision 0016 "Review fixes PF02"): the scene notice under the header, in every
// layout. A failed Open / New Scene, a scene whose edits are not saved, and the question before
// opening another scene over edits that could not be saved are said here, in the editor (the
// Console keeps the line too), never in a native dialog (background mode: nothing may come to
// the front). PF04: the project switch asks its questions here too. UI01: drawn by the kit Notice
// (the same look as the Project panel's confirm strip). The strip takes the room only while it
// shows something.
import { Notice } from '../kit/Notice';
import {
  dismissSceneNotice,
  getSceneNotices,
  useSceneNotice,
  type SceneNotices,
} from '../scene/scene-notice';

/** `notices`: the store shown (default: the page's; the design reference page gives each screen its own). */
export function SceneNoticeStrip({ notices = getSceneNotices() }: { notices?: SceneNotices }) {
  const notice = useSceneNotice(notices);
  if (!notice) return null;
  if (notice.kind === 'choose')
    return (
      <Notice
        slot="scene-notice"
        kind={notice.kind}
        tone="ask"
        label="Scene file"
        message={notice.message}
        focusKey={notice}
        actions={notice.choices.map((c) => ({
          label: c.label,
          testId: `scene-notice-${c.value}`,
          onClick: () => notice.answer(c.value),
        }))}
      />
    );
  const ask = notice.kind === 'ask' ? notice : null;
  return (
    <Notice
      slot="scene-notice"
      kind={notice.kind}
      tone={ask ? 'ask' : 'error'}
      label={ask ? 'Confirm' : 'Scene'}
      message={notice.message}
      focusKey={notice}
      // PF04: a question stays above the first-start project picker's overlay (z-50), which
      // runs the project switch and its questions too
      raised={!!ask}
      onEscape={() => dismissSceneNotice(notices)}
      actions={
        ask
          ? [
              { label: ask.ok, testId: 'scene-notice-ok', onClick: () => ask.answer(true) },
              { label: 'Cancel', testId: 'scene-notice-cancel', onClick: () => ask.answer(false) },
            ]
          : [
              {
                label: 'Dismiss',
                testId: 'scene-notice-dismiss',
                onClick: () => dismissSceneNotice(notices),
              },
            ]
      }
    />
  );
}
