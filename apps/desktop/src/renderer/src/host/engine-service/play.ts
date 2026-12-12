/**
 * TS05b: the engine service's Play / Stop (P404, RV02): the editor's Play state mirrored here
 * (`play.set`, `play.link`), Play requests from the output side sent to the editor
 * (`requestPlay`, `play.request`) and the "Keep after Stop" marks (`script.keep`). The entry
 * (host/engine-service.ts) passes the script output, the script project and `restart` in.
 */
import { isPlayRequest, isPlayTarget, type PlayRequest } from '../../play/play-mode';
import type { PlayLinkState } from '../protocol';
import type { ScriptOutput } from '../script-output';
import { stopScriptProject, type ScriptProject } from '../script-project';
import type { EngineContext } from './context';

/**
 * RV02: the same Play request from the output side (its keys, MIDI) again within this window is
 * one request: two sources firing in the same moment (a key and a MIDI edge; Restart on both)
 * reach the editor once. Well under a deliberate second press.
 */
export const PLAY_REQUEST_DEDUPE_MS = 50;

export type PlayDeps = {
  scripts: ScriptOutput;
  /** Null without the project scripts loader. */
  scriptProject: ScriptProject | null;
  /** C403 `scene.restart` (the entry's; shared with the scene snapshot and MIDI). */
  restart: (from: string) => void;
  /**
   * RA1: the timeline follows Play / Stop now (Stop releases its param holds in this frame;
   * Play with restart keeps the Edit playhead). Absent: it follows on the next frame.
   */
  followPlaying?: () => void;
};

export type PlayFeature = {
  /** A Play request from the output side (keys, MIDI, `play.request`): to the editor when linked. */
  requestPlay(action: PlayRequest, from: string): void;
};

export function createPlay(ctx: EngineContext, deps: PlayDeps): PlayFeature {
  const { endpoint } = ctx;
  const { scripts, scriptProject, restart } = deps;
  const requestPlay = (action: PlayRequest, from: string) => {
    if (ctx.editorLinked) {
      // RV02 (decision 0013: latching actions send the requested absolute state): a toggle here
      // becomes Play or Stop from the state this output runs in, so a key and a MIDI edge (or a
      // double press across the round trip to the editor) give one Play, not Play then Stop
      const asked: PlayRequest = action === 'toggle' ? (ctx.playing ? 'stop' : 'play') : action;
      const now = performance.now();
      if (
        ctx.lastRequest &&
        ctx.lastRequest.action === asked &&
        now - ctx.lastRequest.at < PLAY_REQUEST_DEDUPE_MS
      ) {
        console.info(`[engine] play.${asked} (${from}): the same request just went, ignored`);
        return;
      }
      ctx.lastRequest = { action: asked, at: now };
      endpoint.emit({ type: 'play.request', action: asked });
      return;
    }
    // no editor: Restart still restarts the output (C403); Play / Stop need the editor's scene
    if (action === 'restart') restart(from);
    else console.warn(`[engine] play.${action} (${from}): no editor linked, ignored`);
  };
  // SA07: the editor's "Keep after Stop" marks on script-driven fields (their values go out unthrottled)
  endpoint.onCommand('script.keep', ({ fields }) => {
    scripts.setKeep(
      Array.isArray(fields)
        ? fields.filter((f) => typeof f?.id === 'string' && typeof f.field === 'string')
        : [],
    );
  });
  endpoint.onCommand('play.set', ({ playing: p, restart: r, target, authored }) => {
    const next = p === true;
    // RV02: the editor sends the authored scene; without it only a fresh Play (restart: its
    // snapshot is the still identical authored scene) may take the mirror. A re-link's snapshot
    // can be the override (output reload while playing): it is never taken as the authored scene.
    if (next && authored && typeof authored.name === 'string' && authored.scene)
      ctx.authoredMirror = { name: authored.name, scene: authored.scene };
    else if (next && !ctx.playing && r === true && ctx.sceneMirror.name !== null)
      ctx.authoredMirror = { name: ctx.sceneMirror.name, scene: ctx.sceneMirror.scene };
    if (!next) ctx.authoredMirror = null;
    ctx.playTarget = next ? (isPlayTarget(target) ? target : (ctx.playTarget ?? 'pie')) : null;
    const wasPlaying = ctx.playing;
    ctx.playing = next;
    // SA03: Stop tears the instances down, Play starts them fresh. SB05: a Play without a
    // restart is a re-link's resend (the output reloaded), not a press: stopped scripts stay off
    scripts.setPlaying(next, r === true);
    deps.followPlaying?.();
    // SB02: Stop imports a save made during the Play (the props schema of Edit)
    if (wasPlaying && !next && scriptProject) stopScriptProject(scriptProject);
    if (r === true) restart(next ? 'play' : 'stop');
    console.info(`[engine] play.set: ${next ? 'Play' : 'Edit'}${r === true ? ' (restarted)' : ''}`);
    endpoint.emit({ type: 'play.state', playing: ctx.playing });
  });
  // RV02: a new editor link asks first (before its snapshot / play.set): an editor that reloaded
  // while this output plays adopts the running Play instead of dropping it to Edit
  endpoint.handle('play.link', (): PlayLinkState => ({
    playing: ctx.playing,
    target: ctx.playing ? ctx.playTarget : null,
    relinked: ctx.editorLinks > 1,
    scene:
      ctx.playing && ctx.sceneMirror.name !== null && ctx.sceneMirror.source === 'editor'
        ? {
            name: ctx.sceneMirror.name,
            scene: ctx.sceneMirror.scene,
            runtime: ctx.sceneMirror.runtime,
          }
        : null,
  }));
  endpoint.onCommand('play.request', ({ action }) => {
    if (isPlayRequest(action)) requestPlay(action, 'command');
  });

  return { requestPlay };
}
