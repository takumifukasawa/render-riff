// Editor window (T411): the EngineClient (linked to the output window over a MessagePort), then
// the editor page. No GPU device here.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { bootEditor, onEngineLink } from './host/editor-boot';
import { getEngineClient } from './host/engine-client';
import { bootEditorScene } from './scene/scene-boot';

bootEditor();
// SC01: the editor owns the scene document (load, autosave, patches to the output window)
void bootEditorScene({ api: window.api?.scene, client: getEngineClient(), onLink: onEngineLink });

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
