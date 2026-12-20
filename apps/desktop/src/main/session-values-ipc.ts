import { ipcMain } from 'electron';
import { CHANNELS } from '../shared/channels';
import {
  createSessionValuesStore,
  loadSessionValues,
  saveSessionValues,
} from '../shared/session-values';
import { guardedHandle } from './ipc-guard';

/**
 * Live param values of the running app session (P403, decision 0015 Q83 / Q85): the output page
 * sends them (rate-limited on its side) and a reloaded / crash-reopened output page loads them
 * back. They live in this process's memory only, so a fresh app start (also after the whole app
 * crashed) has none and starts from the scene's authored values (P402).
 */
export function registerSessionValuesIpc(): void {
  const store = createSessionValuesStore();
  guardedHandle(ipcMain, CHANNELS.sessionValuesLoad, () => loadSessionValues(store), ['output']);
  guardedHandle(
    ipcMain,
    CHANNELS.sessionValuesSave,
    (_e, values: unknown) => saveSessionValues(store, values),
    ['output'],
  );
}
