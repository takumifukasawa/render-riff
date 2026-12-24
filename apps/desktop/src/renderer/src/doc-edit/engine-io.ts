/**
 * M3b: the engine port as the document store (store.ts) uses it: `doc.call` / `doc.changed` of one
 * API (`DocCallApis` in host/protocol.ts).
 */
import type { DocApi, DocCallApis, DocCallReply, DocCallRequest } from '../host/protocol';
import type { EngineClient } from '../host/transport';
import type { DocEditDeps, DocEditIo } from './store';

/** The requests of a store for the documents of `api`. */
export function engineDocIo<A extends DocApi>(
  client: Pick<EngineClient, 'request'>,
  api: A,
): DocEditIo<DocCallApis[A]['get']['result']> {
  // the reply type of a request does not follow from its method: said here once
  const call = <R>(method: DocCallRequest['method'], params: unknown) =>
    client.request('doc.call', { api, method, params } as DocCallRequest) as Promise<
      DocCallReply<R>
    >;
  return {
    get: (name) => call('get', { name }),
    apply: (name, ops, label) => call('apply', { name, ops, label }),
    undo: (name) => call('undo', { name }),
    redo: (name) => call('redo', { name }),
  };
}

/** `subscribeChanged` of a store for the documents of `api`. */
export const engineDocChanges =
  (client: Pick<EngineClient, 'on'>, api: DocApi): DocEditDeps['subscribeChanged'] =>
  (cb) =>
    client.on('doc.changed', (e) => {
      if (e.api === api) cb({ name: e.name });
    });
