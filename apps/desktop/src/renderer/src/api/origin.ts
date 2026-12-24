/**
 * Whether the code running now was started by the external API (S1c, decision 0021 G). `commands.run`
 * runs a command inside `runFromApi`; the timeline documents (timeline/docs.ts) then refuse edits
 * the API may not make, wherever in the command they happen.
 *
 * The mark covers the synchronous part only, so a person's edit while an API command waits is never
 * taken for the API's. A command that edits after a wait carries the mark over with `keepOrigin`.
 */
let fromApi = false;

export const isFromApi = (): boolean => fromApi;

function runAs<T>(api: boolean, fn: () => T): T {
  const before = fromApi;
  fromApi = api;
  try {
    return fn();
  } finally {
    fromApi = before;
  }
}

export const runFromApi = <T>(fn: () => T): T => runAs(true, fn);

/** `fn` for later (after a promise, a timer): it runs with the origin of this call. */
export function keepOrigin<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const api = fromApi;
  return (...args) => runAs(api, () => fn(...args));
}
