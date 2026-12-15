import { describe, expect, it } from 'vitest';
import type { IpcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import { createOutputAudioApi } from './output-audio';

/** CA4 (0037 §3.10, §3.12): the output's audio clock inputs from main. */
describe('createOutputAudioApi', () => {
  const ipc = (settings: unknown) =>
    ({
      invoke: (ch: string) =>
        Promise.resolve(ch === CHANNELS.playSettingsGet ? settings : { seq: 1, files: [] }),
      on: () => {},
      removeListener: () => {},
    }) as unknown as IpcRenderer;

  it('background from the page URL (bg=1, set by main in background mode)', () => {
    expect(createOutputAudioApi(ipc({}), '?role=output&bg=1').background).toBe(true);
    expect(createOutputAudioApi(ipc({}), '?role=output').background).toBe(false);
  });

  it('the A/V offset from the Play settings', async () => {
    const api = createOutputAudioApi(ipc({ startStandalone: false, avOffsetMs: 30 }), '');
    expect(await api.avOffsetMs()).toBe(30);
  });
});
