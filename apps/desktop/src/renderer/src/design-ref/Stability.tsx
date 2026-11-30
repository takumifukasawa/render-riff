/**
 * Stability section of the design reference page (UI08): the blocks of the layout stability check,
 * rendered one under the other. The e2e (e2e/design-stable.spec.ts) drives them through
 * `window.__stable`; a person can scroll the page to see the baseline variant of each block.
 */
import { useEffect, useState } from 'react';
import { installStableApi, StableBlockView, type StableBlock } from './stable-layout';
import { PART_BLOCKS } from './stability-blocks';
import { SCREEN_BLOCKS } from './stability-screens';
import { installFixtures } from './fixtures';

export const STABLE_BLOCKS: StableBlock[] = [...PART_BLOCKS, ...SCREEN_BLOCKS];

export function Stability() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void installFixtures().then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    installStableApi(STABLE_BLOCKS);
  }, []);
  if (!ready) return <p className="rr-note">Loading fixtures…</p>;
  return (
    <div className="rr-gallery-screens" data-testid="stability" data-ready="true">
      {STABLE_BLOCKS.map((b) => (
        <StableBlockView key={b.id} block={b} />
      ))}
    </div>
  );
}
