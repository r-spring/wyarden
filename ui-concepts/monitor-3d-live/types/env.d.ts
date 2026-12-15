// Dev-only ambient TypeScript declarations for Wyarden 3D Monitor (`jsconfig.json`).
// Never imported at runtime and never packaged into the VSIX.

declare module 'vscode' {
  export interface Disposable {
    dispose(): any;
  }

  export interface Event<T> {
    (listener: (e: T) => any, thisArgs?: any, disposables?: Disposable[]): Disposable;
  }

  export interface CancellationToken {
    isCancellationRequested: boolean;
    onCancellationRequested: Event<any>;
  }

  export class Uri {
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;
    readonly fsPath: string;
    with(change: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri;
    toString(skipEncoding?: boolean): string;
    toJSON(): any;
    static file(path: string): Uri;
    static parse(value: string, strict?: boolean): Uri;
    static joinPath(base: Uri, ...pathSegments: string[]): Uri;
    static from(components: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri;
  }

  export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
    readonly index: number;
  }

  export interface MessageOptions {
    modal?: boolean;
    detail?: string;
  }

  export interface QuickPickItem {
    label: string;
    description?: string;
    detail?: string;
    picked?: boolean;
    alwaysShow?: boolean;
    [key: string]: any;
  }

  export interface QuickPickOptions {
    title?: string;
    placeHolder?: string;
    matchOnDescription?: boolean;
    matchOnDetail?: boolean;
    canPickMany?: boolean;
    ignoreFocusOut?: boolean;
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2
  }

  export enum ViewColumn {
    Active = -1,
    Beside = -2,
    One = 1,
    Two = 2,
    Three = 3,
    Four = 4,
    Five = 5,
    Six = 6,
    Seven = 7,
    Eight = 8,
    Nine = 9
  }

  export enum ColorThemeKind {
    Light = 1,
    Dark = 2,
    HighContrast = 3,
    HighContrastLight = 4
  }

  export enum ConfigurationTarget {
    Global = 1,
    Workspace = 2,
    WorkspaceFolder = 3
  }

  export enum TreeItemCollapsibleState {
    None = 0,
    Collapsed = 1,
    Expanded = 2
  }

  export class ThemeColor {
    readonly id: string;
    constructor(id: string);
  }

  export class ThemeIcon {
    readonly id: string;
    readonly color?: ThemeColor;
    constructor(id: string, color?: ThemeColor);
  }

  export interface Command {
    title: string;
    command: string;
    tooltip?: string;
    arguments?: any[];
  }

  export class MarkdownString {
    value: string;
    isTrusted?: boolean | { readonly enabledCommands: readonly string[] };
    supportThemeIcons?: boolean;
    supportHtml?: boolean;
    constructor(value?: string, supportThemeIcons?: boolean);
    appendText(value: string): MarkdownString;
    appendMarkdown(value: string): MarkdownString;
    appendCodeblock(value: string, language?: string): MarkdownString;
  }

  export class TreeItem {
    label?: string | { label: string; highlights?: [number, number][] };
    id?: string;
    iconPath?: string | Uri | { light: Uri; dark: Uri } | ThemeIcon;
    description?: string | boolean;
    tooltip?: string | MarkdownString;
    command?: Command;
    collapsibleState?: TreeItemCollapsibleState;
    contextValue?: string;
    constructor(label: string | { label: string }, collapsibleState?: TreeItemCollapsibleState);
  }

  export interface TreeDataProvider<T> {
    getTreeItem(element: T): TreeItem | Thenable<TreeItem>;
    getChildren(element?: T): T[] | Thenable<T[] | null | undefined>;
    onDidChangeTreeData?: Event<T | T[] | undefined | null | void>;
  }

  export interface OutputChannel extends Disposable {
    readonly name: string;
    append(value: string): void;
    appendLine(value: string): void;
    replace(value: string): void;
    clear(): void;
    show(preserveFocus?: boolean): void;
    show(column?: ViewColumn, preserveFocus?: boolean): void;
    hide(): void;
  }

  export interface StatusBarItem extends Disposable {
    readonly alignment: StatusBarAlignment;
    readonly priority?: number;
    name?: string;
    text: string;
    tooltip?: string | MarkdownString;
    color?: string | ThemeColor;
    backgroundColor?: ThemeColor;
    command?: string | Command;
    accessibilityInformation?: { label: string; role?: string };
    show(): void;
    hide(): void;
  }

