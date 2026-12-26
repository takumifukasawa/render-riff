/** IPC channel names shared by main, preload and renderer. */
export const CHANNELS = {
  compile: 'compiler:compile',
  compileRestart: 'compiler:restart',
  sketchLoad: 'sketch:load',
  sketchSave: 'sketch:save',
  /** G5P4: write a sketch file only if it still has the text the caller read. */
  sketchReplace: 'sketch:replace',
  /** PB07: both windows, the project's function file map (project.json). */
  sketchFunctionFiles: 'sketch:function-files',
  sketchExternalChange: 'sketch:external-change',
  /** G5P3a: both windows, watch a whole project folder (answers its files) / stop / one change. */
  sketchWatchFolder: 'sketch:watch-folder',
  sketchUnwatchFolder: 'sketch:unwatch-folder',
  sketchFolderChange: 'sketch:folder-change',
  /** G1c: both windows, the file names of a sketch folder. */
  sketchList: 'sketch:list',
  /** Last-good persistence (T410): load / save `<userData>/last-good.json`. */
  lastGoodLoad: 'last-good:load',
  lastGoodSave: 'last-good:save',
  /** Live param values of the running app session (P403): load / save in main's memory. */
  sessionValuesLoad: 'session-values:load',
  sessionValuesSave: 'session-values:save',
  captureList: 'capture:list',
  captureConnect: 'capture:connect',
  captureDisconnect: 'capture:disconnect',
  captureConfigure: 'capture:configure',
  captureRecordStart: 'capture:record-start',
  captureRecordStop: 'capture:record-stop',
  captureRecordings: 'capture:recordings',
  capturePlay: 'capture:play',
  capturePlayStop: 'capture:play-stop',
  capturePlayPause: 'capture:play-pause',
  capturePlayLoop: 'capture:play-loop',
  capturePlaySeek: 'capture:play-seek',
  /** main -> renderer: CaptureStatus. */
  captureStatus: 'capture:status',
  /** main -> preload: a MessagePort carrying frames from the capture utility. */
  capturePort: 'capture:port',
  /** preload -> main: the page released its frame port and wants a new one. */
  /** main -> renderer: the View > Stage 3 camera view menu item was chosen. */
  menuStage3Toggle: 'menu:stage3-toggle',
  /** main -> editor (U07): Window > Panels > <panel> was chosen; payload = the panel id. */
  menuShowPanel: 'menu:show-panel',
  captureRequestPort: 'capture:request-port',
  /** main -> preload (both app windows): one end of the editor <-> output MessageChannelMain (T411). */
  enginePort: 'engine:port',
  /** main -> editor: the output window went away (closed / crashed / reloading): no link until the next port. */
  engineLinkDown: 'engine:link-down',
  /** Output window placement (T412): editor -> main `get` / `set` (invoke), main -> editor `changed`. */
  placementGet: 'placement:get',
  placementSet: 'placement:set',
  placementChanged: 'placement:changed',
  /** T423: output page key / editor button -> main: toggle the manual borderless fullscreen. */
  placementToggleFullscreen: 'placement:toggle-fullscreen',
  /**
   * P404: editor -> main, show the output window (Play Standalone; placed as chosen) / hide it
   * (it keeps rendering: the output page owns the GPU and streams the Game view tab). Editor only.
   */
  outputShow: 'output:show',
  outputHide: 'output:hide',
  /**
   * P404: editor -> main, the Play settings (`<userData>/play-settings.json`). Set: editor only;
   * get: both (CA4: the output reads `avOffsetMs`).
   */
  playSettingsGet: 'play-settings:get',
  playSettingsSet: 'play-settings:set',
  /** CA4: main -> output, the Play settings changed (`avOffsetMs`). */
  playSettingsChanged: 'play-settings:changed',
  /** U02: editor -> main, the docking layout state (`<userData>/ui-layout.json`). Editor only. */
  uiLayoutLoad: 'ui-layout:load',
  uiLayoutSave: 'ui-layout:save',
  /**
   * MD1: main asks the editor page (`editor:ask`, an EditorAsk) and the page answers
   * (`editor:answer`, its EditorAnswer): shared/editor-ask.ts. Editor only.
   */
  editorAsk: 'editor:ask',
  editorAnswer: 'editor:answer',
  /** U05: editor -> main, the `.cube` LUTs under the sketches root (Assets panel). Editor only. */
  /** PJ03: editor -> main, the project folder's tree (Project panel). Read-only. Editor only. */
  projectListTree: 'project:list-tree',
  /** UI06: the project's code overlay look (project.json settings.look), read / write. Editor only. */
  projectLookGet: 'project:look-get',
  projectLookSet: 'project:look-set',
  /**
   * SC01 (decision 0014): editor -> main, `<sketch folder>/scenes/<name>.scene.json` (the editor
   * owns the authored scene; the output only gets it over the port). Editor only.
   */
  sceneLoad: 'scene:load',
  sceneSave: 'scene:save',
  /**
   * PB03 (decision 0016): editor -> main, the project's scenes (`scene:list`), the scene it opens
   * on (`scene:open-name`, remembered per project in userData), recording the open scene
   * (`scene:remember`) and New Scene (`scene:create`). Editor only.
   */
  sceneList: 'scene:list',
  /** TL07 (decision 0028): `timelines/*.timeline.json`; main -> both windows push, either window pulls. */
  timelineSnapshot: 'timeline:snapshot',
  timelineGet: 'timeline:get',
  /** TB2 (decision 0029 §2): editor only; main writes atomically and suppresses its own echo. */
  timelineSave: 'timeline:save',
  timelineCreate: 'timeline:create',
  /**
   * CA2 (decision 0037 §2.1): the project's `audio/` folder. `audio:get` pulls the list (editor;
   * CA4: and the output, for the files' mtimes), main pushes `audio:snapshot` on every change to
   * both, `audio:import` copies OS files in (editor only).
   * (The bytes go over the `rr-audio:` scheme, not IPC.)
   */
  audioGet: 'audio:get',
  audioSnapshot: 'audio:snapshot',
  audioImport: 'audio:import',
  /** M4T: the images of `textures/` (main/texture-ipc.ts): list + watch, push, the bytes of one. */
  texturesGet: 'textures:get',
  texturesSnapshot: 'textures:snapshot',
  texturesRead: 'textures:read',
  /** M4U: copies files of the OS into `textures/` (editor only). */
  texturesImport: 'textures:import',
  sceneOpenName: 'scene:open-name',
  sceneRemember: 'scene:remember',
  sceneCreate: 'scene:create',
  /** PJ02 (decision 0016): editor -> main, which project is open / switching. Editor only. */
  projectInfo: 'project:info',
  projectRecent: 'project:recent',
  projectChoose: 'project:choose',
  projectSwitch: 'project:switch',
  projectClearRecent: 'project:clear-recent',
  projectRemoveRecent: 'project:remove-recent',
  projectChooseImport: 'project:choose-import',
  /**
   * UI04 (decision 0017): the in-app folder browser. `project:browse-list` lists the sub-folders of
   * one folder, `project:browse-create` makes a folder, `project:choose-confirm` checks and records
   * the folder chosen for Open / New Project (what `project:switch` then accepts). Editor only.
   */
  projectBrowseList: 'project:browse-list',
  projectBrowseCreate: 'project:browse-create',
  projectChooseConfirm: 'project:choose-confirm',
  /** RV01: main -> editor, the recent list changed (File menu Remove Missing / Clear Recent, ...). */
  projectRecentChanged: 'project:recent-changed',
  /**
   * PB02 (decision 0016 Q124): editor -> main, the Project panel's file operations (main writes,
   * every path through projectPath + the realpath guard; main/project-files.ts). Editor only.
   */
  projectFilesNewFolder: 'project:files-new-folder',
  projectFilesNewShader: 'project:files-new-shader',
  projectFilesRename: 'project:files-rename',
  projectFilesTrash: 'project:files-trash',
  projectFilesReveal: 'project:files-reveal',
  projectFilesCopyPath: 'project:files-copy-path',
  /** PF01: who uses a file, over every saved scene of the project (read-only). */
  projectFilesReferences: 'project:files-references',
  /**
   * UI04 (decision 0017): the editor's designed window chrome on Windows / Linux (frameless window).
   * editor -> main: minimise / toggle maximise / close the editor window, ask whether it is
   * maximised, get the application menu as data, run one of its items by path. main -> editor:
   * the maximised state changed. Editor only.
   */
  chromeMinimize: 'chrome:minimize',
  chromeToggleMaximize: 'chrome:toggle-maximize',
  chromeClose: 'chrome:close',
  chromeIsMaximized: 'chrome:is-maximized',
  chromeMenuModel: 'chrome:menu-model',
  chromeMenuRun: 'chrome:menu-run',
  chromeMaximizedChanged: 'chrome:maximized-changed',
  /** PJ02: main -> editor, File > New Project / Open Project / Open Recent was chosen. */
  menuProject: 'menu:project',
  /**
   * F6-8: editor -> main, File > Export Web Player... / command `export.webPlayer`. The folder is
   * chosen in the editor's own folder browser (UI04): `export:choose` says where it starts,
   * `export:choose-confirm` checks the picked folder and records it, `export:run` writes the
   * export from what the editor gathered into the folder main recorded (a page never names it).
   */
  exportChoose: 'export:choose',
  exportChooseConfirm: 'export:choose-confirm',
  exportRun: 'export:run',
  /**
   * AI01 (decision 0021 A1): the external API's calls routed to a window. main -> window
   * `api:call` (an ApiCall), window -> main `api:reply` (its ApiReply) and `api:ready` (the page
   * registered its handlers: calls go through until it reloads / closes). Both windows.
   */
  apiCall: 'api:call',
  apiReply: 'api:reply',
  apiReady: 'api:ready',
  /**
   * SB02 (decision 0022 E): the project scripts loader. output -> main `scripts:begin` (invoke):
   * a new generation of `<project>/scripts/**` (main lists, strips and rewrites every file; served
   * over `rr-script:`). main -> output `scripts:changed`: a file under scripts/ changed. Output only.
   */
  scriptsBegin: 'scripts:begin',
  /**
   * SC04: output -> main (invoke): the project's `settings.modules` (project.json) as written, read
   * fresh from the file before each script load (`undefined`: none / unusable). Output only.
   */
  scriptsModuleConfig: 'scripts:module-config',
  /**
   * Decision 0042 §5: the modules that are not active (project.json `settings.modules`, main's
   * module gate). editor -> main `modules:inactive` (invoke: now); main -> editor
   * `modules:inactive-changed` (push, on a change). Editor only.
   */
  modulesInactive: 'modules:inactive',
  modulesInactiveChanged: 'modules:inactive-changed',
  /** F5-6: the module list as project.json has it / switch a plugin (editor only). */
  modulesList: 'modules:list',
  modulesSet: 'modules:set',
  scriptsChanged: 'scripts:changed',
  /**
   * SB05: output -> main `scripts:heartbeat` (send, every second: `{live}`, main's watchdog).
   * The trust prompt: main -> editor `scripts:trust-ask` (show it) / `scripts:trust-settled` (an
   * answer arrived: hide it); editor -> main `scripts:trust-pending` (invoke: the prompt waiting
   * now) / `scripts:trust-answer` (invoke). Editor only, except the heartbeat.
   */
  scriptsHeartbeat: 'scripts:heartbeat',
  scriptsTrustAsk: 'scripts:trust-ask',
  scriptsTrustSettled: 'scripts:trust-settled',
  scriptsTrustPending: 'scripts:trust-pending',
  scriptsTrustAnswer: 'scripts:trust-answer',
  /**
   * SB06: editor -> main (invoke): `scripts:status` (trust / gate / has scripts, for
   * `scripts.status`) and `scripts:open` ({file}: open a project script in the default app).
   */
  scriptsStatus: 'scripts:status',
  scriptsOpen: 'scripts:open',
  /**
   * F5-3b: the iPhone remote layout (`remote.json`, main/remote-layout-file.ts). output -> main
   * `remote-layout:get` (invoke: now); main -> output `remote-layout:changed` (push, on a change).
   * Output only (the remote executor runs there).
   */
  remoteLayoutGet: 'remote-layout:get',
  remoteLayoutChanged: 'remote-layout:changed',
  /**
   * VM1: the project's MIDI slot -> param assignments (project.json `settings.midi.targets`,
   * shared/project-midi.ts). Both windows `project:midi-targets-get` (invoke: now) and
   * `project:midi-targets-changed` (push); editor -> main `project:midi-targets-set` (one slot).
   */
  midiTargetsGet: 'project:midi-targets-get',
  midiTargetsSet: 'project:midi-targets-set',
  midiTargetsChanged: 'project:midi-targets-changed',
} as const;
