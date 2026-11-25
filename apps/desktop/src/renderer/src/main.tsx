import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { initWebGPUSmoke } from './smoke';

// Module-level, called once: not inside a React effect (StrictMode would double-init).
void initWebGPUSmoke();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
