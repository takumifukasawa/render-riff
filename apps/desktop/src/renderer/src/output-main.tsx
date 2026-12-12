// Output window (T411): boot the engine side before React renders, then the output page.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { OutputApp } from './OutputApp';
import { initWebGPUSmoke } from './smoke';
import { runCompilerSmoke } from './compiler-client';
import { bootOutput } from './host/output-boot';
import { getWindowCommands } from './commands/window-commands';
import { registerTimelineCommands } from './commands/timeline-commands';
import { registerOutputPlayCommands } from './play/play-commands';

void initWebGPUSmoke();
void runCompilerSmoke();
bootOutput();
// P404 (+ C403 Restart): the keys work with the output focused too. AI02: window level (the
// external API lists them whatever React has mounted)
registerOutputPlayCommands(getWindowCommands());
registerTimelineCommands(getWindowCommands()); // TL10
// Build-time switches. The hook and self-test modules are only reachable through dynamic imports
// behind these constants, so a production build (flags unset) contains no `__renderRiffTest`.
const SELFTEST = import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
const TEST_HOOKS = import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' || SELFTEST;
if (TEST_HOOKS)
  void import('./live/output-test-hooks').then(async ({ installOutputTestHooks }) => {
    const hook = installOutputTestHooks();
    if (!SELFTEST || !hook) return;
    // the self-test drives the stage-1 apply from the default sketch text (output side only)
    const base = await window.api?.sketch.load('default');
    if (base === undefined) return;
    const { runSelftest } = await import('./live/dev-selftest');
    void runSelftest(hook, base);
  });

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <OutputApp />
  </StrictMode>,
);
