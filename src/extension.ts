import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { ConnectionManager } from './jupyterHub/connectionManager';
import { FileEntry, JupyterHubTreeDataProvider } from './jupyterHub/jupyterHubExplorer';
import {
  JUPYTER_HUB_SCHEME,
  JupyterHubFileSystemProvider,
} from './jupyterHub/jupyterHubFileSystemProvider';
import { disposeLog, getLog } from './log';
import { autoConnect } from './settings';

/** Context key used in package.json `when` clauses. */
const CONNECTED_CONTEXT_KEY = 'jupyterhub.connected';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const manager = new ConnectionManager(context);
  context.subscriptions.push(manager);
  const getConnection = () => manager.connection;

  const fileSystem = new JupyterHubFileSystemProvider(getConnection);
  const tree = new JupyterHubTreeDataProvider(getConnection);
  const treeView = vscode.window.createTreeView<FileEntry>('jupyterhubExplorer', {
    treeDataProvider: tree,
    showCollapseAll: true,
  });

  context.subscriptions.push(
    fileSystem,
    tree,
    treeView,
    vscode.workspace.registerFileSystemProvider(JUPYTER_HUB_SCHEME, fileSystem, {
      isCaseSensitive: true,
    }),
    // Files added, removed or renamed through the file system change the tree.
    fileSystem.onDidChangeFile(events => {
      if (events.some(event => event.type !== vscode.FileChangeType.Changed)) {
        tree.refresh();
      }
    }),
    manager.onDidChangeConnection(() => {
      void vscode.commands.executeCommand(
        'setContext',
        CONNECTED_CONTEXT_KEY,
        manager.isConnected()
      );
      tree.refresh();
    })
  );

  registerCommands(context, manager, tree, treeView);
  await vscode.commands.executeCommand('setContext', CONNECTED_CONTEXT_KEY, false);

  try {
    await manager.migrateLegacyTokens();
  } catch (error) {
    getLog().error(
      `Could not migrate saved tokens: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (autoConnect()) {
    void manager.connectToLast();
  }
}

export function deactivate(): void {
  disposeLog();
}
