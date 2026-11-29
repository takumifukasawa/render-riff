import { describe, expect, it } from 'vitest';
import {
  createGameTabOutput,
  linkGameTabOutput,
  offerGameTabOutput,
  setGameTabOutput,
  statsGameTabOutput,
} from './game-tab-output';

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakePort() {
  const posted: { msg: unknown; transfer?: Transferable[] }[] = [];
  return {
    posted,
    port: {
      postMessage: (msg: unknown, transfer?: Transferable[]) => void posted.push({ msg, transfer }),
      addEventListener: () => {},
      removeEventListener: () => {},
      close: () => {},
    },
  };
}
const bitmap = () => ({ width: 4, height: 2, close: () => {} }) as unknown as ImageBitmap;
const canvas = { width: 4, height: 2 } as unknown as HTMLCanvasElement;

describe('Game view tab, output side (P404)', () => {
  it('sends the game picture only while the tab is open, with a transfer list', async () => {
    const t = createGameTabOutput({ snapshot: async () => bitmap() });
    const p = fakePort();
    linkGameTabOutput(t, p.port);
    expect(offerGameTabOutput(t, canvas)).toBe('idle'); // closed after a link
    setGameTabOutput(t, true, 800, 450);
    expect(offerGameTabOutput(t, canvas)).toBe('sent');
    await tick();
    expect(p.posted).toHaveLength(1);
    expect(p.posted[0]!.transfer).toHaveLength(1);
    setGameTabOutput(t, false, 1, 1);
    expect(offerGameTabOutput(t, canvas)).toBe('idle');
    expect(statsGameTabOutput(t)).toMatchObject({ open: false, sent: 1 });
    // RV03: the stream's timings are exposed for the budget measurement
    expect(statsGameTabOutput(t).createMs).toHaveLength(1);
    expect(statsGameTabOutput(t).postMs).toHaveLength(1);
  });

  it('an invalid size is ignored; no canvas / an empty one sends nothing; a new link closes it', () => {
    const t = createGameTabOutput({ snapshot: async () => bitmap() });
    linkGameTabOutput(t, fakePort().port);
    setGameTabOutput(t, true, Number.NaN, 2);
    expect(t.open).toBe(false);
    setGameTabOutput(t, true, 10, 10);
    expect(offerGameTabOutput(t, null)).toBe('idle');
    expect(offerGameTabOutput(t, { width: 0, height: 0 } as never)).toBe('idle');
    linkGameTabOutput(t, fakePort().port);
    expect(t.open).toBe(false);
  });
});