  export interface WebviewOptions {
    enableScripts?: boolean;
    enableCommandUris?: boolean | readonly string[];
    localResourceRoots?: readonly Uri[];
    portMapping?: readonly { webviewPort: number; extensionHostPort: number }[];
  }

  export interface Webview {
    options: WebviewOptions;
    html: string;
    readonly cspSource: string;
    onDidReceiveMessage: Event<any>;
    postMessage(message: any): Thenable<boolean>;
    asWebviewUri(localResource: Uri): Uri;
  }

  export interface WebviewPanelOptions {
    enableFindWidget?: boolean;
    retainContextWhenHidden?: boolean;
  }

  export interface WebviewPanel extends Disposable {
    readonly viewType: string;
    title: string;
    iconPath?: Uri | { light: Uri; dark: Uri };
    readonly webview: Webview;
    readonly options: WebviewPanelOptions;
    readonly viewColumn?: ViewColumn;
    readonly active: boolean;
    readonly visible: boolean;
    onDidChangeViewState: Event<{ readonly webviewPanel: WebviewPanel }>;
    onDidDispose: Event<void>;
    reveal(viewColumn?: ViewColumn, preserveFocus?: boolean): void;
  }

  export interface WebviewPanelSerializer<T = unknown> {
    deserializeWebviewPanel(webviewPanel: WebviewPanel, state: T): Thenable<void>;
  }

  export interface TextDocumentContentProvider {
    onDidChange?: Event<Uri>;
    provideTextDocumentContent(uri: Uri, token: CancellationToken): string | Thenable<string>;
  }

  export interface WorkspaceConfiguration {
    get<T = any>(section: string): T | undefined;
    get<T>(section: string, defaultValue: T): T;
    has(section: string): boolean;
    inspect<T>(section: string): {
      key: string;
      defaultValue?: T;
      globalValue?: T;
      workspaceValue?: T;
      workspaceFolderValue?: T;
    } | undefined;
    update(section: string, value: any, configurationTarget?: ConfigurationTarget | boolean | null, overrideInLanguage?: boolean): Thenable<void>;
    readonly [key: string]: any;
  }

  export interface ConfigurationChangeEvent {
    affectsConfiguration(section: string, scope?: any): boolean;
  }

  export interface Memento {
    keys(): readonly string[];
    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: any): Thenable<void>;
  }

  export interface ExtensionContext {
    readonly subscriptions: { dispose(): any }[];
    readonly workspaceState: Memento;
    readonly globalState: Memento & { setKeysForSync(keys: readonly string[]): void };
    readonly extensionUri: Uri;
    readonly extensionPath: string;
    readonly extension?: { readonly id: string; readonly packageJSON: any };
    asAbsolutePath(relativePath: string): string;
  }

  export class TabInputWebview {
    readonly viewType: string;
    constructor(viewType: string);
  }

  export interface Tab {
    readonly input: unknown;
    readonly label: string;
    readonly isActive: boolean;
  }

  export interface TabGroup {
    readonly isActive: boolean;
    readonly viewColumn: ViewColumn;
    readonly activeTab: Tab | undefined;
    readonly tabs: readonly Tab[];
  }

  export interface Terminal {
    readonly name: string;
    readonly processId: Thenable<number | undefined>;
    readonly creationOptions: Readonly<{ cwd?: string | Uri; [key: string]: any }>;
    show(preserveFocus?: boolean): void;
  }

  export const version: string;

  export namespace env {
    export const appName: string;
    export const remoteName: string | undefined;
    export function openExternal(target: Uri): Thenable<boolean>;
  }

  export namespace commands {
    export function registerCommand(command: string, callback: (...args: any[]) => any, thisArg?: any): Disposable;
    export function executeCommand<T = unknown>(command: string, ...rest: any[]): Thenable<T>;
    export function getCommands(filterInternal?: boolean): Thenable<string[]>;
  }

