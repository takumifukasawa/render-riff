// Dev-only entry (UI01): the kit gallery instead of the editor page. Loaded by main.tsx through a
// dynamic import behind kitGalleryRequested(), so no other window ever builds it.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gallery } from './Gallery';
import { TextContextMenu } from './TextContextMenu';

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <Gallery />
    <TextContextMenu />
  </StrictMode>,
);
