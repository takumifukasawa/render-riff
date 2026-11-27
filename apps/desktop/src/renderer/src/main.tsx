// Renderer entry for both app windows (T411): `?role=output` boots the engine side (render host,
// Engine, capture, MIDI, compiler client) and draws the output; anything else is the editor
// (code, HUD, operator panel: protocol messages only). Each role is its own chunk, so the editor
// never loads the GPU code and the output never loads CodeMirror (host/window-split.test.ts).
import './index.css';
import { ROLE_TITLE, roleFromSearch } from '../../shared/app-windows';
import { logPreloadStatus } from './preload-check';

const role = roleFromSearch(location.search);
document.title = ROLE_TITLE[role];
document.documentElement.dataset['role'] = role;
logPreloadStatus();
// Module-level, called once: not inside a React effect (StrictMode would double-init).
if (role === 'output') void import('./output-main');
else void import('./editor-main');
