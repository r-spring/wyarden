// Dev-only ambient TypeScript declarations for Wyarden 3D Monitor (`jsconfig.json`).
// Never imported at runtime and never packaged into the Entomatica Add-on bundle.

interface VsCodeWebviewApi {
  postMessage(message: any): void;
  getState(): any;
  setState(state: any): void;
}

interface EntomaticaAddonBridge {
  readonly addonId: string;
  readonly panelId: string;
  readonly theme: Record<string, string>;
  post(event: string, payload?: any): void;
  emit(eventOrMsg: string | Record<string, any>, payload?: any): void;
  onMessage(fn: (message: any) => void): () => void;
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
  onThemeVars: ((vars: Record<string, string>) => void) | null;
  onThinking: ((message: any) => void) | null;
  onCallDetails: ((message: any) => void) | null;
  onSessionContent: ((message: any) => void) | null;
  onSessionOlder: ((message: any) => void) | null;
  onFileHistory: ((message: any) => void) | null;
  onSettings: ((timestamps: any, alerts?: any, remote?: any) => void) | null;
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
  entomaticaAddon?: EntomaticaAddonBridge;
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
  MonitorPageInspector: (P: any) => any;
  MonitorPageSettings: (P: any) => any;
  MonitorPageChips: (P: any) => any;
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
declare var MonitorPageFind: (P: any) => any;
declare var MonitorPageInspector: (P: any) => any;
declare var MonitorPageSettings: (P: any) => any;
declare var MonitorPageChips: (P: any) => any;
declare var Monitor3D: Record<string, any>;
declare var WyInspection: Record<string, any>;
declare var WyScenario: Record<string, any>;
declare var WyStage: Record<string, any>;
declare var WyReplay: Record<string, any>;
