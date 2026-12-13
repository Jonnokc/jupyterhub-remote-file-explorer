import { JupyterHubError } from '../jupyterHub/errors';
import {
  baseName,
  buildContentsUrl,
  isUnencryptedRemote,
  joinContentPath,
  normalizeContentPath,
  normalizeHubUrl,
  parentContentPath,
  splitContentPath,
  validateItemName,
} from '../jupyterHub/paths';

describe('normalizeHubUrl', () => {
  it.each([
    ['hub.example.com', 'https://hub.example.com'],
    ['  https://hub.example.com/  ', 'https://hub.example.com'],
    ['https://HUB.Example.com:443/', 'https://hub.example.com'],
    ['https://hub.example.com/hub/home', 'https://hub.example.com'],
    ['https://hub.example.com/hub/token?x=1#top', 'https://hub.example.com'],
    ['https://hub.example.com/user/alice/lab/tree/x.ipynb', 'https://hub.example.com'],
    ['https://example.com/jupyter/hub/home', 'https://example.com/jupyter'],
    ['https://example.com/jupyter/', 'https://example.com/jupyter'],
    ['https://example.com/hub/hub/home', 'https://example.com/hub'],
    ['http://localhost:8000', 'http://localhost:8000'],
  ])('normalises %s to %s', (input, expected) => {
    expect(normalizeHubUrl(input)).toBe(expected);
  });

  it.each([
    ['', /Enter the address/],
    ['ftp://hub.example.com', /https:\/\/ or http:\/\//],
    ['https://alice:secret@hub.example.com', /user name and password/],
    ['https://', /not a valid URL/],
  ])('rejects %p', (input, message) => {
    expect(() => normalizeHubUrl(input)).toThrow(message);
  });
});

describe('isUnencryptedRemote', () => {
  it.each([
    ['https://hub.example.com', false],
    ['http://localhost:8000', false],
    ['http://127.0.0.1:8000', false],
    ['http://[::1]:8000', false],
    ['http://jupyter.localhost', false],
    ['http://hub.example.com', true],
    ['http://10.0.0.5:8000', true],
  ])('%s -> %s', (url, expected) => {
    expect(isUnencryptedRemote(url)).toBe(expected);
  });
});

describe('content paths', () => {
  it('splits and normalises paths', () => {
    expect(splitContentPath('//a//b/')).toEqual(['a', 'b']);
    expect(normalizeContentPath('')).toBe('/');
    expect(normalizeContentPath('a/b')).toBe('/a/b');
    expect(joinContentPath('/', 'x.txt')).toBe('/x.txt');
    expect(joinContentPath('/a/', 'x.txt')).toBe('/a/x.txt');
    expect(parentContentPath('/a/b/c.txt')).toBe('/a/b');
    expect(parentContentPath('/c.txt')).toBe('/');
    expect(baseName('/a/b/c.txt')).toBe('c.txt');
    expect(baseName('/')).toBe('');
  });

  it.each(['/a/../hub/api/users', '../secret', '/a/./b', '/..'])(
    'rejects dot segments in %p',
    path => {
      expect(() => splitContentPath(path)).toThrow(JupyterHubError);
      expect(() => buildContentsUrl('https://h/user/a/api', path)).toThrow(/not allowed/);
    }
  );
});

describe('buildContentsUrl', () => {
  const api = 'https://hub.example.com/user/alice/api';

  it('addresses the root', () => {
    expect(buildContentsUrl(api, '/')).toBe(`${api}/contents`);
  });

  it('percent-encodes each segment', () => {
    expect(buildContentsUrl(api, '/my dir/report #1?.txt')).toBe(
      `${api}/contents/my%20dir/report%20%231%3F.txt`
    );
    expect(buildContentsUrl(api, '/100%/données.csv')).toBe(
      `${api}/contents/100%25/donn%C3%A9es.csv`
    );
  });
});

describe('validateItemName', () => {
  it('accepts ordinary names', () => {
    expect(validateItemName('notes.txt')).toBeUndefined();
    expect(validateItemName(' spaced name.py ')).toBeUndefined();
  });

  it.each(['', '   ', 'a/b', 'a\\b', '.', '..'])('rejects %p', name => {
    expect(validateItemName(name)).toEqual(expect.any(String));
  });
});
