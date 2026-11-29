import { describe, expect, it } from 'vitest';
import { createFlowErrorStore, setFlowError, subscribeFlowError } from './flow-error';

describe('flow error store (RV01)', () => {
  it('notifies on a change only; unsubscribe stops it', () => {
    const s = createFlowErrorStore();
    let n = 0;
    const off = subscribeFlowError(s, () => n++);
    setFlowError(s, 'folder is not empty');
    setFlowError(s, 'folder is not empty');
    expect(n).toBe(1);
    expect(s.error).toBe('folder is not empty');
    setFlowError(s, null);
    off();
    setFlowError(s, 'x');
    expect(n).toBe(2);
  });
});
