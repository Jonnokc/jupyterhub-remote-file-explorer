import { escapeHubPathSegment, resolveServer } from '../jupyterHub/servers';

const hub = 'https://hub.example.com';

describe('escapeHubPathSegment', () => {
  it('escapes like JupyterHub (quote with safe="@~")', () => {
    expect(escapeHubPathSegment('alice')).toBe('alice');
    expect(escapeHubPathSegment('alice@example.com')).toBe('alice@example.com');
    expect(escapeHubPathSegment('a b')).toBe('a%20b');
    expect(escapeHubPathSegment("it's(*)!")).toBe('it%27s%28%2A%29%21');
    expect(escapeHubPathSegment('a/b')).toBe('a%2Fb');
    expect(escapeHubPathSegment('~me')).toBe('~me');
  });
});

describe('resolveServer', () => {
  it('uses the default server', () => {
    const result = resolveServer(hub, {
      name: 'alice',
      servers: { '': { name: '', ready: true, url: '/user/alice/' } },
    });
    expect(result).toEqual({
      kind: 'resolved',
      server: { name: '', label: 'Default server', baseUrl: `${hub}/user/alice/` },
    });
  });

  it('uses a named server when it is the only one running (PR #3)', () => {
    const result = resolveServer(hub, {
      name: 'alice',
      servers: { gpu: { name: 'gpu', ready: true, url: '/user/alice/gpu/' } },
    });
    expect(result).toMatchObject({
      kind: 'resolved',
      server: { name: 'gpu', baseUrl: `${hub}/user/alice/gpu/` },
    });
  });

  it('keeps the hub base_url prefix', () => {
    const result = resolveServer('https://example.com/jupyter', {
      name: 'alice',
      servers: { '': { ready: true, url: '/jupyter/user/alice/' } },
    });
    expect(result).toMatchObject({
      kind: 'resolved',
      server: { baseUrl: 'https://example.com/jupyter/user/alice/' },
    });
  });

  it('uses the remembered server and asks when it is not running', () => {
    const user = {
      name: 'alice',
      servers: {
        '': { name: '', ready: true, url: '/user/alice/' },
        gpu: { name: 'gpu', ready: true, url: '/user/alice/gpu/' },
      },
    };
    expect(resolveServer(hub, user, 'gpu')).toMatchObject({ server: { name: 'gpu' } });
    expect(resolveServer(hub, user, '')).toMatchObject({ server: { name: '' } });
    expect(resolveServer(hub, user)).toMatchObject({ kind: 'choose' });
    expect(resolveServer(hub, user, 'stopped')).toMatchObject({ kind: 'choose' });
  });

  it('asks when several named servers run and none is preferred', () => {
    const result = resolveServer(hub, {
      name: 'alice',
      servers: {
        a: { name: 'a', ready: true, url: '/user/alice/a/' },
        b: { name: 'b', ready: true, url: '/user/alice/b/' },
      },
    });
    expect(result.kind).toBe('choose');
    expect(result.kind === 'choose' && result.servers.map(s => s.name)).toEqual(['a', 'b']);
  });

  it('ignores servers that are not ready', () => {
    const result = resolveServer(hub, {
      name: 'alice',
      servers: {
        starting: { name: 'starting', ready: false, url: '/user/alice/starting/' },
        gpu: { name: 'gpu', ready: true, url: '/user/alice/gpu/' },
      },
    });
    expect(result).toMatchObject({ kind: 'resolved', server: { name: 'gpu' } });
  });

  it('reports when no server is running', () => {
    expect(resolveServer(hub, { name: 'alice', servers: {} })).toEqual({
      kind: 'notRunning',
      hubHomeUrl: `${hub}/hub/home`,
    });
  });

  it('never resolves to another origin, so the token stays on the hub', () => {
    for (const url of [
      'https://attacker.example/user/alice/',
      '//attacker.example/user/alice/',
      'http://hub.example.com/user/alice/',
      'https://alice.hub.example.com/user/alice/',
    ]) {
      const result = resolveServer(hub, { name: 'alice', servers: { '': { ready: true, url } } });
      expect(result.kind).toBe('crossOrigin');
    }
  });

  it('drops a cross-origin server but keeps same-origin ones', () => {
    const result = resolveServer(hub, {
      name: 'alice',
      servers: {
        evil: { name: 'evil', ready: true, url: 'https://attacker.example/x/' },
        gpu: { name: 'gpu', ready: true, url: '/user/alice/gpu/' },
      },
    });
    expect(result).toMatchObject({ kind: 'resolved', server: { name: 'gpu' } });
  });

  it('falls back to the default route, escaped, when the token cannot list servers', () => {
    const result = resolveServer(hub, { name: 'alice smith@example.com' });
    expect(result).toMatchObject({
      kind: 'resolved',
      server: { name: '', baseUrl: `${hub}/user/alice%20smith@example.com/` },
    });
  });
});
