import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { getLog } from '../log';
import { showTransientMessage } from '../ui';
import { JupyterHubError } from './errors';
import { ConnectResult, JupyterHubConnection } from './jupyterHubConnection';
import { isUnencryptedRemote, normalizeHubUrl } from './paths';
import { RunningServer } from './servers';

/** A saved connection. The token is kept separately, in SecretStorage. */
export interface ConnectionProfile {
  id: string;
  name: string;
  /** Normalised hub URL, see normalizeHubUrl */
  serverUrl: string;
  username?: string;
  /** Server to use: '' for the default server, undefined until one has been chosen */
  serverName?: string;
}

/** Versions before 1.1.0 kept the token inside the profile in globalState. */
type StoredProfile = ConnectionProfile & { token?: unknown };

interface Session {
  profile: ConnectionProfile;
  /** Whether the profile and its token are saved for next time */
  saved: boolean;
  token: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isProfile(value: unknown): value is StoredProfile {
  const profile = value as StoredProfile;
  return (
    !!profile &&
    typeof profile.id === 'string' &&
    typeof profile.name === 'string' &&
    typeof profile.serverUrl === 'string'
  );
}

/**
 * Owns saved connections, their tokens, and the active {@link JupyterHubConnection}.
 * All connection prompts and messages live here.
 */
export class ConnectionManager implements vscode.Disposable {
  static readonly CONNECTIONS_KEY = 'jupyterhub.connections';
  static readonly LAST_CONNECTION_ID = 'jupyterhub.lastConnectionId';
  static readonly TOKEN_KEY_PREFIX = 'jupyterhub.token.';

  private _connection: JupyterHubConnection | undefined;
  private session: Session | undefined;
  private authListener: vscode.Disposable | undefined;
  private authPromptOpen = false;
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly changeEmitter = new vscode.EventEmitter<void>();

  /** Fires when the extension connects, disconnects or loses its session. */
  readonly onDidChangeConnection = this.changeEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.updateStatusBar();
  }

  get connection(): JupyterHubConnection | undefined {
    return this._connection;
  }

  isConnected(): boolean {
    return this._connection?.isActive() === true;
  }

  dispose(): void {
    this.closeConnection();
    this.statusBarItem.dispose();
    this.changeEmitter.dispose();
  }

  // ---- Saved profiles and tokens ----

  /**
   * Moves tokens saved by versions before 1.1.0 from globalState (plain text on
   * disk) into SecretStorage. Each token is stored before it is removed from
   * globalState, so a failure loses nothing; running it again is harmless.
   */
  async migrateLegacyTokens(): Promise<void> {
    const stored = this.context.globalState.get<unknown[]>(ConnectionManager.CONNECTIONS_KEY, []);
    if (!Array.isArray(stored) || !stored.some(entry => isProfile(entry) && 'token' in entry)) {
      return;
    }

    const migrated: StoredProfile[] = [];
    let moved = 0;
    for (const entry of stored) {
      if (!isProfile(entry)) {
        continue;
      }
      const { token, ...profile } = entry;
      try {
        profile.serverUrl = normalizeHubUrl(profile.serverUrl);
      } catch {
        // Keep the URL as it was; connecting will report the problem.
      }

      if (typeof token === 'string' && token !== '') {
        try {
          await this.context.secrets.store(this.tokenKey(profile.id), token);
          moved++;
          migrated.push(profile);
        } catch (error) {
          getLog().error(
            `Could not move the token for "${profile.name}" to secret storage: ${errorMessage(error)}`
          );
          migrated.push(entry);
        }
      } else {
        migrated.push(profile);
      }
    }

    await this.context.globalState.update(ConnectionManager.CONNECTIONS_KEY, migrated);
    getLog().info(`Moved ${moved} saved token(s) to secret storage.`);
  }

  /** Stored entries as saved, including any legacy token that could not be migrated. */
  private getStoredProfiles(): StoredProfile[] {
    const stored = this.context.globalState.get<unknown[]>(ConnectionManager.CONNECTIONS_KEY, []);
    return Array.isArray(stored) ? stored.filter(isProfile) : [];
  }

