/**
 * Main's handler of `project.writeTypes` (SB04, decision 0022 E): rewrites the project's type
 * definitions through the app's one writer (`main/script-types.ts`). Plain Node, no Electron.
 */
import {
  LISTED_AUDIO_FORMATS,
  type ProjectListAudioResult,
  type ProjectWriteTypesResult,
} from '../../shared/api/methods-project';
import { AUDIO_DIR, type AudioSnapshot } from '../../shared/audio-files';
import { createApiError } from '../../shared/api/protocol';
import type { ApiRouter } from './app-router';
import { registerMainApiHandler } from 'app-mcp-bridge/host';

export type ProjectHandlerDeps = {
  writeTypes: () => Promise<ProjectWriteTypesResult>;
  /** CA2: a fresh scan of `<project>/audio/`. */
  listAudio: () => Promise<AudioSnapshot>;
};

export function registerProjectHandlers(r: ApiRouter, deps: ProjectHandlerDeps): void {
  registerMainApiHandler(r, 'project.writeTypes', async () => {
    try {
      return await deps.writeTypes();
    } catch (e) {
      throw createApiError('internal', `could not write the type definitions: ${String(e)}`);
    }
  });
  registerMainApiHandler(r, 'project.listAudio', async (): Promise<ProjectListAudioResult> => {
    try {
      const { files, truncated } = await deps.listAudio();
      return { dir: AUDIO_DIR, formats: [...LISTED_AUDIO_FORMATS], files, truncated };
    } catch (e) {
      throw createApiError('internal', `could not list the audio files: ${String(e)}`);
    }
  });
}
