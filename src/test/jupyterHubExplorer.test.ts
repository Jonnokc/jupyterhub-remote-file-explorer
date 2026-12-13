import * as vscode from 'vscode';
import { JupyterHubError } from '../jupyterHub/errors';
import { JupyterHubTreeDataProvider } from '../jupyterHub/jupyterHubExplorer';
import { jupyterHubUri } from '../jupyterHub/jupyterHubFileSystemProvider';
import { FakeContents } from './fakes/fakeContents';

describe('JupyterHubTreeDataProvider', () => {
  let contents: FakeContents;
  let connection: FakeContents | undefined;
  let tree: JupyterHubTreeDataProvider;

  beforeEach(() => {
    contents = new FakeContents()
      .addFile('/zeta.txt', 'z')
      .addDirectory('/beta')
      .addFile('/alpha.ipynb', '{}')
      .addDirectory('/Alpha dir')
      .addFile('/beta/inner #1.py', 'x');
    connection = contents;
    tree = new JupyterHubTreeDataProvider(() => connection);
  });

  it('shows nothing, and no popup, when disconnected', async () => {
    connection = undefined;
    await expect(tree.getChildren()).resolves.toEqual([]);
    contents.active = false;
    connection = contents;
    await expect(tree.getChildren()).resolves.toEqual([]);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('lists folders first, then files, by name', async () => {
    const children = await tree.getChildren();
    expect(children.map(child => child.path)).toEqual([
      '/Alpha dir',
      '/beta',
      '/alpha.ipynb',
      '/zeta.txt',
    ]);
    expect(children.find(child => child.name === 'alpha.ipynb')?.type).toBe('notebook');
  });

  it('builds child paths from the parent', async () => {
    const [beta] = (await tree.getChildren()).filter(child => child.name === 'beta');
    await expect(tree.getChildren(beta)).resolves.toEqual([
      { name: 'inner #1.py', path: '/beta/inner #1.py', type: 'file' },
    ]);
  });

  it('describes files so they open on click and use the icon theme', () => {
    const item = tree.getTreeItem({ name: 'inner #1.py', path: '/beta/inner #1.py', type: 'file' });
    const uri = jupyterHubUri(contents.connectionId(), '/beta/inner #1.py');

    expect(item.resourceUri).toEqual(uri);
    expect(item.id).toBe('/beta/inner #1.py');
    expect(item.contextValue).toBe('file');
    expect(item.iconPath).toBe(vscode.ThemeIcon.File);
    expect(item.collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
    expect(item.command).toEqual({ command: 'vscode.open', title: 'Open File', arguments: [uri] });
  });

  it('describes folders as collapsible with no command', () => {
    const item = tree.getTreeItem({ name: 'beta', path: '/beta', type: 'directory' });
    expect(item.contextValue).toBe('directory');
    expect(item.iconPath).toBe(vscode.ThemeIcon.Folder);
    expect(item.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
    expect(item.command).toBeUndefined();
  });

  it('shows listing errors, except an expired token, which the manager reports once', async () => {
    contents.failWith = new JupyterHubError('forbidden', 'Permission denied (HTTP 403)', 403);
    await expect(tree.getChildren()).resolves.toEqual([]);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Permission denied')
    );

    jest.mocked(vscode.window.showErrorMessage).mockClear();
    contents.failWith = new JupyterHubError('auth', 'rejected', 401);
    await expect(tree.getChildren()).resolves.toEqual([]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('fires a change event on refresh', () => {
    const listener = jest.fn();
    tree.onDidChangeTreeData(listener);
    tree.refresh();
    expect(listener).toHaveBeenCalledWith(undefined);
  });
});