  getProfiles(): ConnectionProfile[] {
    return this.getStoredProfiles().map(({ token: _token, ...profile }) => profile);
  }

  private getLastProfile(): ConnectionProfile | undefined {
    const lastId = this.context.globalState.get<string>(ConnectionManager.LAST_CONNECTION_ID);
    return lastId ? this.getProfiles().find(profile => profile.id === lastId) : undefined;
  }

  private tokenKey(profileId: string): string {
    return `${ConnectionManager.TOKEN_KEY_PREFIX}${profileId}`;
  }

  private async getToken(profileId: string): Promise<string | undefined> {
    const secret = await this.context.secrets.get(this.tokenKey(profileId));
    if (secret) {
      return secret;
    }
    // A token whose migration failed is still in globalState.
    const legacy = this.getStoredProfiles().find(profile => profile.id === profileId)?.token;
    return typeof legacy === 'string' && legacy !== '' ? legacy : undefined;
  }

  /** Stores the token, then the profile (without any token) as the last used one. */
  private async saveProfile(profile: ConnectionProfile, token: string): Promise<void> {
    await this.context.secrets.store(this.tokenKey(profile.id), token);

    const clean: ConnectionProfile = {
      id: profile.id,
      name: profile.name,
      serverUrl: profile.serverUrl,
      username: profile.username,
      serverName: profile.serverName,
    };
    const profiles = this.getStoredProfiles();
    const index = profiles.findIndex(existing => existing.id === profile.id);
    if (index >= 0) {
      profiles[index] = clean;
    } else {
      profiles.push(clean);
    }

    await this.context.globalState.update(ConnectionManager.CONNECTIONS_KEY, profiles);
    await this.context.globalState.update(ConnectionManager.LAST_CONNECTION_ID, profile.id);
  }

  private async deleteProfile(profileId: string): Promise<void> {
    const profiles = this.getStoredProfiles().filter(profile => profile.id !== profileId);
    await this.context.globalState.update(ConnectionManager.CONNECTIONS_KEY, profiles);
    await this.context.secrets.delete(this.tokenKey(profileId));

    if (this.context.globalState.get<string>(ConnectionManager.LAST_CONNECTION_ID) === profileId) {
      await this.context.globalState.update(ConnectionManager.LAST_CONNECTION_ID, undefined);
    }
  }

  // ---- Connecting ----

  /** Connects to `profile`, or asks which server to connect to. */
  async connect(profile?: ConnectionProfile): Promise<boolean> {
    const session = profile ? await this.sessionFor(profile) : await this.pickSession();
    return session ? this.establish(session) : false;
  }

  /** For `jupyterhub.autoConnect`: reconnects to the last used server without prompting. */
  async connectToLast(): Promise<boolean> {
    const profile = this.getLastProfile();
    const token = profile ? await this.getToken(profile.id) : undefined;
    if (!profile || !token) {
      return false;
    }
    return this.establish({ profile, saved: true, token });
  }

  /** Asks for a new token for the active connection (or a saved one) and reconnects. */
  async updateToken(profile?: ConnectionProfile): Promise<boolean> {
    let session = profile ? undefined : this.session;
    if (!session) {
      const target = profile ?? (await this.pickProfile('Update the token for which connection?'));
      if (!target) {
        return false;
      }
      session = { profile: target, saved: true, token: '' };
    }

    const token = await this.promptForToken(session.profile.serverUrl);
    return token ? this.establish({ ...session, token }) : false;
  }

  disconnect(options: { quiet?: boolean } = {}): void {
    if (!this._connection) {
      return;
    }
    this.closeConnection();
    this.updateStatusBar();
    this.changeEmitter.fire();
    if (!options.quiet) {
      showTransientMessage('Disconnected from JupyterHub');
    }
  }

  private closeConnection(): void {
    this.authListener?.dispose();
    this.authListener = undefined;
    this._connection?.dispose();
    this._connection = undefined;
    this.session = undefined;
  }

  private async sessionFor(profile: ConnectionProfile): Promise<Session | undefined> {
    const token =
      (await this.getToken(profile.id)) ?? (await this.promptForToken(profile.serverUrl));
    return token ? { profile, saved: true, token } : undefined;
  }

