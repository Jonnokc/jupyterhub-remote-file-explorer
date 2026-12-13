/**
 * A small stand-in for the `vscode` module, which only exists inside the
 * extension host. jest.config.js maps `vscode` imports here.
 *
 * Only the parts the extension uses are implemented. Helpers that tests call
 * directly are prefixed with `__`.
 */

type Listener<T> = (event: T) => unknown;

export class Disposable {
  constructor(private readonly onDispose: () => void = () => undefined) {}
  static from(...items: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => items.forEach(item => item.dispose()));
  }
  dispose(): void {
    this.onDispose();
  }
}

export class EventEmitter<T> {
  private listeners: Listener<T>[] = [];

  readonly event = (listener: Listener<T>): Disposable => {
    this.listeners.push(listener);
    return new Disposable(() => {
      this.listeners = this.listeners.filter(l => l !== listener);
    });
  };

  fire(data: T): void {
    [...this.listeners].forEach(listener => listener(data));
  }

  dispose(): void {
    this.listeners = [];
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query: string,
    readonly fragment: string
  ) {}

  static from(components: {
    scheme: string;
    authority?: string;
    path?: string;
    query?: string;
    fragment?: string;
  }): Uri {
    return new Uri(
      components.scheme,
      components.authority ?? '',
      components.path ?? '',
      components.query ?? '',
      components.fragment ?? ''
    );
  }

  static parse(value: string): Uri {
    const match = /^([a-z][a-z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(
      value
    );
    if (!match) {
      throw new Error(`Cannot parse URI: ${value}`);
    }
    return new Uri(match[1], match[2] ?? '', match[3] ?? '', match[4] ?? '', match[5] ?? '');
  }

  static file(path: string): Uri {
    return new Uri('file', '', path, '', '');
  }

  with(change: { scheme?: string; path?: string }): Uri {
    return new Uri(
      change.scheme ?? this.scheme,
      this.authority,
      change.path ?? this.path,
      this.query,
      this.fragment
    );
  }

  toString(): string {
    const authority = this.authority ? `//${this.authority}` : '';
    const query = this.query ? `?${this.query}` : '';
    const fragment = this.fragment ? `#${this.fragment}` : '';
    return `${this.scheme}:${authority}${this.path}${query}${fragment}`;
  }
}

export enum FileType {
  Unknown = 0,
  File = 1,
  Directory = 2,
  SymbolicLink = 64,
}

export enum FilePermission {
  Readonly = 1,
}

export enum FileChangeType {
  Changed = 1,
  Created = 2,
  Deleted = 3,
}

export class FileSystemError extends Error {
  constructor(
    readonly code: string,
    messageOrUri?: string | Uri
  ) {
    super(typeof messageOrUri === 'string' ? messageOrUri : (messageOrUri?.toString() ?? code));
    Object.setPrototypeOf(this, FileSystemError.prototype);
  }
  static FileNotFound(messageOrUri?: string | Uri) {
    return new FileSystemError('FileNotFound', messageOrUri);
  }
  static FileExists(messageOrUri?: string | Uri) {
    return new FileSystemError('FileExists', messageOrUri);
  }
  static FileNotADirectory(messageOrUri?: string | Uri) {
    return new FileSystemError('FileNotADirectory', messageOrUri);
  }
  static FileIsADirectory(messageOrUri?: string | Uri) {
    return new FileSystemError('FileIsADirectory', messageOrUri);
  }
  static NoPermissions(messageOrUri?: string | Uri) {
    return new FileSystemError('NoPermissions', messageOrUri);
  }
  static Unavailable(messageOrUri?: string | Uri) {
    return new FileSystemError('Unavailable', messageOrUri);
  }
}

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}

export class ThemeIcon {
  static readonly File = new ThemeIcon('file');
  static readonly Folder = new ThemeIcon('folder');
  constructor(readonly id: string) {}
}

export class TreeItem {
  label?: string;
  resourceUri?: Uri;
  id?: string;
  iconPath?: unknown;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  command?: { command: string; title: string; arguments?: unknown[] };

