/**
 * EDITOR window (C401, decision 0015 "Live choice"): the camera commands. Each sets the rendering
 * Camera's Live (one scene edit = one undo step; saved with the scene, synced to the output):
 *
 * - `camera.next` (V in the stage-3 view / Scene view, Mod+Shift+V anywhere): C402: the next of
 *   [none (the Main Camera's own view), the enabled shots (virtual cameras) in hierarchy order],
 *   wrapping.
 * - `camera.previous` (Mod+Alt+Shift+V): the previous one.
 * - `camera.live` (args `{ name }`: an entity name, else id, or `none` = clear Live; palette /
 *   buttons / MIDI later): that shot.
 *
 * They replace the old phone / free switch (`stage3.input` `viewSwitch`, removed). MIDI (RV04): the
 * triggers `camera.switch.next` / `.previous` (host/camera-triggers.ts; `camera.live` needs a name,
 * so it is palette-only); buttons: the Main Camera inspector's Switch row.
 * Disabled while a drag holds the scene (R412) or when there is nothing to switch to.
 *
 * Dev: VITE_CAMERA_VIEW_AUTOSWITCH_MS=N runs `camera.next` every N ms (screenshots of both
 * cameras; was the rig's phone / free toggle).
 */
import { objectArgSchema } from '../commands/args-schema';
import { execCommand, registerCommands, type CommandRegistry } from '../commands/registry';
import { getEditorScene } from '../scene/scene-boot';
import { stepCameraLive } from '../scene/scene-edits';
import { editorSceneBusy } from '../scene/scene-store';
import { getEngineClient } from '../host/engine-client';

/** Dev: VITE_CAMERA_VIEW_AUTOSWITCH_MS=N runs camera.next every N ms. */
const AUTOSWITCH_MS = Number(import.meta.env['VITE_CAMERA_VIEW_AUTOSWITCH_MS'] ?? 0);

const idle = () => {
  const s = getEditorScene()?.store ?? null;
  return s && !editorSceneBusy(s) ? s : null;
};
const nameOf = (args: unknown): string | null => {
  const n = (args as { name?: unknown } | undefined)?.name;
  return typeof n === 'string' && n.length > 0 ? n : null;
};

/** Registers the camera commands (window level, AI02) and their triggers. Returns stop. */
export function startCameraCommands(reg: CommandRegistry): () => void {
  const offCommands = registerCommands(reg, [
    {
      id: 'camera.next',
      title: 'Next camera',
      run: () => {
        const s = idle();
        if (s) stepCameraLive(s, { step: 1 });
      },
      enabled: () => idle() !== null,
    },
    {
      id: 'camera.previous',
      title: 'Previous camera',
      run: () => {
        const s = idle();
        if (s) stepCameraLive(s, { step: -1 });
      },
      enabled: () => idle() !== null,
    },
    {
      id: 'camera.live',
      title: 'Live camera',
      run: (args) => {
        const s = idle();
        const name = nameOf(args);
        if (s && name) stepCameraLive(s, { name });
      },
      enabled: (args) => idle() !== null && nameOf(args) !== null,
      // an entity name, else id, or `none` (free text: the palette offers the typed word)
      args: { schema: objectArgSchema('name', { type: 'string', minLength: 1 }) },
    },
  ]);
  // RV04: the output's MIDI triggers (`camera.switch.next` / `.previous`) arrive as events
  const offTriggers = getEngineClient().on('camera.request', (e) => {
    if (e.action === 'next' || e.action === 'previous') execCommand(reg, `camera.${e.action}`);
  });
  const timer =
    AUTOSWITCH_MS > 0 ? setInterval(() => execCommand(reg, 'camera.next'), AUTOSWITCH_MS) : null;
  return () => {
    offCommands();
    offTriggers();
    if (timer) clearInterval(timer);
  };
}
