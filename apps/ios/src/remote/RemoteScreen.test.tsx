import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RemoteScreen } from './RemoteScreen';

describe('RemoteScreen', () => {
  it('renders the disconnected state and disables transport (server render, no bridge)', () => {
    const html = renderToString(
      <RemoteScreen connected={false} onClose={() => undefined} bridge={null} />,
    );
    expect(html).toContain('data-mode="disconnected"');
    expect(html).toMatch(/data-testid="act-play"[^>]*disabled|disabled[^>]*data-testid="act-play"/);
    expect(html).toContain('data-testid="remote-lock"');
  });
});
