import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { getLog } from '../log';
import { JupyterHubError, toJupyterHubError } from './errors';
import { ContentModel, ContentsApi } from './jupyterHubConnection';
import { baseName, joinContentPath, normalizeContentPath, parentContentPath } from './paths';

/** URI scheme for files on the connected JupyterHub server. */
export const JUPYTER_HUB_SCHEME = 'jupyter-hub';

/**
 * Builds the URI for a contents path on one connection. The authority is the
 * connection's id, so the URI only ever reaches the server it came from.
 * Uri.from keeps `#` and `?` in names.
 */
export function jupyterHubUri(connectionId: string, path: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: JUPYTER_HUB_SCHEME,
    authority: connectionId,
    path: normalizeContentPath(path),
  });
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
 * getter, so it keeps working across reconnects. A URI from another hub or
 * server is refused, so a file left open after switching can't be saved to
 * the wrong place.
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
    this.connection(newUri);
    if (normalizeContentPath(oldUri.path) === normalizeContentPath(newUri.path)) {
      return;
    }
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
        await this.renameOver(connection, oldUri.path, newUri.path);
      } else {
        await connection.rename(oldUri.path, newUri.path);
      }
    } catch (error) {
      throw toFileSystemError(error, oldUri);
    }
    this.emitter.fire([
      { type: vscode.FileChangeType.Deleted, uri: oldUri },
      { type: vscode.FileChangeType.Created, uri: newUri },
    ]);
  }

  /**
   * Jupyter refuses to rename onto an existing path. The target is moved
   * aside first and only removed once the rename has worked; if the rename
   * fails, the target is put back.
   */
  private async renameOver(connection: ContentsApi, from: string, to: string): Promise<void> {
    const backup = joinContentPath(
      parentContentPath(to),
      `.${baseName(to)}.${randomUUID().slice(0, 8)}.replaced`
    );
    await connection.rename(to, backup);

    try {
      await connection.rename(from, to);
    } catch (error) {
      try {
        await connection.rename(backup, to);
      } catch (restoreError) {
        getLog().error(`Could not move ${backup} back to ${to}: ${describe(restoreError)}`);
        throw vscode.FileSystemError.Unavailable(
          `Renaming ${from} failed (${describe(error)}). The file it was replacing is at ${backup}.`
        );
      }
      throw error;
    }

    try {
      await connection.delete(backup);
    } catch (error) {
      getLog().warn(`Renamed ${from} to ${to}, but could not remove ${backup}: ${describe(error)}`);
    }
  }

  private connection(uri: vscode.Uri): ContentsApi {
    const connection = this.getConnection();
    if (!connection?.isActive()) {
      throw vscode.FileSystemError.Unavailable(`${uri.path}: not connected to a JupyterHub server`);
    }
    if (uri.authority !== connection.connectionId()) {
      throw vscode.FileSystemError.Unavailable(
        `${uri.path} was opened from a different JupyterHub server or connection. Open it again from the JupyterHub Explorer.`
      );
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
    const parentUri = uri.with({ path: parent });
    const model = await this.tryGetMetadata(connection, parentUri);
    if (!model) {
      throw vscode.FileSystemError.FileNotFound(parentUri);
    }
    if (model.type !== 'directory') {
      throw vscode.FileSystemError.FileNotADirectory(parentUri);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
