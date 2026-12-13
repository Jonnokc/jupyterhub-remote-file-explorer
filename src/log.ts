import * as vscode from 'vscode';

let channel: vscode.LogOutputChannel | undefined;

/**
 * The extension's output channel ("JupyterHub" in the Output panel).
 *
 * Log request methods, paths, statuses and error kinds only. Never log request
 * headers, tokens or raw HTTP client errors (axios errors carry the request
 * config, including the Authorization header).
 */
export function getLog(): vscode.LogOutputChannel {
  if (!channel) {
    channel = vscode.window.createOutputChannel('JupyterHub', { log: true });
  }
  return channel;
}

/** Disposes the output channel. Used on deactivate and between tests. */
export function disposeLog(): void {
  channel?.dispose();
  channel = undefined;
}