  export namespace workspace {
    export const workspaceFolders: readonly WorkspaceFolder[] | undefined;
    export const workspaceFile: Uri | undefined;
    export const name: string | undefined;
    export const onDidChangeWorkspaceFolders: Event<{ readonly added: readonly WorkspaceFolder[]; readonly removed: readonly WorkspaceFolder[] }>;
    export const onDidChangeConfiguration: Event<ConfigurationChangeEvent>;
    export function getConfiguration(section?: string, scope?: any): WorkspaceConfiguration;
    export function registerTextDocumentContentProvider(scheme: string, provider: TextDocumentContentProvider): Disposable;
  }

  export namespace extensions {
    export const all: readonly { readonly id: string; readonly packageJSON: any }[];
  }

  export namespace window {
    export const activeColorTheme: { readonly kind: ColorThemeKind };
    export const terminals: readonly Terminal[];
    export const tabGroups: {
      readonly all: readonly TabGroup[];
      readonly activeTabGroup: TabGroup;
      readonly onDidChangeTabs: Event<any>;
      readonly onDidChangeTabGroups: Event<any>;
    };
    export const onDidChangeActiveColorTheme: Event<{ readonly kind: ColorThemeKind }>;
    export function createOutputChannel(name: string): OutputChannel;
    export function createStatusBarItem(alignment?: StatusBarAlignment, priority?: number): StatusBarItem;
    export function registerTreeDataProvider<T>(viewId: string, treeDataProvider: TreeDataProvider<T>): Disposable;
    export function registerWebviewPanelSerializer(viewType: string, serializer: WebviewPanelSerializer<any>): Disposable;
    export function createWebviewPanel(viewType: string, title: string, showOptions: ViewColumn | { viewColumn: ViewColumn; preserveFocus?: boolean }, options?: WebviewPanelOptions & WebviewOptions): WebviewPanel;
    export function showTextDocument(uri: Uri, options?: { preview?: boolean; viewColumn?: ViewColumn; preserveFocus?: boolean }): Thenable<any>;
    export function setStatusBarMessage(text: string, hideAfterTimeout?: number | Thenable<any>): Disposable;
    export function showQuickPick<T extends QuickPickItem>(items: readonly T[] | Thenable<readonly T[]>, options?: QuickPickOptions, token?: CancellationToken): Thenable<T | undefined>;
    export function showQuickPick(items: readonly string[] | Thenable<readonly string[]>, options?: QuickPickOptions, token?: CancellationToken): Thenable<string | undefined>;
    export function showInformationMessage<T extends string>(message: string, ...items: T[]): Thenable<T | undefined>;
    export function showInformationMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Thenable<T | undefined>;
    export function showWarningMessage<T extends string>(message: string, ...items: T[]): Thenable<T | undefined>;
    export function showWarningMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Thenable<T | undefined>;
    export function showErrorMessage<T extends string>(message: string, ...items: T[]): Thenable<T | undefined>;
    export function showErrorMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Thenable<T | undefined>;
    export function showOpenDialog(options?: {
      defaultUri?: Uri;
      openLabel?: string;
      canSelectFiles?: boolean;
      canSelectFolders?: boolean;
      canSelectMany?: boolean;
      filters?: { [name: string]: string[] };
      title?: string;
    }): Thenable<Uri[] | undefined>;
    export function showSaveDialog(options?: {
      defaultUri?: Uri;
      saveLabel?: string;
      filters?: { [name: string]: string[] };
      title?: string;
    }): Thenable<Uri | undefined>;
  }
}

interface VsCodeWebviewApi {
  postMessage(message: any): void;
  getState(): any;
  setState(state: any): void;
}

interface MonitorLayoutApi {
  readonly FLOORS: string[];
  readonly FLOOR_LEVEL: Record<string, number>;
  readonly FLOOR_OF: Record<string, string>;
  readonly FLOOR_TITLE: Record<string, string>;
  readonly FLOOR_GAP: number;
  readonly SPREAD: number;
  readonly COLUMNS_PER_ROW: number;
  readonly MAX_COLUMNS: number;
  readonly CELL: number;
  readonly PITCH: number;
  readonly ROW_PITCH: number;
  readonly SLOT_PITCH: number;
  readonly SLOTS: number;
  readonly STACK_SLOT: number;
  readonly AGENT_SLOT: number;
  readonly DOCK: number;
  floorY(floor: string, spread?: number): number;
  columnOrigin(col: number, model?: any): number[];
  slotOffset(slot: number): number[];
  position(place: { col: number; floor: string; slot: number }, spread?: number, model?: any, origin?: number[]): number[];
  tile(col: number, floor: string, spread?: number, model?: any): number[][];
  floorsOf(col: number): string[];
  slotsFor(cls: string): number[];
  bounds(cols?: number[], spread?: number, withDock?: boolean, model?: any): { min: number[]; max: number[] };
}

