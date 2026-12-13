import * as http from 'http';
import * as https from 'https';
import { AddressInfo } from 'net';
import axios, {
  AxiosError,
  AxiosHeaders,
  AxiosRequestConfig,
  InternalAxiosRequestConfig,
} from 'axios';
import * as vscode from 'vscode';
import { JupyterHubConnection } from '../jupyterHub/jupyterHubConnection';

const mockVscode = vscode as unknown as {
  __setConfiguration(values: Record<string, unknown>): void;
  __allLogLines(): string[];
};

const HUB = 'https://hub.example.com';
const TOKEN = 'super-secret-token';

function ok(data: unknown) {
  return { status: 200, statusText: 'OK', headers: {}, config: {}, data };
}

function httpError(status: number, data?: unknown) {
  const config = {
    headers: new AxiosHeaders({ Authorization: `token ${TOKEN}` }),
  } as InternalAxiosRequestConfig;
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    config,
    {},
    {
      status,
      statusText: '',
      headers: {},
      config,
      data,
    }
  );
}

const userModel = {
  name: 'alice',
  servers: { '': { name: '', ready: true, url: '/user/alice/' } },
};

describe('JupyterHubConnection (request details)', () => {
  let request: jest.SpyInstance;

  const lastConfig = (): AxiosRequestConfig => request.mock.calls[request.mock.calls.length - 1][0];

  async function connected(): Promise<JupyterHubConnection> {
    request.mockResolvedValueOnce(ok(userModel));
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    await expect(connection.connect()).resolves.toMatchObject({ status: 'connected' });
    return connection;
  }

  beforeEach(() => {
    request = jest.spyOn(axios, 'request');
  });

  afterEach(() => {
    request.mockReset();
    request.mockRestore();
  });

  it('checks the token against the hub without following redirects or overriding TLS', async () => {
    const originalTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    await connected();

    const config = lastConfig();
    expect(config.url).toBe(`${HUB}/hub/api/user`);
    expect(config.method).toBe('GET');
    expect(config.headers).toMatchObject({ Authorization: `token ${TOKEN}` });
    expect(config.maxRedirects).toBe(0);
    expect(config.httpsAgent).toBeUndefined();
    expect(config.timeout).toBe(10000);
    expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(originalTls);
  });

  it('skips certificate checks only through its own agent when the setting is on', async () => {
    mockVscode.__setConfiguration({ allowSelfSignedCertificates: true });
    const originalTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    await connected();

    const agent = lastConfig().httpsAgent as https.Agent & { options: https.AgentOptions };
    expect(agent).toBeInstanceOf(https.Agent);
    expect(agent.options.rejectUnauthorized).toBe(false);
    expect(agent.options.checkServerIdentity).toBeUndefined();
    expect(agent.options.minVersion).toBeUndefined();
    expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(originalTls);
  });

  it('uses the configured timeout, ignoring nonsense values', async () => {
    mockVscode.__setConfiguration({ connectionTimeout: 30000 });
    await connected();
    expect(lastConfig().timeout).toBe(30000);

    mockVscode.__setConfiguration({ connectionTimeout: -5 });
    await connected();
    expect(lastConfig().timeout).toBe(10000);
  });

  it('talks to a named server (PR #3)', async () => {
    request.mockResolvedValueOnce(
      ok({ name: 'alice', servers: { gpu: { name: 'gpu', ready: true, url: '/user/alice/gpu/' } } })
    );
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    await expect(connection.connect()).resolves.toMatchObject({
      status: 'connected',
      server: { name: 'gpu' },
    });

    request.mockResolvedValueOnce(ok({ type: 'directory', content: [] }));
    await connection.listDirectory('/');
    expect(lastConfig().url).toBe(`${HUB}/user/alice/gpu/api/contents`);
  });

  it('identifies each server it talks to, the same way every time', async () => {
    const connectTo = async (server: string) => {
      request.mockResolvedValueOnce(
        ok({ name: 'alice', servers: { [server]: { ready: true, url: `/user/alice/${server}` } } })
      );
      const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
      await connection.connect();
      return connection.connectionId();
    };

    const gpu = await connectTo('gpu');
    expect(gpu).toMatch(/^[0-9a-f]{16}$/);
    expect(await connectTo('gpu')).toBe(gpu);
    expect(await connectTo('cpu')).not.toBe(gpu);
  });

  it('returns the running servers when it needs the user to choose', async () => {
    request.mockResolvedValueOnce(
      ok({
        name: 'alice',
        servers: {
          a: { name: 'a', ready: true, url: '/user/alice/a/' },
          b: { name: 'b', ready: true, url: '/user/alice/b/' },
        },
      })
    );
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    const result = await connection.connect();
    expect(result.status).toBe('chooseServer');
    expect(connection.isActive()).toBe(false);

    if (result.status === 'chooseServer') {
      connection.useServer(result.servers[1]);
    }
    expect(connection.isActive()).toBe(true);
    request.mockResolvedValueOnce(ok({ type: 'directory', content: [] }));
    await connection.listDirectory('/');
    expect(lastConfig().url).toBe(`${HUB}/user/alice/b/api/contents`);
  });

  it('refuses to use a server on another host', () => {
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    expect(() =>
      connection.useServer({
        name: 'x',
        label: 'x',
        baseUrl: 'https://attacker.example/user/alice/',
      })
    ).toThrow(/hub's host/);
    expect(connection.isActive()).toBe(false);
  });

  it('reports a hub that serves user servers from another host', async () => {
    request.mockResolvedValueOnce(
      ok({
        name: 'alice',
        servers: { '': { ready: true, url: 'https://alice.users.example.com/user/alice/' } },
      })
    );
    const result = await new JupyterHubConnection({ hubUrl: HUB, token: TOKEN }).connect();
    expect(result).toMatchObject({ status: 'unsupported' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reports when no server is running', async () => {
    request.mockResolvedValueOnce(ok({ name: 'alice', servers: {} }));
    await expect(
      new JupyterHubConnection({ hubUrl: HUB, token: TOKEN }).connect()
    ).resolves.toEqual({
      status: 'serverNotRunning',
      username: 'alice',
      hubHomeUrl: `${HUB}/hub/home`,
    });
  });

  it('reports a rejected token as an auth failure without firing the session event', async () => {
    request.mockRejectedValueOnce(httpError(401));
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    const listener = jest.fn();
    connection.onDidFailAuthentication(listener);

    await expect(connection.connect()).resolves.toMatchObject({
      status: 'failed',
      error: { kind: 'auth' },
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it('rejects an answer that is not a hub user model', async () => {
    request.mockResolvedValueOnce(ok('<html>login</html>'));
    await expect(
      new JupyterHubConnection({ hubUrl: HUB, token: TOKEN }).connect()
    ).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('encodes paths and reads files as base64 bytes', async () => {
    const connection = await connected();
    const bytes = Buffer.from([0, 1, 2, 250, 255]);
    // Jupyter wraps base64 at 76 characters with newlines.
    request.mockResolvedValueOnce(
      ok({ format: 'base64', content: `${bytes.toString('base64')}\n` })
    );

    const result = await connection.readFile('/data/run #1?.bin');

    expect(Buffer.from(result)).toEqual(bytes);
    expect(lastConfig().url).toBe(`${HUB}/user/alice/api/contents/data/run%20%231%3F.bin`);
    expect(lastConfig().params).toEqual({ type: 'file', format: 'base64', content: 1 });
  });

  it('writes files as base64 so binary content survives', async () => {
    const connection = await connected();
    request.mockResolvedValueOnce(ok({ name: 'x.png' }));
    const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);

    await connection.writeFile('/x.png', bytes);

    expect(lastConfig()).toMatchObject({
      method: 'PUT',
      url: `${HUB}/user/alice/api/contents/x.png`,
      data: { type: 'file', format: 'base64', content: bytes.toString('base64') },
    });
  });

  it('renames with PATCH and deletes with DELETE', async () => {
    const connection = await connected();
    request.mockResolvedValueOnce(ok({ name: 'b' }));
    await connection.rename('/dir/a.txt', '/dir/b c.txt');
    expect(lastConfig()).toMatchObject({
      method: 'PATCH',
      url: `${HUB}/user/alice/api/contents/dir/a.txt`,
      data: { path: 'dir/b c.txt' },
    });

    request.mockResolvedValueOnce({ ...ok(undefined), status: 204 });
    await connection.delete('/dir/b c.txt');
    expect(lastConfig()).toMatchObject({
      method: 'DELETE',
      url: `${HUB}/user/alice/api/contents/dir/b%20c.txt`,
    });
  });

  it('gets metadata without content and lists folders', async () => {
    const connection = await connected();
    request.mockResolvedValueOnce(ok({ name: 'a', type: 'file' }));
    await connection.getMetadata('/a');
    expect(lastConfig().params).toEqual({ content: 0 });

    request.mockResolvedValueOnce(ok({ type: 'file', content: 'x' }));
    await expect(connection.listDirectory('/a')).rejects.toMatchObject({ kind: 'notADirectory' });
  });

  it('refuses dot segments before sending anything', async () => {
    const connection = await connected();
    request.mockClear();
    await expect(connection.readFile('/../../hub/api/users')).rejects.toMatchObject({
      kind: 'badPath',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses file operations when not connected', async () => {
    const connection = new JupyterHubConnection({ hubUrl: HUB, token: TOKEN });
    await expect(connection.listDirectory('/')).rejects.toMatchObject({ kind: 'notConnected' });
    expect(request).not.toHaveBeenCalled();
  });

  it('signals a token that stops working once, and keeps 403 separate', async () => {
    const connection = await connected();
    const listener = jest.fn();
    connection.onDidFailAuthentication(listener);

    request.mockRejectedValueOnce(httpError(403, { message: 'Forbidden' }));
    await expect(connection.readFile('/private.txt')).rejects.toMatchObject({ kind: 'forbidden' });
    expect(connection.isActive()).toBe(true);
    expect(listener).not.toHaveBeenCalled();

    request.mockRejectedValueOnce(httpError(401));
    await expect(connection.readFile('/a.txt')).rejects.toMatchObject({ kind: 'auth' });
    expect(connection.isActive()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('never writes the token to the log', async () => {
    const connection = await connected();
    request.mockRejectedValueOnce(httpError(500, { message: 'boom' }));
    await expect(connection.readFile('/a.txt')).rejects.toThrow();

    const lines = mockVscode.__allLogLines();
    expect(lines.some(line => line.includes('/user/alice/api/contents/a.txt'))).toBe(true);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });
});

describe('JupyterHubConnection (real HTTP)', () => {
  type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
  const servers: http.Server[] = [];
  const savedProxy: Record<string, string | undefined> = {};

  async function listen(handler: Handler): Promise<string> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  beforeAll(() => {
    for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) {
      savedProxy[name] = process.env[name];
      delete process.env[name];
    }
  });

  afterAll(async () => {
    for (const [name, value] of Object.entries(savedProxy)) {
      if (value !== undefined) {
        process.env[name] = value;
      }
    }
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  });

  it('does not follow a redirect, so the token never reaches the other host', async () => {
    const otherHostRequests: http.IncomingHttpHeaders[] = [];
    const other = await listen((req, res) => {
      otherHostRequests.push(req.headers);
      res.end('{}');
    });
    const hub = await listen((_req, res) => {
      res.writeHead(302, { Location: `${other}/steal` });
      res.end();
    });

    const result = await new JupyterHubConnection({ hubUrl: hub, token: TOKEN }).connect();

    expect(result).toMatchObject({ status: 'failed', error: { kind: 'redirect', status: 302 } });
    expect(otherHostRequests).toHaveLength(0);
  });

  it('connects and reads a file end to end, with the path encoded on the wire', async () => {
    const seen: { url?: string; auth?: string }[] = [];
    const hub = await listen((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/hub/api/user') {
        res.end(
          JSON.stringify({ name: 'alice', servers: { '': { ready: true, url: '/user/alice/' } } })
        );
      } else if (req.url?.startsWith('/user/alice/api/contents/my%20notes%23.txt?')) {
        res.end(
          JSON.stringify({ format: 'base64', content: Buffer.from('hello').toString('base64') })
        );
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'nope' }));
      }
    });

    const connection = new JupyterHubConnection({ hubUrl: hub, token: TOKEN });
    await expect(connection.connect()).resolves.toMatchObject({ status: 'connected' });
    const bytes = await connection.readFile('/my notes#.txt');

    expect(Buffer.from(bytes).toString()).toBe('hello');
    expect(seen.map(entry => entry.auth)).toEqual([`token ${TOKEN}`, `token ${TOKEN}`]);
    expect(seen[1].url).toBe(
      '/user/alice/api/contents/my%20notes%23.txt?type=file&format=base64&content=1'
    );
  });
});