  constructor(
    labelOrUri: string | Uri,
    public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None
  ) {
    if (typeof labelOrUri === 'string') {
      this.label = labelOrUri;
    } else {
      this.resourceUri = labelOrUri;
    }
  }
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

// ---- Output channel ----

export interface MockLogChannel {
  trace: jest.Mock;
  debug: jest.Mock;
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  appendLine: jest.Mock;
  dispose: jest.Mock;
}

function createLogChannel(): MockLogChannel {
  return {
    trace: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    appendLine: jest.fn(),
    dispose: jest.fn(),
  };
}

/** Every line written to any output channel, for "no secrets in logs" checks. */
export function __allLogLines(): string[] {
  const results = window.createOutputChannel.mock.results as { value: MockLogChannel }[];
  return results.flatMap(({ value }) =>
    [value.trace, value.debug, value.info, value.warn, value.error, value.appendLine].flatMap(fn =>
      fn.mock.calls.map(call => call.map(String).join(' '))
    )
  );
}

// ---- window ----

export const window = {
  createOutputChannel: jest.fn(() => createLogChannel()),
  createStatusBarItem: jest.fn(() => ({
    text: '',
    tooltip: undefined as string | undefined,
    command: undefined as string | undefined,
    show: jest.fn(),
    hide: jest.fn(),
    dispose: jest.fn(),
  })),
  createTreeView: jest.fn(() => ({ selection: [], reveal: jest.fn(), dispose: jest.fn() })),
  showInformationMessage: jest.fn(
    async (..._args: unknown[]): Promise<string | undefined> => undefined
  ),
  showWarningMessage: jest.fn(
    async (..._args: unknown[]): Promise<string | undefined> => undefined
  ),
  showErrorMessage: jest.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined),
  showInputBox: jest.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined),
  showQuickPick: jest.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
  setStatusBarMessage: jest.fn(() => new Disposable()),
  withProgress: jest.fn(
    (_options: unknown, task: (progress: { report: jest.Mock }) => Promise<unknown>) =>
      task({ report: jest.fn() })
  ),
};

// ---- workspace ----

let configuration: Record<string, unknown> = {};

/** Sets `jupyterhub.*` values returned by getConfiguration, e.g. { allowSelfSignedCertificates: true }. */
export function __setConfiguration(values: Record<string, unknown>): void {
  configuration = { ...values };
}

export const workspace = {
  getConfiguration: jest.fn((_section?: string) => ({
    get: <T>(key: string, defaultValue?: T): T | undefined =>
      key in configuration ? (configuration[key] as T) : defaultValue,
    update: jest.fn(async () => undefined),
  })),
  registerFileSystemProvider: jest.fn(() => new Disposable()),
  fs: {
    stat: jest.fn(
      async (
        _uri: Uri
      ): Promise<{ type: FileType; ctime: number; mtime: number; size: number }> => {
        throw FileSystemError.FileNotFound(_uri);
      }
    ),
    readFile: jest.fn(async (_uri: Uri): Promise<Uint8Array> => new Uint8Array()),
    writeFile: jest.fn(async (_uri: Uri, _content: Uint8Array): Promise<void> => undefined),
    createDirectory: jest.fn(async (_uri: Uri): Promise<void> => undefined),
    delete: jest.fn(
      async (_uri: Uri, _options?: { recursive?: boolean; useTrash?: boolean }): Promise<void> =>
        undefined
    ),
    rename: jest.fn(
      async (_from: Uri, _to: Uri, _options?: { overwrite?: boolean }): Promise<void> => undefined
    ),
  },
};

// ---- commands and env ----

export const commands = {
  registerCommand: jest.fn(
    (_id: string, _handler: (...args: unknown[]) => unknown) => new Disposable()
  ),
  executeCommand: jest.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
};

export const env = {
  openExternal: jest.fn(async () => true),
};

// ---- Extension context ----

export class Memento {
  private readonly storage = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.storage.has(key) ? (this.storage.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.storage.delete(key);
    } else {
      // Store a copy, as VS Code serialises values.
      this.storage.set(key, JSON.parse(JSON.stringify(value)));
    }
  }
  keys(): readonly string[] {
    return [...this.storage.keys()];
  }
}

export class SecretStorage {
  readonly values = new Map<string, string>();
  /** Set to make the next store() calls fail, as when the OS keychain is locked. */
  failStores = false;
  async get(key: string): Promise<string | undefined> {
    return this.values.get(key);
  }
  async store(key: string, value: string): Promise<void> {
    if (this.failStores) {
      throw new Error('keychain unavailable');
    }
    this.values.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
  onDidChange = new EventEmitter<{ key: string }>().event;
}

export class ExtensionContext {
  subscriptions: { dispose(): unknown }[] = [];
  globalState = new Memento();
  workspaceState = new Memento();
  secrets = new SecretStorage();
}