interface MonitorModelInstance {
  nodes: Map<string, any>;
  cells: Map<string, { col: number; floor: string; slots: Array<string | null>; folded: string[]; dropped: number }>;
  columns: Array<string | null>;
  sessions: Map<string, any>;
  overflow: Map<string, any>;
  links: Map<string, any>;
  arcs: Map<string, any>;
  writers: Map<string, Map<string, string>>;
  closed: any[];
  changed: Set<string>;
  structure: boolean;
  rev: number;
  now: number;
  counts: { events: number; rejected: number };
  leftOut: { events: number; arcs: number; calls?: number };
  cell(col: number, floor: string): { col: number; floor: string; slots: Array<string | null>; folded: string[]; dropped: number };
  stackId(col: number, floor: string): string;
  apply(e: any): void;
  drop(key: string): boolean;
  tidy(): void;
  columnsInUse(): number[];
  standing(): any[];
  positions(spread?: number): Map<string, number[]>;
  classCounts(): Record<string, number>;
  foldedIn(stack: any): any[];
  takeChanges(): { ids: Set<string>; structure: boolean };
  takeClosed(): any[];
  serialize(): string;
}

interface MonitorModelApi {
  Model: new () => MonitorModelInstance;
  create(): MonitorModelInstance;
  load(text: string): MonitorModelInstance;
  validate(e: any): void;
  groupOf(e: any): Record<string, any>;
  readonly VERSION: number;
  readonly EVENTS: string[];
  readonly AGENT_KINDS: string[];
  readonly CLASSES: string[];
  readonly CLASS_NAME: Record<string, string>;
  readonly RESOURCE_KINDS: string[];
  readonly TOUCH_KINDS: string[];
  readonly OPS: string[];
  readonly WHYS: string[];
  readonly OUTCOMES: string[];
  readonly STATES: Record<string, { name: string; shape: string; rank: number }>;
  readonly HISTORY: number;
  readonly MEMBER_CAP: number;
  readonly PORT_CAP: number;
  readonly STACK_CAP: number;
  readonly ARC_CAP: number;
  readonly STALE_MS: number;
  readonly TITLE_MAX: number;
  readonly COUNTS: string[];
}

interface MonitorTimeSettings {
  style: string;
  clock: string;
  seconds: boolean;
  timeZone: string;
}

interface MonitorNavApi {
  order(model: any): string[];
  move(model: any, id: string, key: string, memo?: any): string;
  line(n: any, model?: any): string;
  find(model: any, query: string, max?: number): Array<{ id: string; node: string; text: string }>;
  describe(n: any, model: any, expanded?: boolean): Record<string, any>;
  clock(t: number): string;
  opens(n: any): boolean;
  act(n: any, model?: any): { action: string; class: string; id: string } | null;
  sourceOf(n: any): string;
  contextOf(n: any): string;
  providerName(kind: string): string;
  providerOf(n: any, model?: any): string;
  agentName(n: any): string;
  readonly TIME_CHOICES: Record<string, readonly any[]>;
  readonly TIME_DEFAULTS: MonitorTimeSettings;
  timeSettings(value?: any): MonitorTimeSettings;
  validTime(t: any): boolean;
  span(ms: number): string;
  ago(ms: number): string;
  when(at: number, s: MonitorTimeSettings, now: number, options?: { live?: string; end?: number; ms?: number; prefix?: string }): string;
  fullTime(t: number, s: MonitorTimeSettings): string;
}

