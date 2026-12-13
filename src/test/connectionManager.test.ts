import * as vscode from 'vscode';
import { ConnectionManager, ConnectionProfile } from '../jupyterHub/connectionManager';
import { JupyterHubError } from '../jupyterHub/errors';
import type { ConnectResult } from '../jupyterHub/jupyterHubConnection';
import type { RunningServer } from '../jupyterHub/servers';
import { mockVscode } from './mockVscode';

// ---- A stand-in for JupyterHubConnection whose connect() results tests control ----

interface MockConnection {
  options: { hubUrl: string; token: string };
  preferred?: string;
  server?: RunningServer;
  active: boolean;
  failAuth(): void;
}

const mockConnectResults: ConnectResult[] = [];
const mockConnections: MockConnection[] = [];

jest.mock('../jupyterHub/jupyterHubConnection', () => {
  const { EventEmitter } = jest.requireActual('./vscode-mock');
  class FakeConnection {
    active = false;
    preferred?: string;
    server?: RunningServer;
    private readonly emitter = new EventEmitter();
    readonly onDidFailAuthentication = this.emitter.event;
    constructor(readonly options: { hubUrl: string; token: string }) {
      mockConnections.push(this as unknown as MockConnection);
    }
    async connect(preferred?: string) {
      this.preferred = preferred;
      const result = mockConnectResults.shift();
      if (!result) {
        throw new Error('test did not queue a connect result');
      }
      if (result.status === 'connected') {
        this.server = result.server;
        this.active = true;
      }
      return result;
    }
    useServer(server: RunningServer) {
      this.server = server;
      this.active = true;
    }
    isActive() {
      return this.active;
    }
    disconnect() {
      this.active = false;
    }
    dispose() {
      this.active = false;
    }
    failAuth() {
      this.active = false;
      this.emitter.fire();
    }
  }
  return { JupyterHubConnection: FakeConnection };
});

// ---- Helpers ----

type MockContext = vscode.ExtensionContext & {
  secrets: { values: Map<string, string>; failStores: boolean };
};

const KEY = ConnectionManager.CONNECTIONS_KEY;
const LAST = ConnectionManager.LAST_CONNECTION_ID;
const tokenKey = (id: string) => `${ConnectionManager.TOKEN_KEY_PREFIX}${id}`;

const server = (name: string): RunningServer => ({
  name,
  label: name || 'Default server',
  baseUrl: `https://hub.example.com/user/alice/${name ? `${name}/` : ''}`,
});
const connected = (name = '', username = 'alice'): ConnectResult => ({
  status: 'connected',
  username,
  server: server(name),
});

const window = mockVscode.window;

function newContext(): MockContext {
  return new mockVscode.ExtensionContext() as unknown as MockContext;
}

