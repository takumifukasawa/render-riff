/**
 * PF01 (review authz F5, concurrency C7): which scenes main protects from the Project panel's
 * Rename / Delete, and the one queue that keeps those operations from interleaving with a scene
 * open. Plain data + functions; scene-ipc.ts feeds it, project-files.ts runs under it.
 *
 * - **Served** (the authority): the scene `scene:load` last read for the editor. Only main sets it,
 *   so a renderer cannot unprotect the scene it really has open.
 * - **Confirmed**: what the editor says it opened (`scene:remember`) or was told to open
 *   (`scene:open-name`). It only ever ADDS protection: during a switch (B served, A still on
 *   screen until the editor applies B) both are protected; once the editor confirms B, A is free.
 * - Nothing served or confirmed yet: the scene the project would open (`fallback`).
 *
 * Loads and file operations share one queue (`chain`): a Rename / Delete asked while a load is in
 * flight runs after it and sees the scene being opened as served; a load asked while a file
 * operation runs reads the file after it (a renamed scene then loads as missing, honestly).
 */
export type OpenSceneGuard = {
  served: string | null;
  confirmed: string | null;
  chain: Promise<unknown>;
};

export function createOpenSceneGuard(): OpenSceneGuard {
  return { served: null, confirmed: null, chain: Promise.resolve() };
}

/** Run `fn` after everything queued before it (a failure does not block the next one). */
function queue<T>(self: OpenSceneGuard, fn: () => Promise<T>): Promise<T> {
  const run = self.chain.catch(() => undefined).then(fn);
  self.chain = run.catch(() => undefined);
  return run;
}

/** `scene:load`: read `name` in the queue; it is served once the read resolves (not on a throw). */
export function loadOpenSceneGuard<T>(
  self: OpenSceneGuard,
  name: string,
  read: () => Promise<T>,
): Promise<T> {
  return queue(self, async () => {
    const r = await read();
    self.served = name;
    return r;
  });
}

/** `scene:remember` / `scene:open-name`: the editor's word for the open scene. */
export function rememberOpenSceneGuard(self: OpenSceneGuard, name: string): void {
  self.confirmed = name;
}

/** The protected scene names (no duplicates). */
async function openScenes(
  self: OpenSceneGuard,
  fallback: () => Promise<string>,
): Promise<string[]> {
  const names = [self.served, self.confirmed].filter((n): n is string => n !== null);
  return names.length === 0 ? [await fallback()] : [...new Set(names)];
}

/** Run a Rename / Delete in the queue with the scenes it must not touch. */
export function exclusiveOpenSceneGuard<T>(
  self: OpenSceneGuard,
  fallback: () => Promise<string>,
  fn: (open: readonly string[]) => Promise<T>,
): Promise<T> {
  return queue(self, async () => fn(await openScenes(self, fallback)));
}
