/**
 * SB05 (decision 0022 E): the editor's side of the scripts' trust prompt. Main asks (the first time
 * a project's scripts would load on this machine, or File > Run Project Scripts); this store holds
 * the ask to show (`ScriptTrustPrompt.tsx` draws it) and sends the answer. An editor page that
 * loads after the ask finds it with `pending()`. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { ScriptTrustApi, ScriptTrustAsk } from '../../../shared/script-safety';

export type ScriptTrustPromptStore = {
  readonly api: ScriptTrustApi;
  ask: ScriptTrustAsk | null;
  listeners: Set<() => void>;
};

function notify(s: ScriptTrustPromptStore): void {
  for (const cb of [...s.listeners]) cb();
}

function show(s: ScriptTrustPromptStore, ask: ScriptTrustAsk | null): void {
  if (s.ask?.id === ask?.id) return;
  s.ask = ask;
  notify(s);
}

export function createScriptTrustPrompt(api: ScriptTrustApi): ScriptTrustPromptStore {
  return { api, ask: null, listeners: new Set() };
}

/** Listens to main (and asks for a prompt already waiting); returns the stop. */
export function connectScriptTrustPrompt(store: ScriptTrustPromptStore): () => void {
  const { api } = store;
  let live = true;
  const offAsk = api.onAsk((ask) => show(store, ask));
  const offSettled = api.onSettled((id) => {
    if (store.ask?.id === id) show(store, null);
  });
  void api.pending().then(
    (ask) => {
      if (live && ask && !store.ask) show(store, ask);
    },
    () => {},
  );
  return () => {
    live = false;
    offAsk();
    offSettled();
  };
}

/**
 * The answer to the shown ask: `allow` / `deny` are remembered on this machine; `dismiss` (Escape,
 * the backdrop) does not run them this session and asks again next time.
 */
export function answerScriptTrust(
  s: ScriptTrustPromptStore,
  answer: 'allow' | 'deny' | 'dismiss',
): Promise<void> {
  const ask = s.ask;
  if (!ask) return Promise.resolve();
  show(s, null);
  return s.api.answer({ id: ask.id, allow: answer === 'allow', remember: answer !== 'dismiss' });
}

export function useScriptTrustAsk(s: ScriptTrustPromptStore | null): ScriptTrustAsk | null {
  return useSyncExternalStore(
    (cb) => {
      if (!s) return () => {};
      s.listeners.add(cb);
      return () => void s.listeners.delete(cb);
    },
    () => s?.ask ?? null,
  );
}
