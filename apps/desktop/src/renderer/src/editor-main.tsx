// Editor window (T411): the EngineClient (linked to the output window over a MessagePort), then
// the editor page. No GPU device here.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setFunctionFiles } from './editor/functions/app-functions';
import { bootEditor } from './host/editor-boot';
import { getEngineClient } from './host/engine-client';
import { bootEditorScene } from './scene/scene-boot';
import { bootTimelineDocs } from './timeline/docs-boot';
import { bootTimelinePreview } from './timeline/preview-boot';
import { bootRecord } from './timeline/record-boot';
import { bootSelectionLink } from './selection/selection-link-boot';
import { bootSceneTab } from './scene-view/scene-tab-boot';
import { bootPlay, getPlayController, onPlayLink, preparePlayStore } from './play/play-boot';
import { runPlayController } from './play/play-controller';
import { pageMaterialEdit } from './material-editor/page';
import { bootGameTab } from './game-view/game-tab-boot';
import { startEditorDocumentCommands } from './editor-commands';

bootEditor();
// SC01: the editor owns the scene document (load, autosave, patches to the output window)
void bootEditorScene({
  api: window.api?.scene,
  client: getEngineClient(),
  // RV02: linked after the Play handshake (an adopted Play's override is the first snapshot)
  onLink: onPlayLink,
  prepare: preparePlayStore,
  // SV1: a Reload of the scene file while Play runs
  // DA2: and a quit that has values to keep
  stopPlay: (opts) => void runPlayController(getPlayController(), 'stop', opts),
});
// TB2 (decision 0029 §2): the editor owns the timeline documents (undo per file, autosave)
bootTimelineDocs();
// TB7c (0029 §5): Edit Preview on when the Timeline panel is first shown, off when it is closed
bootTimelinePreview();
// TBR3a (0031 D6 / D7 / D16): Record mode, and the selection on the link (effective values)
bootRecord();
bootSelectionLink();
// SC08: the Scene view tab's link to the output (size requests, frame port)
bootSceneTab();
// P404: the Play state machine (owned here, mirrored to the output)
bootPlay();
// P404 PIE: the Game view tab's link to the output (size requests, frame port)
bootGameTab();
// M3c: the live values of the materials (mesh rows, + Track, Record) and the material screen's store
pageMaterialEdit();
// AI02 (decision 0021 D): the document commands (scene / play / project) live as long as the page,
// so the external API's commands.list does not depend on React or on the open panels
startEditorDocumentCommands();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
// PB07 (Q130): the project's function file map is in place before the functions are built (the
// App creates the registry on its first render)
void (async () => {
  try {
    setFunctionFiles(await window.api?.sketch.functionFiles());
  } catch (e) {
    console.warn('[functions] cannot read the project function file map:', e);
  }
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
})();
