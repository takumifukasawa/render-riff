/**
 * EDITOR window (decision 0031 D6 / D7, task TBR3a): the page's Record state wired to the editor.
 *
 * - The environment (`RecordEnv`): what the Timeline panel shows (its registered hook while the
 *   panel is not closed), the output's `timeline.state`, the link, Play, Edit Preview (D8).
 * - The off rule (D7): the panel closes, Edit Preview goes off, the recorded file is bad / gone.
 *   "Another timeline shown" is checked at every press (and by the panel, TBR4: `syncRecord`).
 * - The gesture's cancel events that do not reach the session itself: the link lost, the clock
 *   started (suspended), Record off.
 * - The latest `script.values` for the local echo.
 * - D12: the primary (first) selected entity is the one that records; a selection change clears
 *   the inspector's refusal note (review spec L5).
 * - Review state L3: a `timeline.state` sent before Record's own Preview-on arrived does not turn
 *   Record off (`syncRecord` filters it like the preview rule, RB3).
 */
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { clientTransport } from '../commands/timeline-commands';
import { onEngineLink } from '../host/editor-boot';
import { getEngineClient, latestEvent, subscribeLatest } from '../host/engine-client';
import { scriptFieldsOf } from '../scripts/script-overrides';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene } from '../scene/scene-boot';
import { playingEditorScene } from '../scene/scene-store';
import { getAppSelection, getSelection, subscribeSelection } from '../selection/selection';
import { PANEL_IDS } from '../shell/layouts';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import { getTimelinePanel } from './commands-panel';
import { subscribeTimelineDocs, timelineDocBanner } from './docs';
import { getTimelineDocs } from './docs-boot';
import { followParamAliases, getParamAliases } from './param-aliases';
import { setTimelinePreview } from './preview-boot';
import { bootRecordNotice } from './record-notice';
import { cancelRecordGesture, createRecorder, setAppRecorder } from './record-session';
import {
  getAppRecordState,
  recordSuspension,
  setAppRecordEnv,
  setRecordRefusal,
  syncRecord,
  type RecordEnv,
} from './record-state';
import { timelineDirectorView } from './state';

let booted = false;

export function bootRecord(): void {
  if (booted) return;
  booted = true;
  let linked = false;
  const env: RecordEnv = {
    shown: () => {
      if (panelPresence(PANEL_IDS.timeline) === 'closed') return null;
      const panel = getTimelinePanel();
      const file = panel?.timeline() ?? null;
      if (!panel || !file) return null;
      const d = panel.director?.();
      return { file, director: d ? { entity: d.entity, component: d.component } : null };
    },
    directorView: (d) => timelineDirectorView(latestEvent('timeline.state'), d.entity, d.component),
    linked: () => linked,
    playing: () => {
      const rt = getEditorScene();
      return !!rt && playingEditorScene(rt.store);
    },
    now: () => Date.now(),
    setPreview: (on) => setTimelinePreview(on),
  };
  const state = getAppRecordState();
  const selection = getAppSelection();
  const rec = createRecorder({
    state,
    env: () => env,
    syncSeq: () => getEditorScene()?.sync?.seq ?? null,
    primary: () => getSelection(selection).find((x) => x.kind === 'entity')?.id ?? null,
    docs: getTimelineDocs,
    aliases: () => getParamAliases().map,
    scriptFields: (id) => scriptFieldsOf(latestEvent('script.overrides'), id),
    registry: appSceneRegistry,
    log: (message) =>
      appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'scene', message }),
    seek: (director, tick) =>
      void clientTransport(getEngineClient())
        .seek({ tick, director })
        .catch((e: unknown) => console.warn('[record] seek to the key frame failed', e)),
  });
  setAppRecorder(rec);
  bootRecordNotice(rec); // TBR4: U3 b, "Keyed <Field> at f<frame>" + Undo
  setAppRecordEnv(env);

  subscribeSelection(selection, () => setRecordRefusal(state, null));
  const client = getEngineClient();
  subscribePanelPresence(() =>
    syncRecord(state, env, { panelClosed: panelPresence(PANEL_IDS.timeline) === 'closed' }),
  );
  client.on('timeline.state', (e) => {
    syncRecord(state, env, { previewing: e.previewing });
    // the clock started / the director went away: a gesture in progress ends now
    if (rec.active && recordSuspension(state, env))
      cancelRecordGesture(rec, `Record is suspended: ${recordSuspension(state, env)}`);
  });
  followParamAliases(getParamAliases(), {
    request: () => client.request('params.declared', {}).then((r) => r.params),
    hud: () => latestEvent('hud.tick')?.stage3 ?? null,
    subscribeHud: (cb) => subscribeLatest('hud.tick', cb),
    subscribeChanged: (cb) => client.on('vfx.changed', cb),
  });
  client.on('script.values', (v) => {
    rec.values = v;
  });
  onEngineLink((up) => {
    linked = up;
    if (!up) cancelRecordGesture(rec, 'the output link was lost');
    setAppRecordEnv(env); // re-read the suspension
  });
  const docs = getTimelineDocs();
  if (docs)
    subscribeTimelineDocs(docs, (c) => {
      if (!state.on || !('name' in c) || c.name !== state.file) return;
      if (c.kind === 'removed' || (c.kind === 'status' && timelineDocBanner(docs, c.name)))
        syncRecord(state, env, { fileBad: true });
    });
}
