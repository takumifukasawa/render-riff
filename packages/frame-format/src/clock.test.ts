import { describe, expect, it } from 'vitest';
import { estimateClockOffset } from './index';

describe('estimateClockOffset', () => {
  it('returns null without usable samples', () => {
    expect(estimateClockOffset([])).toBeNull();
    // t3 < t0 is impossible -> ignored
    expect(estimateClockOffset([{ t0: 10, t1: 0, t2: 0, t3: 5 }])).toBeNull();
  });

  it('computes NTP offset (remote - local) and rtt from one sample', () => {
    // remote clock is 1000 ms ahead, 5 ms each way, 2 ms processing
    const s = { t0: 100, t1: 1105, t2: 1107, t3: 112 };
    expect(estimateClockOffset([s])).toEqual({ offset: 1000, rtt: 10, samples: 1 });
  });

  it('uses the sample with the smallest round trip', () => {
    const good = { t0: 0, t1: 1001, t2: 1001, t3: 2 }; // offset 1000, rtt 2
    const skewed = { t0: 0, t1: 1040, t2: 1040, t3: 50 }; // asymmetric, rtt 50
    expect(estimateClockOffset([skewed, good, skewed])).toEqual({
      offset: 1000,
      rtt: 2,
      samples: 3,
    });
  });
});
