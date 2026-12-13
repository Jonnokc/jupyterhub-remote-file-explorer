import { JupyterHubError } from '../../jupyterHub/errors';
import { ContentModel, ContentsApi } from '../../jupyterHub/jupyterHubConnection';
import { baseName, normalizeContentPath, parentContentPath } from '../../jupyterHub/paths';

interface Entry {
  type: 'directory' | 'file';
  data?: Buffer;
  writable: boolean;
}

/**
 * An in-memory Jupyter contents store that behaves like the real API:
 * 404 for missing paths, 409 when renaming onto an existing path, and so on.
 */
export class FakeContents implements ContentsApi {
  active = true;
  /** Returned by connectionId(); file URIs must carry it as their authority. */
  id = 'fake-connection';
  /** When it returns an error for a call such as `rename /a -> /b`, that call fails. */
  failOn: ((call: string) => JupyterHubError | undefined) | undefined;
  private readonly entries = new Map<string, Entry>([['/', { type: 'directory', writable: true }]]);
  /** When set, every call fails with this error. */
  failWith: JupyterHubError | undefined;
  readonly calls: string[] = [];

  addFile(path: string, content: string | Buffer, writable = true): this {
    this.entries.set(normalizeContentPath(path), {
      type: 'file',
      data: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
      writable,
    });
    return this;
  }

  addDirectory(path: string): this {
    this.entries.set(normalizeContentPath(path), { type: 'directory', writable: true });
    return this;
  }

  has(path: string): boolean {
    return this.entries.has(normalizeContentPath(path));
  }

  text(path: string): string | undefined {
    return this.entries.get(normalizeContentPath(path))?.data?.toString('utf8');
  }

  bytes(path: string): Buffer | undefined {
    return this.entries.get(normalizeContentPath(path))?.data;
  }

  isActive(): boolean {
    return this.active;
  }

  connectionId(): string {
    return this.id;
  }

  paths(): string[] {
    return [...this.entries.keys()].sort();
  }

  async getMetadata(path: string): Promise<ContentModel> {
    this.record('getMetadata', path);
    return this.model(normalizeContentPath(path), this.get(path));
  }

  async listDirectory(path: string): Promise<ContentModel[]> {
    this.record('listDirectory', path);
    const directory = normalizeContentPath(path);
    if (this.get(path).type !== 'directory') {
      throw new JupyterHubError('notADirectory', `${directory} is not a folder.`);
    }
    return [...this.entries.entries()]
      .filter(([child]) => child !== '/' && parentContentPath(child) === directory)
      .map(([child, entry]) => this.model(child, entry));
  }

  async readFile(path: string): Promise<Uint8Array> {
    this.record('readFile', path);
    const entry = this.get(path);
    if (entry.type !== 'file') {
      throw new JupyterHubError('other', `${path} is a directory, not a file`, 400);
    }
    return Buffer.from(entry.data ?? Buffer.alloc(0));
  }

  async writeFile(path: string, data: Uint8Array): Promise<ContentModel> {
    this.record('writeFile', path);
    this.get(parentContentPath(path));
    this.addFile(path, Buffer.from(data));
    return this.model(normalizeContentPath(path), this.get(path));
  }

  async createDirectory(path: string): Promise<ContentModel> {
    this.record('createDirectory', path);
    this.get(parentContentPath(path));
    this.addDirectory(path);
    return this.model(normalizeContentPath(path), this.get(path));
  }

  async rename(oldPath: string, newPath: string): Promise<ContentModel> {
    this.record('rename', `${oldPath} -> ${newPath}`);
    const from = normalizeContentPath(oldPath);
    const to = normalizeContentPath(newPath);
    this.get(from);
    if (this.entries.has(to)) {
      throw new JupyterHubError('conflict', `File already exists: ${to}`, 409);
    }
    for (const [path, entry] of [...this.entries.entries()]) {
      if (path === from || path.startsWith(`${from}/`)) {
        this.entries.delete(path);
        this.entries.set(to + path.slice(from.length), entry);
      }
    }
    return this.model(to, this.get(to));
  }

  async delete(path: string): Promise<void> {
    this.record('delete', path);
    const target = normalizeContentPath(path);
    this.get(target);
    for (const existing of [...this.entries.keys()]) {
      if (existing === target || existing.startsWith(`${target}/`)) {
        this.entries.delete(existing);
      }
    }
  }

  private record(method: string, path: string): void {
    const call = `${method} ${path}`;
    this.calls.push(call);
    if (this.failWith) {
      throw this.failWith;
    }
    const failure = this.failOn?.(call);
    if (failure) {
      throw failure;
    }
  }

  private get(path: string): Entry {
    const entry = this.entries.get(normalizeContentPath(path));
    if (!entry) {
      throw new JupyterHubError('notFound', `No such file or directory: ${path}`, 404);
    }
    return entry;
  }

  private model(path: string, entry: Entry): ContentModel {
    return {
      name: baseName(path),
      path: path.slice(1),
      type:
        entry.type === 'directory' ? 'directory' : path.endsWith('.ipynb') ? 'notebook' : 'file',
      created: '2026-01-01T00:00:00Z',
      last_modified: '2026-01-02T00:00:00Z',
      size: entry.data?.length ?? null,
      writable: entry.writable,
    };
  }
}
