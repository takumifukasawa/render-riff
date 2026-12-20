/**
 * Fixture of the Timeline panel screen (TB7a): the view model's sample timeline, one unresolved
 * binding, a paused playhead. CA7: the event row holds named markers (flags with their names, one
 * with an arg) and one after the end (dimmed: it never fires).
 */
import { sampleAsset, ent, sceneOf } from '../timeline/view-model-fixtures';
import type { TimelineViewProps } from '../timeline/TimelinePanel';

export function timelineFixture(): TimelineViewProps {
  const asset = sampleAsset();
  asset.tracks.push({
    id: 'ghost',
    kind: 'activation',
    binding: 'Ghost',
    clips: [{ id: 'g1', start: 2000, duration: 6000 }],
  });
  const ev = asset.tracks.find((t) => t.kind === 'event');
  if (ev?.kind === 'event')
    ev.markers.push(
      { id: 'm2', tick: 96_000, event: 'flash', arg: { color: 'white' } },
      { id: 'm3', tick: 104_000, event: 'drop' },
      { id: 'm4', tick: 244_000, event: 'late' },
    );
  return {
    name: 'intro',
    asset,
    scene: sceneOf(ent('e1', 'Cam', ['light'])),
    director: null,
    dirView: {
      previewing: true,
      at: 0,
      director: {
        entity: 'd',
        component: 'c',
        timeline: 'intro',
        tick: 6000,
        playing: false,
        wrap: 'hold',
        duration: asset.duration,
        tickResolution: asset.tickResolution,
      },
    },
  };
}
