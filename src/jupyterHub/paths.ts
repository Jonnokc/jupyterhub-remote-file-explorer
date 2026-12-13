import { JupyterHubError } from './errors';

/**
 * Normalises what the user typed as the hub address to the hub's base URL,
 * for example `https://hub.example.com` or `https://example.com/jupyter`.
 *
 * Adds https:// when no scheme is given, rejects anything but http and https,
 * rejects credentials in the URL, and drops query, fragment and any page path
 * pasted from the browser (`…/hub/home`, `…/user/alice/lab`).
 *
 * @throws Error with a message suitable for an input box when the URL is invalid
 */
export function normalizeHubUrl(input: string): string {
  let value = input.trim();
  if (!value) {
    throw new Error('Enter the address of your JupyterHub.');
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `https://${value}`;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('That is not a valid URL.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The address must start with https:// or http://.');
  }
  if (url.username || url.password) {
    throw new Error(
      'Leave the user name and password out of the address. The extension signs in with an API token.'
    );
  }

  const segments = url.pathname.split('/').filter(segment => segment !== '');
  let cut = segments.indexOf('user');
  if (cut < 0) {
    cut = segments.lastIndexOf('hub');
  }
  const base = cut >= 0 ? segments.slice(0, cut) : segments;

  return base.length > 0 ? `${url.origin}/${base.join('/')}` : url.origin;
}

/** True for plain-http addresses that are not on this machine. */
export function isUnencryptedRemote(hubUrl: string): boolean {
  const url = new URL(hubUrl);
  if (url.protocol !== 'http:') {
    return false;
  }
  const host = url.hostname;
  return !(
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Splits a contents path into its segments.
 *
 * @throws JupyterHubError('badPath') for `.` or `..` segments, so a crafted name
 *   can never steer an authenticated request to another endpoint
 */
export function splitContentPath(path: string): string[] {
  const segments = path.split('/').filter(segment => segment !== '');
  if (segments.some(segment => segment === '.' || segment === '..')) {
    throw new JupyterHubError('badPath', `Invalid path "${path}": "." and ".." are not allowed.`);
  }
  return segments;
}

/** Returns the path in the form `/a/b`, with `/` for the root. */
export function normalizeContentPath(path: string): string {
  return `/${splitContentPath(path).join('/')}`;
}

/** Joins a directory path and a single name. */
export function joinContentPath(directory: string, name: string): string {
  return normalizeContentPath(`${directory}/${name}`);
}

/** Returns the parent directory of a path (`/` for top-level items). */
export function parentContentPath(path: string): string {
  return `/${splitContentPath(path).slice(0, -1).join('/')}`;
}

/** Returns the last segment of a path ('' for the root). */
export function baseName(path: string): string {
  const segments = splitContentPath(path);
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

/**
 * Builds the Jupyter Contents API URL for a path, percent-encoding each segment
 * so names containing `#`, `?`, `%` or spaces address the right file.
 */
export function buildContentsUrl(apiBaseUrl: string, path: string): string {
  const segments = splitContentPath(path).map(encodeURIComponent);
  return segments.length > 0
    ? `${apiBaseUrl}/contents/${segments.join('/')}`
    : `${apiBaseUrl}/contents`;
}

/**
 * Validates a new file or folder name typed by the user.
 * @returns an error message, or undefined when the name is fine
 */
export function validateItemName(value: string): string | undefined {
  const name = value.trim();
  if (!name) {
    return 'Enter a name.';
  }
  if (name.includes('/') || name.includes('\\')) {
    return 'A name cannot contain / or \\.';
  }
  if (name === '.' || name === '..') {
    return 'That name is reserved.';
  }
  return undefined;
}
