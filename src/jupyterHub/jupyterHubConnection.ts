import { createHash } from 'crypto';
import * as https from 'https';
import * as vscode from 'vscode';
import axios, { AxiosRequestConfig, Method } from 'axios';
import { getLog } from '../log';
import { allowSelfSignedCertificates, connectionTimeout } from '../settings';
import { JupyterHubError, toJupyterHubError } from './errors';
import { buildContentsUrl, normalizeContentPath, splitContentPath } from './paths';
import { HubUserModel, RunningServer, resolveServer } from './servers';

/** An entry from the Jupyter Contents API. */
export interface ContentModel {
  name: string;
  path: string;
  type: 'directory' | 'file' | 'notebook';
  created?: string | null;
  last_modified?: string | null;
  size?: number | null;
  writable?: boolean;
  format?: 'text' | 'base64' | 'json' | null;
  content?: unknown;
  mimetype?: string | null;
}

/** The file operations the file system provider and tree view need. */
export interface ContentsApi {
  isActive(): boolean;
  /**
   * Identifies the hub, user and server this connection talks to. File URIs
   * carry it, so an editor opened on one server never writes to another.
   */
  connectionId(): string;
  /** Metadata only, without the file body */
  getMetadata(path: string): Promise<ContentModel>;
  listDirectory(path: string): Promise<ContentModel[]>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<ContentModel>;
  createDirectory(path: string): Promise<ContentModel>;
  rename(oldPath: string, newPath: string): Promise<ContentModel>;
  delete(path: string): Promise<void>;
}

export interface JupyterHubConnectionOptions {
  /** Normalised hub base URL, see normalizeHubUrl */
  hubUrl: string;
  token: string;
}

export type ConnectResult =
  | { status: 'connected'; username: string; server: RunningServer }
  | { status: 'chooseServer'; username: string; servers: RunningServer[] }
  | { status: 'serverNotRunning'; username: string; hubHomeUrl: string }
  | { status: 'unsupported'; username: string; message: string }
  | { status: 'failed'; error: JupyterHubError };

let insecureAgent: https.Agent | undefined;

/**
 * Agent for `jupyterhub.allowSelfSignedCertificates`. It skips certificate
 * validation for this extension's requests only, and changes nothing else
 * (TLS versions, other extensions, process environment).
 */
function selfSignedAgent(): https.Agent {
  insecureAgent ??= new https.Agent({ rejectUnauthorized: false });
  return insecureAgent;
}

function describeUrl(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return '<invalid url>';
  }
}

function decodeContent(model: ContentModel): Uint8Array {
  if (typeof model.content === 'string' && model.format === 'base64') {
    return Buffer.from(model.content, 'base64');
  }
  if (typeof model.content === 'string' && model.format === 'text') {
    return Buffer.from(model.content, 'utf8');
  }
  if (model.format === 'json') {
    return Buffer.from(JSON.stringify(model.content, null, 1), 'utf8');
  }
  throw new JupyterHubError(
    'other',
    `Unexpected content format "${model.format}" for ${model.path}.`
  );
}

/**
 * One authenticated session with a JupyterHub user server.
 *
 * Every request goes through {@link request}, which sends the token only to
 * the hub's origin, never follows redirects, and turns failures into
 * {@link JupyterHubError}s.
 */
export class JupyterHubConnection implements ContentsApi, vscode.Disposable {
  private readonly hubUrl: string;
  private readonly token: string;
  private username?: string;
  private server?: RunningServer;
  private apiBaseUrl?: string;
  private connected = false;

  private readonly authFailedEmitter = new vscode.EventEmitter<void>();
  /** Fires once when an established session gets a 401, i.e. the token stopped working. */
  readonly onDidFailAuthentication = this.authFailedEmitter.event;

  constructor(options: JupyterHubConnectionOptions) {
    this.hubUrl = options.hubUrl.replace(/\/+$/, '');
    this.token = options.token;
  }

  /**
   * Checks the token against the hub and picks the user's server.
   * Shows no UI; the caller decides what to tell the user.
   */
  async connect(preferredServerName?: string): Promise<ConnectResult> {
    let user: HubUserModel;
    try {
      user = await this.request<HubUserModel>('GET', `${this.hubUrl}/hub/api/user`);
    } catch (error) {
      return { status: 'failed', error: toJupyterHubError(error) };
    }

    if (!user || typeof user.name !== 'string' || user.name === '') {
      return {
        status: 'failed',
        error: new JupyterHubError(
          'other',
          'The address answered, but not like a JupyterHub. Check the hub URL.'
        ),
      };
    }
    this.username = user.name;

    const resolution = resolveServer(this.hubUrl, user, preferredServerName);
    switch (resolution.kind) {
      case 'resolved':
        this.useServer(resolution.server);
        return { status: 'connected', username: user.name, server: resolution.server };
      case 'choose':
        return { status: 'chooseServer', username: user.name, servers: resolution.servers };
      case 'notRunning':
        return {
          status: 'serverNotRunning',
          username: user.name,
          hubHomeUrl: resolution.hubHomeUrl,
        };
      case 'crossOrigin':
        return {
          status: 'unsupported',
          username: user.name,
          message: `This hub serves your Jupyter server from another host (${resolution.origins.join(', ')}). Hubs that use subdomains are not supported yet, so the token was not sent there.`,
        };
    }
  }

