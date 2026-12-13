/** A server entry in JupyterHub's user model (`GET /hub/api/user`). */
export interface HubServerModel {
  name?: string;
  ready?: boolean;
  /** Path of the server, including the hub's base_url, e.g. `/user/alice/` or `/user/alice/gpu/` */
  url?: string | null;
}

/** The parts of JupyterHub's user model the extension uses. */
export interface HubUserModel {
  name: string;
  /**
   * Running servers keyed by server name; the default server's key is ''.
   * Absent when the token lacks the read:servers scope.
   */
  servers?: Record<string, HubServerModel> | null;
}

/** A running single-user server the extension can talk to. */
export interface RunningServer {
  /** Server name; '' for the user's default server */
  name: string;
  /** Name to show in the UI */
  label: string;
  /** Absolute URL of the server, ending in '/', on the hub's origin */
  baseUrl: string;
}

export type ServerResolution =
  | { kind: 'resolved'; server: RunningServer }
  | { kind: 'choose'; servers: RunningServer[] }
  | { kind: 'notRunning'; hubHomeUrl: string }
  | { kind: 'crossOrigin'; origins: string[] };

/** UI label for a server name. */
export function serverLabel(name: string): string {
  return name === '' ? 'Default server' : name;
}

/**
 * Escapes one URL path segment the way JupyterHub does
 * (`urllib.parse.quote(value, safe='@~')`), so e-mail style user names keep
 * their `@` and routes match the ones the hub registers.
 */
export function escapeHubPathSegment(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%40/g, '@');
}

/**
 * Works out which single-user server to use from the hub's user model.
 *
 * Only servers on the hub's own origin are accepted. When the hub runs with
 * subdomains, server URLs point at another host; the API token is not sent
 * there, and the result says so.
 *
 * Order of preference: the server named `preferredName` if it is running, then
 * the only running server, then the default server. With several running
 * servers and no preference, the caller asks the user.
 *
 * @param hubUrl normalised hub base URL, without a trailing slash
 */
export function resolveServer(
  hubUrl: string,
  user: HubUserModel,
  preferredName?: string
): ServerResolution {
  const hubBase = new URL(`${hubUrl}/`);

  if (!user.servers || typeof user.servers !== 'object') {
    // The token cannot list servers, so use the default server's standard route.
    return {
      kind: 'resolved',
      server: {
        name: '',
        label: serverLabel(''),
        baseUrl: new URL(`user/${escapeHubPathSegment(user.name)}/`, hubBase).href,
      },
    };
  }

  const running: RunningServer[] = [];
  const foreignOrigins: string[] = [];

  for (const [key, server] of Object.entries(user.servers)) {
    if (!server || server.ready !== true || typeof server.url !== 'string' || !server.url) {
      continue;
    }

    let url: URL;
    try {
      url = new URL(server.url, hubBase);
    } catch {
      continue;
    }

    if (url.origin !== hubBase.origin) {
      foreignOrigins.push(url.origin);
      continue;
    }

    url.search = '';
    url.hash = '';
    const name = typeof server.name === 'string' ? server.name : key;
    running.push({
      name,
      label: serverLabel(name),
      baseUrl: url.href.endsWith('/') ? url.href : `${url.href}/`,
    });
  }

  if (running.length === 0) {
    return foreignOrigins.length > 0
      ? { kind: 'crossOrigin', origins: foreignOrigins }
      : { kind: 'notRunning', hubHomeUrl: new URL('hub/home', hubBase).href };
  }

  const byName = (name: string) => running.find(server => server.name === name);
  const chosen =
    (preferredName !== undefined ? byName(preferredName) : undefined) ??
    (running.length === 1 ? running[0] : byName(''));

  return chosen ? { kind: 'resolved', server: chosen } : { kind: 'choose', servers: running };
}
