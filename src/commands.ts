import * as vscode from 'vscode';
import { ConnectionManager } from './jupyterHub/connectionManager';
import { FileEntry, JupyterHubTreeDataProvider } from './jupyterHub/jupyterHubExplorer';
import { jupyterHubUri } from './jupyterHub/jupyterHubFileSystemProvider';
import { baseName, joinContentPath, parentContentPath, validateItemName } from './jupyterHub/paths';
import { showTransientMessage } from './ui';

const COMMAND_PREFIX = 'jupyterhub-remote-file-explorer';

/** Content of a new, empty notebook. */
export const EMPTY_NOTEBOOK = `${JSON.stringify(
  {
    cells: [],
    metadata: {
      kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
    },
    nbformat: 4,
    nbformat_minor: 5,
  },
  null,
  1
)}\n`;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True when something already exists at `uri`. */
async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
      return false;
    }
    throw error;
  }
}

/** Registers the extension's commands. */
export function registerCommands(
  context: vscode.ExtensionContext,
  manager: ConnectionManager,
  tree: JupyterHubTreeDataProvider,
  treeView: vscode.TreeView<FileEntry>
): void {
  /** The entry a command acts on: the one clicked, else the tree selection. */
  const target = (entry?: FileEntry): FileEntry | undefined => entry ?? treeView.selection[0];

  /** Folder that new items go into for a clicked or selected entry. */
  const targetDirectory = (entry?: FileEntry): string => {
    const chosen = target(entry);
    if (!chosen) {
      return '/';
    }
    return chosen.type === 'directory' ? chosen.path : parentContentPath(chosen.path);
  };

  /** URI of a path on the current connection. */
  const remoteUri = (path: string): vscode.Uri =>
    jupyterHubUri(manager.connection?.connectionId() ?? '', path);

  const requireConnection = (): boolean => {
    if (manager.isConnected()) {
      return true;
    }
    void vscode.window.showWarningMessage('Connect to a JupyterHub server first.');
    return false;
  };

  const register = (name: string, handler: (...args: any[]) => unknown) =>
    context.subscriptions.push(
      vscode.commands.registerCommand(`${COMMAND_PREFIX}.${name}`, handler)
    );

  register('connect', () => manager.connect());
  register('disconnect', () => manager.disconnect());
  register('refresh', () => tree.refresh());
  register('forgetCredentials', () => manager.forgetCredentials());
  register('updateCredentials', () => manager.updateToken());
  register('showConnectionStatus', () => manager.showConnectionStatus());
  register('manageConnections', () => manager.manageConnections());

  register('createFile', async (entry?: FileEntry) => {
    if (!requireConnection()) {
      return;
    }
    const directory = targetDirectory(entry);
    const name = await vscode.window.showInputBox({
      prompt: `New file in ${directory}`,
      placeHolder: 'analysis.ipynb',
      ignoreFocusOut: true,
      validateInput: validateItemName,
    });
    if (name === undefined) {
      return;
    }

    const uri = remoteUri(joinContentPath(directory, name.trim()));
    const initial = uri.path.endsWith('.ipynb') ? EMPTY_NOTEBOOK : '';
    try {
      if (await exists(uri)) {
        void vscode.window.showErrorMessage(`${uri.path} already exists.`);
        return;
      }
      await vscode.workspace.fs.writeFile(uri, Buffer.from(initial, 'utf8'));
      await vscode.commands.executeCommand('vscode.open', uri);
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not create ${uri.path}: ${errorMessage(error)}`);
    }
  });

  register('createDirectory', async (entry?: FileEntry) => {
    if (!requireConnection()) {
      return;
    }
    const directory = targetDirectory(entry);
    const name = await vscode.window.showInputBox({
      prompt: `New folder in ${directory}`,
      placeHolder: 'data',
      ignoreFocusOut: true,
      validateInput: validateItemName,
    });
    if (name === undefined) {
      return;
    }

    const uri = remoteUri(joinContentPath(directory, name.trim()));
    try {
      if (await exists(uri)) {
        void vscode.window.showErrorMessage(`${uri.path} already exists.`);
        return;
      }
      await vscode.workspace.fs.createDirectory(uri);
      showTransientMessage(`Created ${uri.path}`);
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not create ${uri.path}: ${errorMessage(error)}`);
    }
  });

  register('renameItem', async (entry?: FileEntry) => {
    const chosen = target(entry);
    if (!requireConnection() || !chosen) {
      return;
    }
    const oldName = baseName(chosen.path);
    const extension = chosen.type === 'directory' ? -1 : oldName.lastIndexOf('.');
    const name = await vscode.window.showInputBox({
      prompt: `Rename ${chosen.path}`,
      value: oldName,
      valueSelection: [0, extension > 0 ? extension : oldName.length],
      ignoreFocusOut: true,
      validateInput: validateItemName,
    });
    if (name === undefined || name.trim() === oldName) {
      return;
    }

    const newUri = remoteUri(joinContentPath(parentContentPath(chosen.path), name.trim()));
    try {
      await vscode.workspace.fs.rename(remoteUri(chosen.path), newUri, { overwrite: false });
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not rename ${chosen.path}: ${errorMessage(error)}`
      );
    }
  });

  register('deleteItem', async (entry?: FileEntry) => {
    const chosen = target(entry);
    if (!requireConnection() || !chosen) {
      return;
    }
    const what = chosen.type === 'directory' ? 'folder' : 'file';
    const confirmed = await vscode.window.showWarningMessage(
      `Delete the ${what} "${chosen.name}" from the JupyterHub server?`,
      { modal: true, detail: chosen.path },
      'Delete'
    );
    if (confirmed !== 'Delete') {
      return;
    }

    try {
      await vscode.workspace.fs.delete(remoteUri(chosen.path), {
        recursive: true,
        useTrash: false,
      });
      showTransientMessage(`Deleted ${chosen.path}`);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not delete ${chosen.path}: ${errorMessage(error)}`
      );
    }
  });
}