function statusBar() {
  const results = window.createStatusBarItem.mock.results;
  return results[results.length - 1].value;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('ConnectionManager', () => {
  let context: MockContext;
  let manager: ConnectionManager;

  const work: ConnectionProfile = { id: 'c1', name: 'Work', serverUrl: 'https://hub.example.com' };
  const lab: ConnectionProfile = { id: 'c2', name: 'Lab', serverUrl: 'https://lab.example.com' };

  async function saveProfiles(...profiles: Array<ConnectionProfile & { token?: string }>) {
    await context.globalState.update(KEY, profiles);
    for (const profile of profiles) {
      if (!('token' in profile)) {
        await context.secrets.store(tokenKey(profile.id), `token-${profile.id}`);
      }
    }
  }

  const stored = () => context.globalState.get<Record<string, unknown>[]>(KEY, []) ?? [];

  beforeEach(() => {
    mockConnectResults.length = 0;
    mockConnections.length = 0;
    context = newContext();
    manager = new ConnectionManager(context);
  });

  afterEach(() => {
    manager.dispose();
    expect(mockConnectResults).toHaveLength(0);
  });

  describe('migrateLegacyTokens', () => {
    it('moves plain-text tokens into secret storage and normalises URLs', async () => {
      await context.globalState.update(KEY, [
        { id: 'c1', name: 'Work', serverUrl: 'hub.example.com/', token: 'secret-1' },
        { id: 'c2', name: 'Lab', serverUrl: 'https://lab.example.com', token: '' },
        { nonsense: true },
      ]);

      await manager.migrateLegacyTokens();

      expect(context.secrets.values.get(tokenKey('c1'))).toBe('secret-1');
      expect(context.secrets.values.has(tokenKey('c2'))).toBe(false);
      expect(stored()).toEqual([
        { id: 'c1', name: 'Work', serverUrl: 'https://hub.example.com' },
        { id: 'c2', name: 'Lab', serverUrl: 'https://lab.example.com' },
      ]);
      expect(JSON.stringify(stored())).not.toContain('secret-1');

      // Running again changes nothing.
      await manager.migrateLegacyTokens();
      expect(stored()).toHaveLength(2);
    });

    it('keeps the token where it was if secret storage fails, and still uses it', async () => {
      await context.globalState.update(KEY, [{ ...work, token: 'secret-1' }]);
      context.secrets.failStores = true;

      await manager.migrateLegacyTokens();

      expect(stored()[0].token).toBe('secret-1');
      context.secrets.failStores = false;

      mockConnectResults.push(connected());
      await expect(manager.connect(manager.getProfiles()[0])).resolves.toBe(true);
      expect(mockConnections[0].options.token).toBe('secret-1');
      // Saving after the successful connect moved it out of globalState.
      expect(stored()[0].token).toBeUndefined();
      expect(context.secrets.values.get(tokenKey('c1'))).toBe('secret-1');
    });
  });

  describe('connect', () => {
    it('connects to a saved profile with its stored token', async () => {
      await saveProfiles(work);
      const changed = jest.fn();
      manager.onDidChangeConnection(changed);
      mockConnectResults.push(connected('gpu'));

      await expect(manager.connect(work)).resolves.toBe(true);

      expect(mockConnections[0].options).toEqual({ hubUrl: work.serverUrl, token: 'token-c1' });
      expect(manager.isConnected()).toBe(true);
      expect(changed).toHaveBeenCalled();
      expect(stored()[0]).toMatchObject({ id: 'c1', username: 'alice', serverName: 'gpu' });
      expect(context.globalState.get(LAST)).toBe('c1');
      expect(statusBar().text).toBe('$(link) JupyterHub: alice/gpu');
      expect(statusBar().command).toBe('jupyterhub-remote-file-explorer.showConnectionStatus');
    });

    it('updates the profile it connected to, not the last used one', async () => {
      await saveProfiles(work, lab);
      await context.globalState.update(LAST, 'c2');
      mockConnectResults.push(connected('', 'bob'));

      await manager.connect(work);

      expect(stored().find(p => p.id === 'c1')).toMatchObject({ username: 'bob' });
      expect(stored().find(p => p.id === 'c2')?.username).toBeUndefined();
      expect(context.globalState.get(LAST)).toBe('c1');
    });

    it('asks for the server again next time with the remembered name', async () => {
      await saveProfiles({ ...work, serverName: 'gpu' });
      mockConnectResults.push(connected('gpu'));
      await manager.connect(manager.getProfiles()[0]);
      expect(mockConnections[0].preferred).toBe('gpu');
    });

    it('creates and saves a new connection with the token in secret storage only', async () => {
      window.showInputBox
        .mockResolvedValueOnce('hub.example.com/hub/home')
        .mockResolvedValueOnce('  new-token  ')
        .mockResolvedValueOnce('My Hub');
      window.showQuickPick.mockResolvedValueOnce({ label: 'Save connection', save: true });
      mockConnectResults.push(connected());

      await expect(manager.connect()).resolves.toBe(true);

      expect(mockConnections[0].options).toEqual({
        hubUrl: 'https://hub.example.com',
        token: 'new-token',
      });
      const [profile] = stored();
      expect(profile).toMatchObject({
        name: 'My Hub',
        serverUrl: 'https://hub.example.com',
        username: 'alice',
      });
      expect(context.secrets.values.get(tokenKey(profile.id as string))).toBe('new-token');
      expect(JSON.stringify(stored())).not.toContain('new-token');
    });

    it("stores nothing for a connection the user doesn't save", async () => {
      window.showInputBox
        .mockResolvedValueOnce('https://hub.example.com')
        .mockResolvedValueOnce('tok')
        .mockResolvedValueOnce('Temp');
      window.showQuickPick.mockResolvedValueOnce({ label: "Don't save", save: false });
      mockConnectResults.push(connected());

      await expect(manager.connect()).resolves.toBe(true);

      expect(stored()).toEqual([]);
      expect(context.secrets.values.size).toBe(0);
      expect(manager.isConnected()).toBe(true);
    });

    it('warns before sending a token over plain HTTP', async () => {
      window.showInputBox.mockResolvedValueOnce('http://hub.example.com');
      window.showWarningMessage.mockResolvedValueOnce(undefined);

      await expect(manager.connect()).resolves.toBe(false);

      expect(window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('unencrypted'),
        expect.objectContaining({ modal: true }),
        'Connect Anyway'
      );
      expect(window.showInputBox).toHaveBeenCalledTimes(1);
      expect(mockConnections).toHaveLength(0);
    });

    it('lets the user pick between running servers and remembers the choice', async () => {
      await saveProfiles(work);
      mockConnectResults.push({
        status: 'chooseServer',
        username: 'alice',
        servers: [server('a'), server('b')],
      });
      window.showQuickPick.mockImplementationOnce(
        async (items: unknown) => (items as { server: RunningServer }[])[1]
      );

      await expect(manager.connect(work)).resolves.toBe(true);

      expect(mockConnections[0].server?.name).toBe('b');
      expect(stored()[0]).toMatchObject({ serverName: 'b' });
    });

    it('offers to open the hub when no server is running', async () => {
      await saveProfiles(work);
      mockConnectResults.push({
        status: 'serverNotRunning',
        username: 'alice',
        hubHomeUrl: 'https://hub.example.com/hub/home',
      });
      window.showWarningMessage.mockResolvedValueOnce('Open JupyterHub');

      await expect(manager.connect(work)).resolves.toBe(false);

      expect(mockVscode.env.openExternal).toHaveBeenCalledWith(
        expect.objectContaining({ scheme: 'https', path: '/hub/home' })
      );
      expect(manager.isConnected()).toBe(false);
      expect(stored()[0]).toMatchObject({ username: 'alice' });
    });

    it('asks for a new token when the hub rejects the saved one', async () => {
      await saveProfiles(work);
      mockConnectResults.push(
        { status: 'failed', error: new JupyterHubError('auth', 'rejected', 401) },
        connected()
      );
      window.showErrorMessage.mockResolvedValueOnce('Enter New Token');
      window.showInputBox.mockResolvedValueOnce('fresh-token');

      await expect(manager.connect(work)).resolves.toBe(true);

      expect(mockConnections[1].options.token).toBe('fresh-token');
      expect(context.secrets.values.get(tokenKey('c1'))).toBe('fresh-token');
      expect(stored()).toHaveLength(1);
    });

    it('explains certificate errors instead of offering to turn checks off', async () => {
      await saveProfiles(work);
      mockConnectResults.push({
        status: 'failed',
        error: new JupyterHubError('tls', 'self-signed certificate'),
      });
      window.showErrorMessage.mockResolvedValueOnce('Open Settings');

      await expect(manager.connect(work)).resolves.toBe(false);

      const [, options, ...buttons] = window.showErrorMessage.mock.calls[0];
      expect(options).toMatchObject({ modal: true });
      expect(buttons).toEqual(['Open Settings']);
      // Nothing flips the setting on the user's behalf.
      const configurations = mockVscode.workspace.getConfiguration.mock.results.map(r => r.value);
      expect(configurations.flatMap(c => c.update.mock.calls)).toEqual([]);
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'workbench.action.openSettings',
        'jupyterhub.allowSelfSignedCertificates'
      );
    });
  });

  describe('an expired token mid-session', () => {
    it('asks once, keeps the saved connection, and reconnects with the new token', async () => {
      await saveProfiles(work);
      mockConnectResults.push(connected());
      await manager.connect(work);

      let answer: (value: string | undefined) => void = () => undefined;
      window.showWarningMessage.mockImplementationOnce(
        () => new Promise<string | undefined>(resolve => (answer = resolve))
      );
      window.showInputBox.mockResolvedValueOnce('fresh-token');
      mockConnectResults.push(connected());

      // Several requests fail at once.
      mockConnections[0].failAuth();
      mockConnections[0].failAuth();
      await flush();

      expect(window.showWarningMessage).toHaveBeenCalledTimes(1);
      expect(manager.isConnected()).toBe(false);
      expect(stored()).toHaveLength(1);
      expect(context.secrets.values.get(tokenKey('c1'))).toBe('token-c1');

      answer('Enter New Token');
      await flush();
      await flush();

      expect(manager.isConnected()).toBe(true);
      expect(context.secrets.values.get(tokenKey('c1'))).toBe('fresh-token');
    });
  });

  describe('connectToLast', () => {
    it('reconnects without prompting', async () => {
      await saveProfiles(work, lab);
      await context.globalState.update(LAST, 'c2');
      mockConnectResults.push(connected());

      await expect(manager.connectToLast()).resolves.toBe(true);

      expect(mockConnections[0].options.hubUrl).toBe(lab.serverUrl);
      expect(window.showQuickPick).not.toHaveBeenCalled();
      expect(window.showInputBox).not.toHaveBeenCalled();
    });

    it('does nothing without a last connection or token', async () => {
      await expect(manager.connectToLast()).resolves.toBe(false);
      await context.globalState.update(KEY, [work]);
      await context.globalState.update(LAST, 'c1');
      await expect(manager.connectToLast()).resolves.toBe(false);
      expect(window.showInputBox).not.toHaveBeenCalled();
    });
  });

  describe('forgetting and tokens', () => {
    it('forgets the active connection and its token after confirming', async () => {
      await saveProfiles(work, lab);
      mockConnectResults.push(connected());
      await manager.connect(work);
      window.showWarningMessage.mockResolvedValueOnce('Forget');

      await manager.forgetCredentials();

      expect(manager.isConnected()).toBe(false);
      expect(stored().map(p => p.id)).toEqual(['c2']);
      expect(context.secrets.values.has(tokenKey('c1'))).toBe(false);
      expect(context.secrets.values.has(tokenKey('c2'))).toBe(true);
      expect(context.globalState.get(LAST)).toBeUndefined();
      expect(statusBar().command).toBe('jupyterhub-remote-file-explorer.connect');
    });

    it('keeps everything when the user cancels', async () => {
      await saveProfiles(work);
      mockConnectResults.push(connected());
      await manager.connect(work);
      window.showWarningMessage.mockResolvedValueOnce(undefined);

      await manager.forgetCredentials();

      expect(manager.isConnected()).toBe(true);
      expect(stored()).toHaveLength(1);
    });

    it('lets the user choose a different server for a saved connection', async () => {
      await saveProfiles({ ...work, serverName: 'gpu' });
      window.showQuickPick
        .mockImplementationOnce(async (items: unknown) => (items as unknown[])[0])
        .mockImplementationOnce(async (items: unknown) =>
          (items as { action: string }[]).find(item => item.action === 'server')
        )
        .mockImplementationOnce(
          async (items: unknown) => (items as { server: RunningServer }[])[0]
        );
      mockConnectResults.push({
        status: 'chooseServer',
        username: 'alice',
        servers: [server('a'), server('gpu')],
      });

      await manager.manageConnections();

      expect(mockConnections[0].preferred).toBeUndefined();
      expect(mockConnections[0].server?.name).toBe('a');
      expect(stored()[0]).toMatchObject({ serverName: 'a' });
    });

    it('updates the token of the active connection', async () => {
      await saveProfiles(work);
      mockConnectResults.push(connected(), connected());
      await manager.connect(work);
      window.showInputBox.mockResolvedValueOnce('rotated');

      await expect(manager.updateToken()).resolves.toBe(true);

      expect(mockConnections[1].options.token).toBe('rotated');
      expect(context.secrets.values.get(tokenKey('c1'))).toBe('rotated');
    });
  });
});
