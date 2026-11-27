// Editor window (T411): the EngineClient (linked to the output window over a MessagePort), then
// the editor page. No GPU device here.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { bootEditor } from './host/editor-boot';

bootEditor();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
