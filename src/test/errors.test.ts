import { AxiosError, AxiosHeaders, InternalAxiosRequestConfig } from 'axios';
import { JupyterHubError, toJupyterHubError } from '../jupyterHub/errors';

const TOKEN = 'super-secret-token';

function axiosError(options: { status?: number; code?: string; message?: string; data?: unknown }) {
  const config = {
    headers: new AxiosHeaders({ Authorization: `token ${TOKEN}` }),
  } as InternalAxiosRequestConfig;
  const response =
    options.status === undefined
      ? undefined
      : {
          status: options.status,
          statusText: '',
          headers: {},
          config,
          data: options.data,
        };
  return new AxiosError(options.message ?? 'Request failed', options.code, config, {}, response);
}

describe('toJupyterHubError', () => {
  it.each([
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'notFound'],
    [409, 'conflict'],
    [302, 'redirect'],
    [424, 'serverNotRunning'],
    [500, 'other'],
    [503, 'other'],
  ])('maps HTTP %s to %s', (status, kind) => {
    const error = toJupyterHubError(axiosError({ status }));
    expect(error).toBeInstanceOf(JupyterHubError);
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
  });

  it('includes the server message, shortened', () => {
    const long = 'x'.repeat(1000);
    expect(
      toJupyterHubError(axiosError({ status: 409, data: { message: 'exists' } })).message
    ).toBe('Conflict (HTTP 409): exists');
    expect(
      toJupyterHubError(axiosError({ status: 500, data: { message: long } })).message.length
    ).toBeLessThan(400);
  });

  it.each([
    ['ECONNABORTED', 'timeout of 10000ms exceeded', 'timeout'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate', 'tls'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', "Hostname/IP does not match certificate's altnames", 'tls'],
    ['ENOTFOUND', 'getaddrinfo ENOTFOUND hub.example.com', 'network'],
  ])('maps %s to %s', (code, message, kind) => {
    expect(toJupyterHubError(axiosError({ code, message })).kind).toBe(kind);
  });

  it('keeps nothing from the request config, so the token cannot leak', () => {
    const error = toJupyterHubError(axiosError({ status: 500 }));
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    expect(Object.values(error).join(' ')).not.toContain(TOKEN);
    expect(error.message).not.toContain(TOKEN);
    expect((error as unknown as { config?: unknown }).config).toBeUndefined();
  });

  it('passes JupyterHubErrors through and wraps anything else', () => {
    const original = new JupyterHubError('badPath', 'bad');
    expect(toJupyterHubError(original)).toBe(original);
    expect(toJupyterHubError(new Error('boom'))).toMatchObject({ kind: 'other', message: 'boom' });
    expect(toJupyterHubError('text')).toMatchObject({ kind: 'other', message: 'text' });
  });
});
