import { describe, expect, it } from 'vitest';
import { clearLatestEvents, latestEvent, setEngineClient } from './engine-client';
import type { EngineClient } from './transport';

describe('engine client cache (RV02)', () => {
  it('clearLatestEvents drops the cached events of the given types', () => {
    const handlers = new Map<string, (e: unknown) => void>();
    setEngineClient({
      on: (type: string, cb: (e: unknown) => void) => {
        handlers.set(type, cb);
        return () => {};
      },
    } as unknown as EngineClient);
    handlers.get('script.overrides')!({ type: 'script.overrides', entities: [] });
    handlers.get('script.values')!({ type: 'script.values', patch: {} });
    handlers.get('stage3.open')!({ type: 'stage3.open', open: true });
    clearLatestEvents(['script.overrides', 'script.values']);
    expect(latestEvent('script.overrides')).toBeNull();
    expect(latestEvent('script.values')).toBeNull();
    expect(latestEvent('stage3.open')).not.toBeNull();
  });
});
