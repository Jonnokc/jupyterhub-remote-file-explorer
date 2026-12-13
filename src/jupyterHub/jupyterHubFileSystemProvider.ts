import * as vscode from 'vscode';
import { JupyterHubError, toJupyterHubError } from './errors';
import { ContentModel, ContentsApi } from './jupyterHubConnection';
import { normalizeContentPath, parentContentPath } from './paths';

/** URI scheme for files on the connected JupyterHub server. */
export const JUPYTER_HUB_SCHEME = 'jupyter-hub';

/** Builds the URI for a contents path. Uri.from keeps `#` and `?` in names. */
export function jupyterHubUri(path: string): vscode.Uri {
  return vscode.Uri.from({ scheme: JUPYTER_HUB_SCHEME, path: normalizeContentPath(path) });
}

/** Turns any failure into the FileSystemError VS Code expects. */
export function toFileSystemError(error: unknown, uri: vscode.Uri): vscode.FileSystemError {
  if (error instanceof vscode.FileSystemError) {
    return error;
  }
  const hubError = toJupyterHubError(error);
  switch (hubError.kind) {
    case 'notFound':
    case 'badPath':
      return vscode.FileSystemError.FileNotFound(uri);
    case 'conflict':
      return vscode.FileSystemError.FileExists(uri);
    case 'notADirectory':
      return vscode.FileSystemError.FileNotADirectory(uri);
    case 'auth':
    case 'forbidden':
      return vscode.FileSystemError.NoPermissions(`${uri.path}: ${hubError.message}`);
    default:
      return vscode.FileSystemError.Unavailable(`${uri.path}: ${hubError.message}`);
  }
}

function toFileStat(model: ContentModel): vscode.FileStat {
  const time = (value: string | null | undefined) => {
    const parsed = value ? Date.parse(value) : NaN;
    return Number.isNaN(parsed) ? 0 : parsed;
  };
  return {
    type: model.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File,
    ctime: time(model.created),
    mtime: time(model.last_modified),
    size: typeof model.size === 'number' ? model.size : 0,
    permissions: model.writable === false ? vscode.FilePermission.Readonly : undefined,
  };
}

/**
 * Exposes the connected server's files under the `jupyter-hub:` scheme.
 *
 * Registered once at activation; it reads the live connection through a
 * getter, so it keeps working across reconnects and server switches.
 */
export class JupyterHubFileSystemProvider implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  constructor(private readonly getConnection: () => ContentsApi | undefined) {}

  dispose(): void {
    this.emitter.dispose();
  }

  /** Jupyter has no change notifications, so watching is a no-op. */
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const connection = this.connection(uri);
    if (normalizeContentPath(uri.path) === '/') {
      return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    }
    try {
      return toFileStat(await connection.getMetadata(uri.path));
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
  }

  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const connection = this.connection(uri);
    try {
      const items = await connection.listDirectory(uri.path);
      return items.map(item => [
        item.name,
        item.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File,
      ]);
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const connection = this.connection(uri);
    try {
      return await connection.readFile(uri.path);
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
  }

  async writeFile(
    uri: vscode.Uri,
    content: Uint8Array,
    options: { readonly create: boolean; readonly overwrite: boolean }
  ): Promise<void> {
    const connection = this.connection(uri);
    const existing = await this.tryGetMetadata(connection, uri);

    if (existing?.type === 'directory') {
      throw vscode.FileSystemError.FileIsADirectory(uri);
    }
    if (!existing && !options.create) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    if (existing && options.create && !options.overwrite) {
      throw vscode.FileSystemError.FileExists(uri);
    }
    if (!existing) {
      await this.requireParentDirectory(connection, uri);
    }

    try {
      await connection.writeFile(uri.path, content);
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
    this.emitter.fire([
      { type: existing ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri },
    ]);
  }

  async createDirectory(uri: vscode.Uri): Promise<void> {
    const connection = this.connection(uri);
    if (await this.tryGetMetadata(connection, uri)) {
      throw vscode.FileSystemError.FileExists(uri);
    }
    await this.requireParentDirectory(connection, uri);

    try {
      await connection.createDirectory(uri.path);
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
    this.emitter.fire([{ type: vscode.FileChangeType.Created, uri }]);
  }

  async delete(uri: vscode.Uri): Promise<void> {
    const connection = this.connection(uri);
    try {
      await connection.delete(uri.path);
    } catch (error) {
      throw toFileSystemError(error, uri);
    }
    this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
  }

  async rename(
    oldUri: vscode.Uri,
    newUri: vscode.Uri,
    options: { readonly overwrite: boolean }
  ): Promise<void> {
    const connection = this.connection(oldUri);
    if (!(await this.tryGetMetadata(connection, oldUri))) {
      throw vscode.FileSystemError.FileNotFound(oldUri);
    }

    const target = await this.tryGetMetadata(connection, newUri);
    if (target && !options.overwrite) {
      throw vscode.FileSystemError.FileExists(newUri);
    }
    if (!target) {
      await this.requireParentDirectory(connection, newUri);
    }

    try {
      if (target) {
        // Jupyter refuses to rename onto an existing path.
        await connection.delete(newUri.path);
      }
      await connection.rename(oldUri.path, newUri.path);
    } catch (error) {
      throw toFileSystemError(error, oldUri);
    }
    this.emitter.fire([
      { type: vscode.FileChangeType.Deleted, uri: oldUri },
      { type: vscode.FileChangeType.Created, uri: newUri },
    ]);
  }

  private connection(uri: vscode.Uri): ContentsApi {
    const connection = this.getConnection();
    if (!connection?.isActive()) {
      throw vscode.FileSystemError.Unavailable(`${uri.path}: not connected to a JupyterHub server`);
    }
    return connection;
  }

  /** Metadata for `uri`, or undefined when it does not exist. */
  private async tryGetMetadata(
    connection: ContentsApi,
    uri: vscode.Uri
  ): Promise<ContentModel | undefined> {
    try {
      return await connection.getMetadata(uri.path);
    } catch (error) {
      if (error instanceof JupyterHubError && error.kind === 'notFound') {
        return undefined;
      }
      throw toFileSystemError(error, uri);
    }
  }

  private async requireParentDirectory(connection: ContentsApi, uri: vscode.Uri): Promise<void> {
    const parent = parentContentPath(uri.path);
    if (parent === '/') {
      return;
    }
    const parentUri = jupyterHubUri(parent);
    const model = await this.tryGetMetadata(connection, parentUri);
    if (!model) {
      throw vscode.FileSystemError.FileNotFound(parentUri);
    }
    if (model.type !== 'directory') {
      throw vscode.FileSystemError.FileNotADirectory(parentUri);
    }
  }
}
