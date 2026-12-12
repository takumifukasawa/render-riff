/** Fixture of the Timeline panel screen (TB7a): the view model's sample timeline, one unresolved binding, a paused playhead. */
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
