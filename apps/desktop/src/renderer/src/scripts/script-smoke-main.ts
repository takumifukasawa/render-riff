// PK1: the output page's entry in smoke mode (`?smoke=script`, main.tsx): no engine, no React;
// load the project's scripts once over `rr-script:` and print the line main waits for.
import { moduleRegistry } from '@render-riff/scene';
import { createScriptLoader } from './script-loader';
import { runOutputScriptSmoke } from './script-smoke';

const api = window.api?.scripts;
if (!api) console.log('[smoke-output] failed(no preload scripts API in the output window)');
else
  void runOutputScriptSmoke(createScriptLoader({ api, registry: moduleRegistry }), (l) =>
    console.log(l),
  );
