// What the page's scripts get from outside them: Effect (effect.js), Android, and the
// libraries in vendor/. The scripts themselves share one global scope.
import type * as effect from 'effect';

declare global {
  const Effect: typeof effect.Effect;
  namespace Effect {
    type Effect<A, E = never, R = never> = effect.Effect.Effect<A, E, R>;
  }
  const Data: typeof effect.Data;

  /** MainActivity.Native, as device.js hands it to the page. */
  interface DeviceBridge {
    send(line: string): void;
    copy(text: string): void;
    openUrl?(url: string): void;
    html(name: string, body: string): void;
    diagram(source: string, dark: boolean): void;
    render(title: string, html: string, theme: string): void;
    appearance(): string;
    systemDark(): boolean;
    setAppearance?(mode: string): void;
    dictate?(epoch: number): void;
    speechModels?(): string;
    downloadSpeech?(model: string): void;
    cancelSpeechDownload?(): void;
    deleteSpeech?(model: string): void;
    startDictation?(id: number, model: string, language: string): void;
    stopDictation?(): void;
    discardDictation?(): void;
    terminalInput(on: boolean): void;
    pickImage(epoch: number): void;
    paste(epoch: number): void;
    embedded(): boolean;
    runtime(): string;
    setRuntime(mode: string): void;
    provider(): string;
    importZip(id: string, name: string): void;
    exportZip(cwd: string): void;
    manageProvider(id: string): void;
    providerAction(id: string, action: string, item: string, value: string): void;
    keepAwake(): boolean;
    setKeepAwake(on: boolean): void;
    diagnostics(): void;
    routines?(): string;
    routineTimes(id: string, type: string, spec: string): string;
    saveRoutine(routine: string): string;
    pauseRoutine(id: string, paused: boolean): string;
    deleteRoutine(id: string): void;
    runRoutine(id: string): void;
    connect(): void;
    disconnect(): void;
    notifications(): void;
    widgets?(state: string): void;
    widgetsShowUsage?(): boolean;
    widgetTap?(): string | undefined;
    customWidgets?(): string;
    addWidget?(name: string): void;
    deleteWidget?(name: string): void;
    updateState?(): string;
    downloadUpdate?(url: string, sha: string, bytes: number, quiet: boolean): void;
    installUpdate?(): void;
    keyboard?(): void;
    sharedImage?(epoch: number): void;
    termuxState(): string;
    allowTermux(): void;
    setupTermux(): void;
    termuxSignIn(agent: string): void;
    termux(): void;
    settings(): void;
  }
  // A `var`, so that device.js can set it on globalThis.
  var Device: DeviceBridge;
  /** Android's own interface, which only the first caller can use. */
  var Native: {claim(): string; names(key: string): string; call(key: string, name: string, args: string): string};

  const SonicWords: {html(body: string, streaming?: boolean): string};
  /** Only diagram.html loads it. */
  const mermaid: {initialize(config: object): void; render(id: string, source: string): Promise<{svg: string}>};

  /** One token of highlighted code. */
  interface CodeToken {content: string; color?: string; fontStyle?: number}

  // Only what typed scripts use of each library is described.
  interface Vendors {
    SonicDiffs: {tokens?(text: string, language: string): CodeToken[][] | undefined; prepare?(): Promise<void>; [name: string]: any};
    GhosttyWeb: {init(): Promise<void>; [name: string]: any};
  }
  interface Window extends Partial<Vendors> {}
}
