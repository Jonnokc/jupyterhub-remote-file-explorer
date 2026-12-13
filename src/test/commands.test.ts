import * as vscode from 'vscode';
import { EMPTY_NOTEBOOK, registerCommands } from '../commands';
import { ConnectionManager } from '../jupyterHub/connectionManager';
import { FileEntry, JupyterHubTreeDataProvider } from '../jupyterHub/jupyterHubExplorer';
import { mockVscode } from './mockVscode';

const window = mockVscode.window;
const fs = mockVscode.workspace.fs;

describe('commands', () => {
  let connected: boolean;
  let selection: FileEntry[];
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();

  const run = (name: string, ...args: unknown[]) =>
    handlers.get(`jupyterhub-remote-file-explorer.${name}`)!(...args);

  beforeEach(() => {
    connected = true;
    selection = [];
    handlers.clear();
    jest.mocked(vscode.commands.registerCommand).mockImplementation((id, handler) => {
      handlers.set(id, handler as (...args: unknown[]) => Promise<unknown>);
      return new vscode.Disposable(() => undefined);
    });

    const manager = {
      isConnected: () => connected,
      connection: { connectionId: () => 'server-1' },
    } as unknown as ConnectionManager;
    const tree = { refresh: jest.fn() } as unknown as JupyterHubTreeDataProvider;
    const treeView = {
      get selection() {
        return selection;
      },
    } as unknown as vscode.TreeView<FileEntry>;
    const context = new mockVscode.ExtensionContext() as unknown as vscode.ExtensionContext;
    registerCommands(context, manager, tree, treeView);
  });

  it('registers every command the manifest contributes', () => {
    const manifest = require('../../package.json');
    const contributed = manifest.contributes.commands.map((c: { command: string }) => c.command);
    expect([...handlers.keys()].sort()).toEqual([...contributed].sort());
  });

  it('asks to connect first', async () => {
    connected = false;
    await run('createFile');
    expect(window.showWarningMessage).toHaveBeenCalledWith('Connect to a JupyterHub server first.');
    expect(window.showInputBox).not.toHaveBeenCalled();
  });

  describe('createFile', () => {
    it('creates a notebook with valid content in the clicked folder and opens it', async () => {
      window.showInputBox.mockResolvedValueOnce(' analysis.ipynb ');

      await run('createFile', { name: 'work', path: '/work', type: 'directory' });

      const [uri, bytes] = fs.writeFile.mock.calls[0];
      expect(uri.path).toBe('/work/analysis.ipynb');
      expect(uri.authority).toBe('server-1');
      expect(Buffer.from(bytes).toString()).toBe(EMPTY_NOTEBOOK);
      expect(JSON.parse(EMPTY_NOTEBOOK).nbformat).toBe(4);
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.open', uri);
    });

    it('puts the file next to a selected file', async () => {
      selection = [{ name: 'a.py', path: '/src/a.py', type: 'file' }];
      window.showInputBox.mockResolvedValueOnce('b.py');

      await run('createFile');

      expect(fs.writeFile.mock.calls[0][0].path).toBe('/src/b.py');
    });

    it('never overwrites an existing file', async () => {
      fs.stat.mockResolvedValueOnce({
        type: mockVscode.FileType.File,
        ctime: 0,
        mtime: 0,
        size: 1,
      });
      window.showInputBox.mockResolvedValueOnce('readme.md');

      await run('createFile');

      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(window.showErrorMessage).toHaveBeenCalledWith('/readme.md already exists.');
    });

    it('validates names', async () => {
      window.showInputBox.mockResolvedValueOnce(undefined);
      await run('createFile');
      const { validateInput } = window.showInputBox.mock.calls[0][0] as {
        validateInput: (value: string) => string | undefined;
      };
      expect(validateInput('../x')).toEqual(expect.any(String));
      expect(validateInput('ok.txt')).toBeUndefined();
    });
  });

  it('creates folders, refusing existing ones', async () => {
    window.showInputBox.mockResolvedValueOnce('data');
    await run('createDirectory');
    expect(fs.createDirectory.mock.calls[0][0].path).toBe('/data');

    fs.stat.mockResolvedValueOnce({
      type: mockVscode.FileType.Directory,
      ctime: 0,
      mtime: 0,
      size: 0,
    });
    window.showInputBox.mockResolvedValueOnce('data');
    await run('createDirectory');
    expect(fs.createDirectory).toHaveBeenCalledTimes(1);
  });

  it('renames within the same folder, preselecting the name without its extension', async () => {
    window.showInputBox.mockResolvedValueOnce('summary.md');

    await run('renameItem', { name: 'notes.md', path: '/docs/notes.md', type: 'file' });

    expect(window.showInputBox.mock.calls[0][0]).toMatchObject({
      value: 'notes.md',
      valueSelection: [0, 5],
    });
    const [from, to, options] = fs.rename.mock.calls[0];
    expect([from.path, to.path, options]).toEqual([
      '/docs/notes.md',
      '/docs/summary.md',
      { overwrite: false },
    ]);
    expect([from.authority, to.authority]).toEqual(['server-1', 'server-1']);
  });

  it('deletes only after confirmation', async () => {
    const entry: FileEntry = { name: 'old', path: '/old', type: 'directory' };

    window.showWarningMessage.mockResolvedValueOnce(undefined);
    await run('deleteItem', entry);
    expect(fs.delete).not.toHaveBeenCalled();

    window.showWarningMessage.mockResolvedValueOnce('Delete');
    await run('deleteItem', entry);
    expect(fs.delete.mock.calls[0][0].path).toBe('/old');
    expect(fs.delete.mock.calls[0][1]).toEqual({ recursive: true, useTrash: false });
  });
});
