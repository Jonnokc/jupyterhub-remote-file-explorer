import * as vscode from 'vscode';

/** Shows a notification that closes itself after `durationMs`. */
export function showTransientMessage(message: string, durationMs = 2000): void {
  void vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: message, cancellable: false },
    () =>
      new Promise<void>(resolve => {
        // A cosmetic timer should never keep the process alive.
        setTimeout(resolve, durationMs).unref();
      })
  );
}