  /** Uses a server from a {@link ConnectResult} of status 'chooseServer'. */
  useServer(server: RunningServer): void {
    if (new URL(server.baseUrl).origin !== new URL(`${this.hubUrl}/`).origin) {
      throw new JupyterHubError('other', "The server is not on the hub's host.");
    }
    this.server = server;
    this.apiBaseUrl = `${server.baseUrl}api`;
    this.connected = true;
    getLog().info(`Connected to ${describeUrl(server.baseUrl)} on ${new URL(this.hubUrl).host}`);
  }

  disconnect(): void {
    this.connected = false;
  }

  dispose(): void {
    this.disconnect();
    this.authFailedEmitter.dispose();
  }

  isActive(): boolean {
    return this.connected;
  }

  connectionId(): string {
    const target = this.server?.baseUrl ?? `${this.hubUrl}/`;
    return createHash('sha256').update(target).digest('hex').slice(0, 16);
  }

  getServerInfo(): { hubUrl: string; username?: string; serverName?: string } {
    return { hubUrl: this.hubUrl, username: this.username, serverName: this.server?.name };
  }

  async getMetadata(path: string): Promise<ContentModel> {
    return this.request<ContentModel>('GET', this.contentsUrl(path), { params: { content: 0 } });
  }

  async listDirectory(path: string): Promise<ContentModel[]> {
    const model = await this.request<ContentModel>('GET', this.contentsUrl(path), {
      params: { content: 1 },
    });
    if (model.type !== 'directory' || !Array.isArray(model.content)) {
      throw new JupyterHubError('notADirectory', `${normalizeContentPath(path)} is not a folder.`);
    }
    return model.content as ContentModel[];
  }

  /** Reads the raw bytes of any file, notebooks included. */
  async readFile(path: string): Promise<Uint8Array> {
    const model = await this.request<ContentModel>('GET', this.contentsUrl(path), {
      params: { type: 'file', format: 'base64', content: 1 },
    });
    return decodeContent(model);
  }

  /** Creates or replaces a file with the given bytes. */
  async writeFile(path: string, data: Uint8Array): Promise<ContentModel> {
    return this.request<ContentModel>('PUT', this.contentsUrl(path), {
      data: { type: 'file', format: 'base64', content: Buffer.from(data).toString('base64') },
    });
  }

  async createDirectory(path: string): Promise<ContentModel> {
    return this.request<ContentModel>('PUT', this.contentsUrl(path), {
      data: { type: 'directory' },
    });
  }

  /** Renames or moves a file or folder. */
  async rename(oldPath: string, newPath: string): Promise<ContentModel> {
    return this.request<ContentModel>('PATCH', this.contentsUrl(oldPath), {
      data: { path: splitContentPath(newPath).join('/') },
    });
  }

  async delete(path: string): Promise<void> {
    await this.request<void>('DELETE', this.contentsUrl(path));
  }

  private contentsUrl(path: string): string {
    if (!this.connected || !this.apiBaseUrl) {
      throw new JupyterHubError('notConnected', 'Not connected to a JupyterHub server.');
    }
    return buildContentsUrl(this.apiBaseUrl, path);
  }

  private async request<T>(
    method: Method,
    url: string,
    options: { params?: Record<string, string | number>; data?: unknown } = {}
  ): Promise<T> {
    const config: AxiosRequestConfig = {
      method,
      url,
      params: options.params,
      data: options.data,
      headers: { Authorization: `token ${this.token}`, Accept: 'application/json' },
      timeout: connectionTimeout(),
      // Never follow redirects: the token must not travel to another host.
      maxRedirects: 0,
      responseType: 'json',
      // No agent by default, so VS Code's proxy and system certificate support applies.
      httpsAgent: allowSelfSignedCertificates() ? selfSignedAgent() : undefined,
    };

    try {
      const response = await axios.request<T>(config);
      return response.data;
    } catch (raw) {
      const error = toJupyterHubError(raw);
      getLog().warn(
        `${method} ${describeUrl(url)} failed (${error.kind}${error.status ? `, HTTP ${error.status}` : ''}): ${error.message}`
      );
      if (error.kind === 'auth' && this.connected) {
        this.connected = false;
        this.authFailedEmitter.fire();
      }
      throw error;
    }
  }
}
