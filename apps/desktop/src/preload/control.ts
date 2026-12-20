import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { isApiCall, isApiReply } from '../shared/api/protocol';
import { CHANNELS } from '../shared/channels';
import type { ControlApi } from '../shared/preload-api';

/**
 * `window.api.control` (AI01, decision 0021 A1): the external API's calls main routes to this
 * window, and the page's answers. Only well-formed calls reach the page; only well-formed replies
 * (re-picked fields) go back.
 */
export function createControlApi(
  ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'send'>,
): ControlApi {
  return {
    onCall: (cb) => {
      const listener = (_e: IpcRendererEvent, call: unknown) => {
        if (isApiCall(call)) cb({ id: call.id, method: call.method, params: call.params });
      };
      ipc.on(CHANNELS.apiCall, listener);
      return () => {
        ipc.removeListener(CHANNELS.apiCall, listener);
      };
    },
    reply: (r) => {
      if (!isApiReply(r)) return;
      ipc.send(
        CHANNELS.apiReply,
        r.ok ? { id: r.id, ok: true, result: r.result } : { id: r.id, ok: false, error: r.error },
      );
    },
    ready: () => ipc.send(CHANNELS.apiReady),
  };
}
