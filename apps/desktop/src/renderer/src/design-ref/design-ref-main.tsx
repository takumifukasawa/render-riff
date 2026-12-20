// Dev-only entry (UI01, grown in UI07): the design reference page instead of the editor. Loaded by
// main.tsx through a dynamic import behind kitGalleryRequested(), so no other window ever builds it.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TextContextMenu } from '../kit/TextContextMenu';
import { DesignRef } from './DesignRef';

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <DesignRef />
    <TextContextMenu />
  </StrictMode>,
);