interface MonitorHostFeedInstance {
  onSnapshot: ((state: string, scope: string, record: any) => void) | null;
  onDrop: ((key: string, why: any, scope: string) => void) | null;
  onWorkspaces: ((message: any) => void) | null;
  onHub: ((message: any) => void) | null;
  onKind: ((kind: 'dark' | 'light') => void) | null;
  onThemes: ((setting: any) => void) | null;
  onThinking: ((message: any) => void) | null;
  onCallDetails: ((message: any) => void) | null;
  onSessionContent: ((message: any) => void) | null;
  onSessionOlder: ((message: any) => void) | null;
  onFileHistory: ((message: any) => void) | null;
  onSettings: ((timestamps: any, alerts?: any) => void) | null;
  errors: number;
  lastError: string;
  received: number;
  ignored: number;
  subscribe(onEvent: (event: any, scope: string) => void): () => void;
  post(message: Record<string, any>): void;
  start(): void;
  close(): void;
  handle(m: any): void;
}

interface MonitorHostFeedApi {
  create(api: { postMessage: (message: any) => any }, options?: { window?: any }): MonitorHostFeedInstance;
  readonly VERSION: number;
}

interface Window {
  acquireVsCodeApi(): VsCodeWebviewApi;
  MonitorLayout: MonitorLayoutApi;
  MonitorModel: MonitorModelApi;
  MonitorNav: MonitorNavApi;
  MonitorHostFeed: MonitorHostFeedApi;
  MonitorFeed: Record<string, any>;
  MonitorEngine: Record<string, any>;
  MonitorEngineGeometry: Record<string, any>;
  MonitorEngineBackdrop: Record<string, any>;
  MonitorEngineNodes: Record<string, any>;
  MonitorEngineSpace: Record<string, any>;
  MonitorEngineCamera: Record<string, any>;
  MonitorEngineDraw: Record<string, any>;
  MonitorEngineDrawRest: Record<string, any>;
  MonitorEngineInput: Record<string, any>;
  MonitorLooks: Record<string, any>;
  MonitorLookRegistry: Record<string, any>;
  MonitorThemes: Record<string, any>;
  MonitorPageFind: (P: any) => any;
  MonitorPageInspector: MonitorPageInspectorApi;
  MonitorPageSettings: (P: any) => any;
  MonitorPageChips: MonitorPageChipsApi;
  Monitor3D: Record<string, any>;
  WyInspection: Record<string, any>;
  WyScenario: Record<string, any>;
  WyStage: Record<string, any>;
  WyReplay: Record<string, any>;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

declare var MonitorLayout: MonitorLayoutApi;
declare var MonitorModel: MonitorModelApi;
declare var MonitorNav: MonitorNavApi;
declare var MonitorHostFeed: MonitorHostFeedApi;
declare var MonitorFeed: Record<string, any>;
declare var MonitorEngine: Record<string, any>;
declare var MonitorEngineGeometry: Record<string, any>;
declare var MonitorEngineBackdrop: Record<string, any>;
declare var MonitorEngineNodes: Record<string, any>;
declare var MonitorEngineSpace: Record<string, any>;
declare var MonitorEngineCamera: Record<string, any>;
declare var MonitorEngineDraw: Record<string, any>;
declare var MonitorEngineDrawRest: Record<string, any>;
declare var MonitorEngineInput: Record<string, any>;
declare var MonitorLooks: Record<string, any>;
declare var MonitorLookRegistry: Record<string, any>;
declare var MonitorThemes: Record<string, any>;
interface MonitorPageInspectorApi {
  (P: any): any;
  summarizeSession: (...args: any[]) => any;
  clashTimeline: (...args: any[]) => any;
}

interface MonitorPageChipsApi {
  (P: any): any;
  filterModel: (...args: any[]) => any;
  groupFileDrawers: (...args: any[]) => any;
  DRAWER_TRIGGER: number;
  HOT_FILES: number;
  normalizeFilters: (...args: any[]) => any;
  normalizePinned: (...args: any[]) => any;
  activeFilterCount: (...args: any[]) => any;
  VALID_PROVIDERS: readonly string[];
}

declare var MonitorPageFind: (P: any) => any;
declare var MonitorPageInspector: MonitorPageInspectorApi;
declare var MonitorPageSettings: (P: any) => any;
declare var MonitorPageChips: MonitorPageChipsApi;
declare var Monitor3D: Record<string, any>;
declare var WyInspection: Record<string, any>;
declare var WyScenario: Record<string, any>;
declare var WyStage: Record<string, any>;
declare var WyReplay: Record<string, any>;
