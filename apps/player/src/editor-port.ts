/**
 * F6-6: the editor role of the web player, on an in-process port to the engine service. There is
 * no editor document: the exported scene is sent once as `sceneDoc.snapshot` (runtime layer =
 * `emptyScene()`: the same scene in both layers is refused by the mirror), with its timeline files
 * and the export's render resolution. Play runs through the editor's own state machine
 * (`play/play-mode.ts` `stepPlay`), so `play.request` from the output (keys, a script's restart) is
 * answered like the editor does; `sceneDoc.resync` gets the snapshot again.
 */
import { emptyScene, type Scene } from '@render-riff/scene';
import {
  EDIT_STATE,
  isPlaying,
  stepPlay,
  type PlayRequest,
  type PlayState,
} from '../../desktop/src/renderer/src/play/play-mode';
import type { EngineClient } from '../../desktop/src/renderer/src/host/transport';
import type { RenderResolutionPreset } from '../../desktop/src/renderer/src/host/render-resolution';
import type { TimelineFileEntry } from '../../desktop/src/shared/timeline-files';

export type EditorClient = Pick<EngineClient, 'send' | 'on'>;

export type PlayerEditorOptions = {
  client: EditorClient;
  /** The scene's name (`export.json` `scene`). */
  name: string;
  scene: Scene;
  timelines: TimelineFileEntry[];
  resolution: RenderResolutionPreset;
};

export type PlayerEditor = {
  /** Snapshot + resolution, and start answering the output's events. */
  start(): void;
  /** Play from the start (the start screen's click). */
  play(): void;
  playing(): boolean;
  dispose(): void;
};

/** The scene's batch counter: it never changes (the player edits nothing). */
const SEQ = 1;

export function createPlayerEditor(o: PlayerEditorOptions): PlayerEditor {
  let state: PlayState = EDIT_STATE;
  const offs: (() => void)[] = [];
  const snapshot = () =>
    o.client.send({
      type: 'sceneDoc.snapshot',
      name: o.name,
      seq: SEQ,
      scene: o.scene,
      runtime: emptyScene(),
      timelines: o.timelines,
    });
  const request = (a: PlayRequest) => {
    const step = stepPlay(state, a);
    state = step.state;
    const begin = step.effects.includes('beginPlay');
    // Restart (endPlay + beginPlay) is one play.set: the output restarts once (play-controller.ts)
    if (begin) o.client.send({ type: 'play.set', playing: true, restart: true });
    else if (step.effects.includes('endPlay'))
      o.client.send({ type: 'play.set', playing: false, restart: true });
  };
  return {
    start() {
      offs.push(
        o.client.on('sceneDoc.resync', () => snapshot()),
        o.client.on('play.request', (e) => request(e.action)),
      );
      snapshot();
      o.client.send({ type: 'render.resolution', preset: o.resolution });
    },
    play: () => request('play'),
    playing: () => isPlaying(state),
    dispose() {
      for (const off of offs.splice(0)) off();
    },
  };
}
