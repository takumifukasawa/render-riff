// @vitest-environment jsdom
// K4: the kit Button / IconButton are vernia-ui's Button / IconButton inside.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Button, IconButton } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (n: ReactNode) => act(() => root.render(n));
const btn = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;

describe('kit Button (K4)', () => {
  it('is a vernia-ui button: vn-btn class, type=button, vernia variants as data-variant', () => {
    render(
      <>
        <Button data-testid="d">A</Button>
        <Button data-testid="p" variant="primary">
          B
        </Button>
        <Button data-testid="l" variant="link">
          C
        </Button>
      </>,
    );
    expect(btn('d').className).toContain('vn-btn');
    expect(btn('d').className).toContain('rr-btn');
    expect(btn('d').type).toBe('button');
    expect(btn('d').dataset.variant).toBe('default');
    expect(btn('p').dataset.variant).toBe('primary');
    expect(btn('l').dataset.variant).toBe('link');
  });

  it('ok / warn / caption / card are kit classes over the default variant', () => {
    render(
      <>
        {(['ok', 'warn', 'caption', 'card'] as const).map((v) => (
          <Button key={v} variant={v} data-testid={v}>
            x
          </Button>
        ))}
      </>,
    );
    for (const v of ['ok', 'warn', 'caption', 'card']) {
      expect(btn(v).dataset.variant).toBe('default');
      expect(btn(v).className).toContain(`rr-btn-${v}`);
    }
  });

  it('tip is the kit Tooltip (data-tip), not the native title', () => {
    render(
      <>
        <Button data-testid="t" tip="Hello">
          A
        </Button>
        <IconButton data-testid="i" label="Refresh">
          +
        </IconButton>
      </>,
    );
    expect(btn('t').dataset.tip).toBe('Hello');
    expect(btn('t').hasAttribute('title')).toBe(false);
    expect(btn('i').dataset.tip).toBe('Refresh');
    expect(btn('i').getAttribute('aria-label')).toBe('Refresh');
    expect(btn('i').hasAttribute('title')).toBe(false);
    expect(btn('i').className).toContain('vn-icon-btn');
  });
});
