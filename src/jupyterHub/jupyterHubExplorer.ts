import * as vscode from 'vscode';
import { getLog } from '../log';
import { JupyterHubError } from './errors';
import { ContentsApi } from './jupyterHubConnection';
import { jupyterHubUri } from './jupyterHubFileSystemProvider';
import { joinContentPath } from './paths';

/** A file or folder in the JupyterHub explorer. */
export interface FileEntry {
  name: string;
  /** Contents path, e.g. `/projects/analysis.ipynb` */
  path: string;
  type: 'directory' | 'file' | 'notebook';
}

/**
 * Tree data for the "JupyterHub Explorer" view. Reads the live connection
 * through a getter, so reconnecting needs no new provider.
 */
export class JupyterHubTreeDataProvider implements vscode.TreeDataProvider<FileEntry> {
  private readonly changeEmitter = new vscode.EventEmitter<FileEntry | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private readonly getConnection: () => ContentsApi | undefined) {}

  refresh(entry?: FileEntry): void {
    this.changeEmitter.fire(entry);
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  getTreeItem(entry: FileEntry): vscode.TreeItem {
    const isDirectory = entry.type === 'directory';
    const uri = jupyterHubUri(this.getConnection()?.connectionId() ?? '', entry.path);
    const item = new vscode.TreeItem(
      uri,
      isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
    );

    item.id = entry.path;
    item.label = entry.name;
    item.tooltip = entry.path;
    item.contextValue = entry.type;
    // With resourceUri set, these follow the user's file icon theme.
    item.iconPath = isDirectory ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;

    if (!isDirectory) {
      item.command = { command: 'vscode.open', title: 'Open File', arguments: [uri] };
    }
    return item;
  }

  async getChildren(entry?: FileEntry): Promise<FileEntry[]> {
    const connection = this.getConnection();
    if (!connection?.isActive()) {
      // The view's welcome content offers to connect.
      return [];
    }

    const directory = entry?.path ?? '/';
    try {
      const items = await connection.listDirectory(directory);
      return items
        .map(item => ({
          name: item.name,
          path: joinContentPath(directory, item.name),
          type: item.type,
        }))
        .sort((a, b) => {
          if ((a.type === 'directory') !== (b.type === 'directory')) {
            return a.type === 'directory' ? -1 : 1;
          }
          return a.name.localeCompare(b.name);
        });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      getLog().warn(`Could not list ${directory}: ${message}`);
      // An expired token is reported once by the connection manager.
      if (!(error instanceof JupyterHubError && error.kind === 'auth')) {
        void vscode.window.showErrorMessage(`Could not list ${directory}: ${message}`);
      }
      return [];
    }
  }
}
