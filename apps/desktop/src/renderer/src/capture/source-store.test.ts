import { describe, expect, it, vi } from 'vitest';
import type { CaptureStatus, RecordingInfo } from '../../../shared/capture';
import {
  createSourceStore,
  refreshRecordingsSourceStore,
  subscribeSourceStore,
} from './source-store';

const status = (recording: boolean): CaptureStatus =>
  ({
    state: 'connected',
    stats: { fps: 30 },
    recording: { active: recording },
  }) as unknown as CaptureStatus;

const clip = (file: string): RecordingInfo => ({
  file,
  bytes: 1,
  frames: 1,
  durationMs: 1,
  modifiedAt: 0,
  recovered: false,
});

function fakeApi() {
  let push: ((s: CaptureStatus) => void) | null = null;
  let list: RecordingInfo[] = [];
  const api = {
    onStatus: vi.fn((cb: (s: CaptureStatus) => void) => {
      push = cb;
      return () => void (push = null);
    }),
    listRecordings: vi.fn(() => Promise.resolve(list)),
  };
  return {
    api,
    push: (s: CaptureStatus) => push?.(s),
    setList: (l: RecordingInfo[]) => void (list = l),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('source store (U08: one capture status + recording list per window)', () => {
  it('subscribes once for every reader and lists at start', async () => {
    const f = fakeApi();
    f.setList([clip('a.rrclip')]);
    const store = createSourceStore(f.api);
    const a = vi.fn();
    const b = vi.fn();
    subscribeSourceStore(store, a);
    subscribeSourceStore(store, b);
    await flush();
    expect(f.api.onStatus).toHaveBeenCalledTimes(1);
    expect(f.api.listRecordings).toHaveBeenCalledTimes(1);
    expect(store.snapshot.recordings.map((c) => c.file)).toEqual(['a.rrclip']);
    f.push(status(false));
    expect(store.snapshot.status?.state).toBe('connected');
    expect(a).toHaveBeenCalled();
    expect(b).toHaveBeenCalled();
  });

  it('lists again when a recording ends, and on refresh', async () => {
    const f = fakeApi();
    const store = createSourceStore(f.api);
    subscribeSourceStore(store, () => {});
    await flush();
    f.push(status(true));
    f.push(status(true));
    expect(f.api.listRecordings).toHaveBeenCalledTimes(1);
    f.setList([clip('new.rrclip')]);
    f.push(status(false)); // the recording ended
    await flush();
    expect(f.api.listRecordings).toHaveBeenCalledTimes(2);
    expect(store.snapshot.recordings.map((c) => c.file)).toEqual(['new.rrclip']);
    await refreshRecordingsSourceStore(store);
    expect(f.api.listRecordings).toHaveBeenCalledTimes(3);
  });

  it('CF1: lists again when main says the iPhone module was turned on or off', async () => {
    const f = fakeApi(); // the project opens with the module off: main lists nothing
    const store = createSourceStore(f.api);
    subscribeSourceStore(store, () => {});
    await flush();
    const utility = { state: 'idle', lastError: null } as unknown as CaptureStatus;
    f.setList([clip('old.rrclip')]);
    f.push(utility);
    await flush();
    expect(store.snapshot.recordings.map((c) => c.file)).toEqual(['old.rrclip']);
    f.push({ ...utility, lastError: 'capture process exited' }); // a crash: nothing to ask
    expect(f.api.listRecordings).toHaveBeenCalledTimes(2);
  });

  it('a failed list is kept as listError until a good one', async () => {
    const f = fakeApi();
    f.api.listRecordings.mockImplementationOnce(() => Promise.reject(new Error('disk')));
    const store = createSourceStore(f.api);
    subscribeSourceStore(store, () => {});
    await flush();
    expect(store.snapshot.listError).toBe('disk');
    await refreshRecordingsSourceStore(store);
    expect(store.snapshot.listError).toBeNull();
  });

  it('without the capture API: empty, nothing subscribed', () => {
    const store = createSourceStore(null);
    subscribeSourceStore(store, () => {});
    expect(store.snapshot).toEqual({ status: null, recordings: [], listError: null });
  });
});
