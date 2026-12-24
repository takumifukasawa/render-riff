import type { AppRole } from '../shared/app-windows';
import type { PreloadApi } from '../shared/preload-api';

/**
 * The `window.api` a window of `role` gets (decision 0011 #2: the editor is protocol messages
 * only). The compiler and last-good belong to the output window; the editor's preload does not
 * even carry them. Defence in depth only: main checks the sender's window on every channel
 * (main/ipc-guard.ts), the page can claim any `?role=`.
 */
export function apiForRole(role: AppRole, full: PreloadApi): PreloadApi {
  if (role === 'output') {
    const output = { ...full };
    delete output.uiLayout; // the docking layout is the editor's (U02)
    delete output.assets; // the Assets panel's lists are the editor's (U05)
    delete output.scene; // the editor owns the authored scene (SC01, decision 0014)
    delete output.playSettings; // the editor owns the Play state (P404)
    delete output.project; // the editor owns opening / switching projects (PJ02)
    delete output.chrome; // the editor's own title bar (UI04)
    delete output.audioFiles; // CA2: the project's audio list is the editor's; the output fetches rr-audio:
    delete output.scriptTrust; // SB05: the editor shows the trust prompt
    delete output.scriptTools; // SB06: the editor's status / Open in editor
    delete output.unsaved; // MS1: the unsaved shader text is the editor's
    delete output.exportWeb; // F6-8: the editor runs the export command
    if (output.midiTargets) {
      const { get, onChanged } = output.midiTargets; // VM1: only the editor changes them
      output.midiTargets = { get, onChanged };
    }
    return output;
  }
  const editor = { ...full };
  delete editor.compiler;
  delete editor.lastGood;
  delete editor.sessionValues;
  delete editor.scripts; // SB02: project scripts load into the output window only
  delete editor.outputAudio; // CA4: the audio clock runs in the output window
  delete editor.remoteLayout; // F5-3b: the remote executor runs in the output window
  return editor;
}
