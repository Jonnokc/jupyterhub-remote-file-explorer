import axios from 'axios';

export type JupyterHubErrorKind =
  | 'auth'
  | 'forbidden'
  | 'notFound'
  | 'conflict'
  | 'redirect'
  | 'serverNotRunning'
  | 'timeout'
  | 'network'
  | 'tls'
  | 'badPath'
  | 'notConnected'
  | 'notADirectory'
  | 'other';

/**
 * An error from talking to JupyterHub or a Jupyter server.
 *
 * Built from the HTTP status and error code only, so unlike a raw axios error it
 * never carries the request config (and with it the Authorization header).
 */
export class JupyterHubError extends Error {
  constructor(
    public readonly kind: JupyterHubErrorKind,
    message: string,
    public readonly status?: number
  ) {
    super(message);
    this.name = 'JupyterHubError';
  }
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const MAX_SERVER_MESSAGE_LENGTH = 300;

function serverMessage(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const text = [record.message, record.reason].find(
    (value): value is string => typeof value === 'string' && value.trim() !== ''
  );
  if (!text) {
    return undefined;
  }
  return text.length > MAX_SERVER_MESSAGE_LENGTH
    ? `${text.slice(0, MAX_SERVER_MESSAGE_LENGTH)}…`
    : text;
}

function fromStatus(status: number, detail: string | undefined): JupyterHubError {
  const withDetail = (text: string) => (detail ? `${text}: ${detail}` : text);

  if (status >= 300 && status < 400) {
    return new JupyterHubError(
      'redirect',
      `The server answered with a redirect (HTTP ${status}), which the extension does not follow so the token stays on this host. Check the hub URL.`,
      status
    );
  }
  switch (status) {
    case 401:
      return new JupyterHubError(
        'auth',
        withDetail('JupyterHub rejected the API token (HTTP 401)'),
        status
      );
    case 403:
      return new JupyterHubError(
        'forbidden',
        withDetail(
          'Permission denied (HTTP 403). The token may not have the scopes needed for this server'
        ),
        status
      );
    case 404:
      return new JupyterHubError('notFound', withDetail('Not found (HTTP 404)'), status);
    case 409:
      return new JupyterHubError('conflict', withDetail('Conflict (HTTP 409)'), status);
    case 424:
      return new JupyterHubError(
        'serverNotRunning',
        withDetail('Your Jupyter server is not running (HTTP 424)'),
        status
      );
    case 503:
      return new JupyterHubError(
        'other',
        withDetail('The server is unavailable (HTTP 503). It may be starting or stopping'),
        status
      );
    default:
      return new JupyterHubError('other', withDetail(`Request failed (HTTP ${status})`), status);
  }
}

/** Converts anything thrown by the HTTP client into a {@link JupyterHubError}. */
export function toJupyterHubError(raw: unknown): JupyterHubError {
  if (raw instanceof JupyterHubError) {
    return raw;
  }

  if (axios.isAxiosError(raw)) {
    const status = raw.response?.status;
    if (typeof status === 'number') {
      return fromStatus(status, serverMessage(raw.response?.data));
    }

    const code = raw.code ?? '';
    const message = raw.message || code || 'Network error';
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(message)) {
      return new JupyterHubError('timeout', 'The request to the server timed out.');
    }
    if (TLS_ERROR_CODES.has(code) || /certificate/i.test(message)) {
      return new JupyterHubError('tls', `The server's TLS certificate was rejected: ${message}`);
    }
    return new JupyterHubError('network', `Could not reach the server: ${message}`);
  }

  return new JupyterHubError('other', raw instanceof Error ? raw.message : String(raw));
}