  private async pickSession(): Promise<Session | undefined> {
    const profiles = this.getProfiles();
    if (profiles.length > 0) {
      const lastId = this.context.globalState.get<string>(ConnectionManager.LAST_CONNECTION_ID);
      const items: Array<vscode.QuickPickItem & { profile?: ConnectionProfile }> = profiles
        .map(profile => ({
          label: profile.name,
          description: profile.serverUrl,
          detail: profile.username
            ? `User ${profile.username}${profile.serverName ? `, server ${profile.serverName}` : ''}`
            : undefined,
          profile,
        }))
        .sort((a, b) => Number(b.profile.id === lastId) - Number(a.profile.id === lastId));
      items.push({ label: '$(add) New connection…', description: 'Add a JupyterHub server' });

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a JupyterHub server',
        ignoreFocusOut: true,
      });
      if (!picked) {
        return undefined;
      }
      if (picked.profile) {
        return this.sessionFor(picked.profile);
      }
    }
    return this.promptForNewConnection();
  }

  private async promptForNewConnection(): Promise<Session | undefined> {
    const address = await vscode.window.showInputBox({
      title: 'Connect to JupyterHub',
      prompt: 'Address of your JupyterHub',
      placeHolder: 'https://hub.example.com',
      ignoreFocusOut: true,
      validateInput: value => {
        try {
          normalizeHubUrl(value);
          return undefined;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
    if (address === undefined) {
      return undefined;
    }

    const serverUrl = normalizeHubUrl(address);
    if (isUnencryptedRemote(serverUrl)) {
      const choice = await vscode.window.showWarningMessage(
        `${serverUrl} uses plain HTTP, so your API token would be sent unencrypted.`,
        {
          modal: true,
          detail:
            'Use an https:// address unless you trust every network between you and this server.',
        },
        'Connect Anyway'
      );
      if (choice !== 'Connect Anyway') {
        return undefined;
      }
    }

    const token = await this.promptForToken(serverUrl);
    if (!token) {
      return undefined;
    }

    const name = await vscode.window.showInputBox({
      title: 'Connect to JupyterHub',
      prompt: 'Name for this connection',
      value: hostOf(serverUrl),
      ignoreFocusOut: true,
    });
    if (name === undefined) {
      return undefined;
    }

    const save = await vscode.window.showQuickPick(
      [
        {
          label: 'Save connection',
          description: "The token goes in your operating system's credential store",
          save: true,
        },
        { label: "Don't save", description: 'Use it for this session only', save: false },
      ],
      { placeHolder: 'Save this connection for next time?', ignoreFocusOut: true }
    );
    if (!save) {
      return undefined;
    }

    return {
      profile: {
        id: `connection-${randomUUID()}`,
        name: name.trim() || hostOf(serverUrl),
        serverUrl,
      },
      saved: save.save,
      token,
    };
  }

  private async promptForToken(serverUrl: string): Promise<string | undefined> {
    const token = await vscode.window.showInputBox({
      title: `API token for ${hostOf(serverUrl)}`,
      prompt: `Create a token on the hub's Token page: ${serverUrl}/hub/token`,
      password: true,
      ignoreFocusOut: true,
      validateInput: value => (value.trim() ? undefined : 'Enter the token.'),
    });
    return token?.trim() || undefined;
  }

  private async establish(session: Session): Promise<boolean> {
    this.disconnect({ quiet: true });

    const connection = new JupyterHubConnection({
      hubUrl: session.profile.serverUrl,
      token: session.token,
    });
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: `Connecting to ${hostOf(session.profile.serverUrl)}`,
      },
      () => connection.connect(session.profile.serverName)
    );

    return this.handleConnectResult(connection, session, result);
  }

  private async handleConnectResult(
    connection: JupyterHubConnection,
    session: Session,
    result: ConnectResult
  ): Promise<boolean> {
    switch (result.status) {
      case 'connected':
        return this.activate(connection, session, result.username, result.server);

      case 'chooseServer': {
        const server = await this.pickServer(result.servers);
        if (!server) {
          connection.dispose();
          return false;
        }
        connection.useServer(server);
        return this.activate(connection, session, result.username, server);
      }

      case 'serverNotRunning': {
        connection.dispose();
        // The token works, so keep the connection for next time.
        await this.remember({
          ...session,
          profile: { ...session.profile, username: result.username },
        });
        const choice = await vscode.window.showWarningMessage(
          `No Jupyter server is running for ${result.username}. Start one from JupyterHub, then connect again.`,
          'Open JupyterHub'
        );
        if (choice === 'Open JupyterHub') {
          await vscode.env.openExternal(vscode.Uri.parse(result.hubHomeUrl));
        }
        return false;
      }

      case 'unsupported':
        connection.dispose();
        void vscode.window.showErrorMessage(result.message);
        return false;

      case 'failed':
        connection.dispose();
        return this.handleConnectFailure(session, result.error);
    }
  }

  private async activate(
    connection: JupyterHubConnection,
    session: Session,
    username: string,
    server: RunningServer
  ): Promise<boolean> {
    const active: Session = {
      ...session,
      profile: { ...session.profile, username, serverName: server.name },
    };
    await this.remember(active);

    this._connection = connection;
    this.session = active;
    this.authListener = connection.onDidFailAuthentication(() => void this.handleAuthFailure());
    this.updateStatusBar();
    this.changeEmitter.fire();

    const where = server.name ? ` (${server.label})` : '';
    showTransientMessage(`Connected to ${hostOf(active.profile.serverUrl)} as ${username}${where}`);
    return true;
  }

  /** Saves the profile and token when the user chose to keep this connection. */
  private async remember(session: Session): Promise<void> {
    if (!session.saved) {
      return;
    }
    try {
      await this.saveProfile(session.profile, session.token);
    } catch (error) {
      getLog().error(`Could not save connection "${session.profile.name}": ${errorMessage(error)}`);
      void vscode.window.showWarningMessage(
        `Connected, but the connection could not be saved: ${errorMessage(error)}`
      );
    }
  }

  private async pickServer(servers: RunningServer[]): Promise<RunningServer | undefined> {
    const picked = await vscode.window.showQuickPick(
      servers.map(server => ({
        label: server.label,
        description: new URL(server.baseUrl).pathname,
        server,
      })),
      {
        placeHolder:
          'Several of your Jupyter servers are running. Which one should the explorer use?',
        ignoreFocusOut: true,
      }
    );
    return picked?.server;
  }

  private async handleConnectFailure(session: Session, error: JupyterHubError): Promise<boolean> {
    const host = hostOf(session.profile.serverUrl);

    if (error.kind === 'auth') {
      const choice = await vscode.window.showErrorMessage(
        `${host} rejected the API token. It may have expired or been revoked.`,
        'Enter New Token'
      );
      if (choice === 'Enter New Token') {
        const token = await this.promptForToken(session.profile.serverUrl);
        if (token) {
          return this.establish({ ...session, token });
        }
      }
      return false;
    }

    if (error.kind === 'tls') {
      const choice = await vscode.window.showErrorMessage(
        `Could not verify the TLS certificate of ${host}.`,
        {
          modal: true,
          detail:
            `${error.message}\n\n` +
            "If the hub uses a certificate from your organisation's own certificate authority, add that CA to your operating system's trust store; VS Code picks it up automatically.\n\n" +
            'As a last resort, the setting "JupyterHub: Allow Self Signed Certificates" turns off certificate checks for this extension. Anyone on the network between you and the hub could then read your token.',
        },
        'Open Settings'
      );
      if (choice === 'Open Settings') {
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          'jupyterhub.allowSelfSignedCertificates'
        );
      }
      return false;
    }

    void vscode.window.showErrorMessage(`Could not connect to ${host}: ${error.message}`);
    return false;
  }

  /** The token stopped working mid-session. Asks once, however many requests failed. */
  private async handleAuthFailure(): Promise<void> {
    const session = this.session;
    if (this.authPromptOpen || !session) {
      return;
    }
    this.authPromptOpen = true;
    try {
      this.closeConnection();
      this.updateStatusBar();
      this.changeEmitter.fire();

      const choice = await vscode.window.showWarningMessage(
        `JupyterHub rejected the API token for "${session.profile.name}". It may have expired or been revoked.`,
        'Enter New Token'
      );
      if (choice === 'Enter New Token') {
        const token = await this.promptForToken(session.profile.serverUrl);
        if (token) {
          await this.establish({ ...session, token });
        }
      }
    } finally {
      this.authPromptOpen = false;
    }
  }

  // ---- Managing saved connections ----

  private async pickProfile(placeHolder: string): Promise<ConnectionProfile | undefined> {
    const profiles = this.getProfiles();
    if (profiles.length === 0) {
      void vscode.window.showInformationMessage('There are no saved JupyterHub connections.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      profiles.map(profile => ({ label: profile.name, description: profile.serverUrl, profile })),
      { placeHolder, ignoreFocusOut: true }
    );
    return picked?.profile;
  }

  /** Forgets the active saved connection, or asks which one to forget. */
  async forgetCredentials(): Promise<void> {
    const profile =
      this.session?.saved === true
        ? this.session.profile
        : await this.pickProfile('Forget which saved connection?');
    if (profile) {
      await this.forget(profile);
    }
  }

  private async forget(profile: ConnectionProfile): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      `Forget the saved connection "${profile.name}"?`,
      {
        modal: true,
        detail:
          "Its API token is removed from this computer. The token stays valid on the hub; revoke it on the hub's Token page if you no longer need it.",
      },
      'Forget'
    );
    if (choice !== 'Forget') {
      return;
    }

    if (this.session?.profile.id === profile.id) {
      this.disconnect({ quiet: true });
    }
    try {
      await this.deleteProfile(profile.id);
      showTransientMessage(`Forgot "${profile.name}"`);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not forget "${profile.name}": ${errorMessage(error)}`
      );
    }
  }

  async manageConnections(): Promise<void> {
    const profile = await this.pickProfile('Select a saved connection');
    if (!profile) {
      return;
    }

    const action = await vscode.window.showQuickPick(
      [
        { label: '$(plug) Connect', action: 'connect' as const },
        {
          label: '$(server) Choose Server',
          description: 'Pick which running server to use',
          action: 'server' as const,
        },
        { label: '$(key) Update Token', action: 'token' as const },
        { label: '$(trash) Forget', action: 'forget' as const },
      ],
      { placeHolder: profile.name, ignoreFocusOut: true }
    );

    switch (action?.action) {
      case 'connect':
        await this.connect(profile);
        break;
      case 'server':
        // Without a remembered server, the user is asked when several are running.
        await this.connect({ ...profile, serverName: undefined });
        break;
      case 'token':
        await this.updateToken(profile);
        break;
      case 'forget':
        await this.forget(profile);
        break;
    }
  }

  // ---- Status ----

  private describeActive(): string | undefined {
    if (!this.isConnected() || !this.session) {
      return undefined;
    }
    const { profile } = this.session;
    const server = profile.serverName ? ` (${profile.serverName})` : '';
    return `${hostOf(profile.serverUrl)} as ${profile.username ?? 'unknown user'}${server}`;
  }

  showConnectionStatus(): void {
    const active = this.describeActive();
    showTransientMessage(
      active ? `Connected to ${active}` : 'Not connected to a JupyterHub server',
      3000
    );
  }

  private updateStatusBar(): void {
    const item = this.statusBarItem;
    if (this.isConnected() && this.session) {
      const { profile } = this.session;
      const who = profile.serverName
        ? `${profile.username}/${profile.serverName}`
        : profile.username;
      item.text = `$(link) JupyterHub: ${who ?? 'Connected'}`;
      item.tooltip = `Connected to ${this.describeActive()}`;
      item.command = 'jupyterhub-remote-file-explorer.showConnectionStatus';
    } else {
      item.text = '$(link-external) JupyterHub: Disconnected';
      item.tooltip = 'Connect to JupyterHub';
      item.command = 'jupyterhub-remote-file-explorer.connect';
    }
    item.show();
  }
}
