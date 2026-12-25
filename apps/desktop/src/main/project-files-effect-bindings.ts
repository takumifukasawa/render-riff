/**
 * DA1: bindings that would lose their param when an effect file is renamed. `vfx.<x>.<param>` names
 * an ENTITY; where the scene has no entity `x`, it finds the one entity that runs EFFECT `x`
 * (`rewriteVfxParamId`, for bindings from before scene version 8). MIDI slots and timelines belong to
 * the project, not to a scene, so the same id can mean an entity in one scene and the effect in
 * another: it cannot be rewritten safely, and the rename is refused instead. Read only.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { rewriteVfxParamId, type Scene } from '@render-riff/scene';
import {
  MAX_TIMELINE_FILE_BYTES,
  TIMELINES_DIR,
  parseTimelineFile,
  timelineFileName,
} from '@render-riff/timeline';
import { readProjectMidiTargets } from './project-midi';
import { assertRealInside, projectPath } from './project-root';
import { timelineNamesFrom, timelinePath } from './timeline-files';

/** A scene where `vfx.<effect>.*` finds entity params through the effect's name. */
export type EffectNamedScene = { scene: string; prefix: string };

export function effectNamedScene(
  effect: string,
  name: string,
  scene: Scene,
): EffectNamedScene | null {
  const r = rewriteVfxParamId(`vfx.${effect}.`, scene, { freeParticles: true });
  return r.ok && r.changed ? { scene: name, prefix: r.id } : null;
}

/** Why effect `effect` cannot be renamed, or null. Timelines that cannot be read go to `unread`. */
export async function effectBindingProblem(
  root: string,
  effect: string,
  scenes: readonly EffectNamedScene[],
  unread: string[],
): Promise<string | null> {
  const named = scenes[0];
  if (named === undefined) return null;
  const from = `vfx.${effect}.`;
  const problem = (who: string, id: string) =>
    `${who} (${id}) finds its entity in scene "${named.scene}" by the effect's name: set it to ` +
    `${named.prefix}${id.slice(from.length)} first, then rename`;
  const { overrides } = await readProjectMidiTargets(root);
  for (const [slot, id] of Object.entries(overrides))
    if (id?.startsWith(from)) return problem(`MIDI slot ${Number(slot) + 1}`, id);
  const entries = await readdir(projectPath(root, TIMELINES_DIR), { withFileTypes: true }).catch(
    () => [],
  );
  for (const name of timelineNamesFrom(entries)) {
    const path = timelinePath(root, name);
    try {
      await assertRealInside(root, path);
      if ((await stat(path)).size > MAX_TIMELINE_FILE_BYTES) throw new Error('too large');
      const r = parseTimelineFile(await readFile(path, 'utf8'), timelineFileName(name));
      if (!r.ok) throw new Error(r.errors[0]?.message ?? 'invalid');
      for (const t of r.timeline.tracks)
        if (t.kind === 'param' && t.param.startsWith(from))
          return problem(`a track of timeline "${name}"`, t.param);
    } catch (e) {
      unread.push(`${timelineFileName(name)} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return null;
}
