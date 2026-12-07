import { describe, expect, it } from 'vitest';
import type {
  ScriptTrustAnswer,
  ScriptTrustApi,
  ScriptTrustAsk,
} from '../../../shared/script-safety';
import {
  answerScriptTrust,
  connectScriptTrustPrompt,
  createScriptTrustPrompt,
} from './script-trust-prompt';

const connected = (api: ScriptTrustApi) => {
  const store = createScriptTrustPrompt(api);
  connectScriptTrustPrompt(store);
  return { store };
};

const ask = (id: number): ScriptTrustAsk => ({
  id,
  project: 'p',
  root: '/x/p',
  files: 2,
  powers: ['a'],
});

function fakeApi(pending: ScriptTrustAsk | null = null) {
  let onAsk: (a: ScriptTrustAsk) => void = () => {};
  let onSettled: (id: number) => void = () => {};
  const answers: ScriptTrustAnswer[] = [];
  const api: ScriptTrustApi = {
    pending: () => Promise.resolve(pending),
    onAsk: (cb) => {
      onAsk = cb;
      return () => {};
    },
    onSettled: (cb) => {
      onSettled = cb;
      return () => {};
    },
    answer: (a) => {
      answers.push(a);
      return Promise.resolve();
    },
  };
  return {
    api,
    answers,
    ask: (a: ScriptTrustAsk) => onAsk(a),
    settle: (id: number) => onSettled(id),
  };
}

describe('script trust prompt (SB05)', () => {
  it('shows an ask that was pending before the page loaded', async () => {
    const f = fakeApi(ask(4));
    const { store } = connected(f.api);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.ask?.id).toBe(4);
  });

  it('allow / deny are remembered, dismiss is not; the ask closes', async () => {
    const f = fakeApi();
    const { store } = connected(f.api);
    f.ask(ask(1));
    expect(store.ask?.id).toBe(1);
    await answerScriptTrust(store, 'allow');
    expect(store.ask).toBeNull();
    f.ask(ask(2));
    await answerScriptTrust(store, 'deny');
    f.ask(ask(3));
    await answerScriptTrust(store, 'dismiss');
    expect(f.answers).toEqual([
      { id: 1, allow: true, remember: true },
      { id: 2, allow: false, remember: true },
      { id: 3, allow: false, remember: false },
    ]);
  });

  it('an ask answered elsewhere closes', () => {
    const f = fakeApi();
    const { store } = connected(f.api);
    f.ask(ask(5));
    f.settle(4);
    expect(store.ask?.id).toBe(5);
    f.settle(5);
    expect(store.ask).toBeNull();
  });
});
