// The OUTPUT window's page (T411, decision 0011 #2): only what people see. The stage-1 canvas,
// the stage-3 canvas while that view is open, and the capture debug view (a dev view) while it
// is toggled on. No editor, no HUD text. Its state comes from the engine side over this page's
// in-process client (host/output-boot.ts). Panic keys work here too, in case a human focuses it;
// the editor forwards the same keys as protocol messages, so the output never needs focus.
// T423: Cmd/Ctrl+Shift+F toggles borderless fullscreen; a drag strip shows while windowed.
import { CaptureDebugPanel } from './capture/view/CaptureDebugView';
import { useKeymap } from './commands/window-commands';
import { useDebugViewToggle } from './capture/view/shortcut';
import { EngineCanvas } from './engine/EngineView';
import { Stage3Output } from './stage3/Stage3Output';
import { useStage3Toggle } from './stage3/stage3-shell';
import { usePanicKeys } from './ui/FailureControl';
import { useOutputPlayCommands } from './play/play-commands';
import { TextContextMenu } from './kit';
import { OutputDragStrip, useFullscreenKey, usePlacementState } from './ui/OutputChrome';

export function OutputApp() {
  useKeymap('output');
  usePanicKeys();
  useOutputPlayCommands(); // P404 (+ C403 Restart): the keys work with the output focused too
  useFullscreenKey();
  const placement = usePlacementState();
  const [stage3Open] = useStage3Toggle();
  const [debugOpen] = useDebugViewToggle();
  return (
    <main className="relative h-screen w-screen overflow-hidden bg-vj-viewport" data-slot="output">
      <EngineCanvas />
      <OutputDragStrip state={placement} />
      <Stage3Output open={stage3Open} />
      {debugOpen ? (
        <div className="absolute inset-x-0 bottom-0 z-30 max-h-[70%] overflow-auto">
          <CaptureDebugPanel open />
        </div>
      ) : null}
      <TextContextMenu />
    </main>
  );
}
