import * as vscode from 'vscode';

const SECTION = 'jupyterhub';
const DEFAULT_TIMEOUT_MS = 10000;
const MIN_TIMEOUT_MS = 1000;

/** Request timeout in milliseconds (`jupyterhub.connectionTimeout`). */
export function connectionTimeout(): number {
  const value = vscode.workspace
    .getConfiguration(SECTION)
    .get<number>('connectionTimeout', DEFAULT_TIMEOUT_MS);
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_TIMEOUT_MS
    ? value
    : DEFAULT_TIMEOUT_MS;
}

/**
 * Whether to accept self-signed or otherwise invalid TLS certificates
 * (`jupyterhub.allowSelfSignedCertificates`, machine scope, off by default).
 */
export function allowSelfSignedCertificates(): boolean {
  return (
    vscode.workspace
      .getConfiguration(SECTION)
      .get<boolean>('allowSelfSignedCertificates', false) === true
  );
}

/** Whether to reconnect to the last used server on startup (`jupyterhub.autoConnect`). */
export function autoConnect(): boolean {
  return vscode.workspace.getConfiguration(SECTION).get<boolean>('autoConnect', false) === true;
}
