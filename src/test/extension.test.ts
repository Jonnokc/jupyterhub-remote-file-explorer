import * as vscode from 'vscode';
import { activate } from '../extension';
import { ConnectionManager } from '../jupyterHub/connectionManager';
import { mockVscode } from './mockVscode';

describe('activate', () => {
  it('registers the file system and view once, signed out, and migrates saved tokens', async () => {
    const context = new mockVscode.ExtensionContext() as unknown as vscode.ExtensionContext & {
      secrets: { values: Map<string, string> };
    };
    await context.globalState.update(ConnectionManager.CONNECTIONS_KEY, [
      { id: 'c1', name: 'Work', serverUrl: 'https://hub.example.com', token: 'old-token' },
    ]);

    await activate(context);

    expect(vscode.workspace.registerFileSystemProvider).toHaveBeenCalledTimes(1);
    expect(vscode.workspace.registerFileSystemProvider).toHaveBeenCalledWith(
      'jupyter-hub',
      expect.anything(),
      { isCaseSensitive: true }
    );
    expect(vscode.window.createTreeView).toHaveBeenCalledWith(
      'jupyterhubExplorer',
      expect.objectContaining({ showCollapseAll: true })
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'setContext',
      'jupyterhub.connected',
      false
    );
    expect(context.secrets.values.get(`${ConnectionManager.TOKEN_KEY_PREFIX}c1`)).toBe('old-token');
    expect(
      JSON.stringify(context.globalState.get(ConnectionManager.CONNECTIONS_KEY))
    ).not.toContain('old-token');

    for (const disposable of context.subscriptions) {
      disposable.dispose();
    }
  });
});
