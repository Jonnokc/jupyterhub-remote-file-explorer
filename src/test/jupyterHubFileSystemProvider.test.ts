import * as vscode from 'vscode';
import { JupyterHubError } from '../jupyterHub/errors';
import {
  JupyterHubFileSystemProvider,
  jupyterHubUri,
  toFileSystemError,
} from '../jupyterHub/jupyterHubFileSystemProvider';
import { FakeContents } from './fakes/fakeContents';

const uri = (path: string) => jupyterHubUri('fake-connection', path);
const text = (value: string) => Buffer.from(value, 'utf8');

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('JupyterHubFileSystemProvider', () => {
  let contents: FakeContents;
  let connection: FakeContents | undefined;
  let provider: JupyterHubFileSystemProvider;
  let events: vscode.FileChangeEvent[][];

  beforeEach(() => {
    contents = new FakeContents()
      .addDirectory('/notebooks')
      .addFile('/notebooks/analysis.ipynb', '{"cells": []}')
      .addFile('/readme.md', '# hi')
      .addFile('/locked.txt', 'read only', false);
    connection = contents;
    provider = new JupyterHubFileSystemProvider(() => connection);
    events = [];
    provider.onDidChangeFile(batch => events.push(batch));
  });

  describe('when not connected', () => {
    it.each([
      ['stat', () => provider.stat(uri('/readme.md'))],
      ['readFile', () => provider.readFile(uri('/readme.md'))],
      ['readDirectory', () => provider.readDirectory(uri('/'))],
      [
        'writeFile',
        () => provider.writeFile(uri('/a'), text(''), { create: true, overwrite: true }),
      ],
    ])('%s reports Unavailable', async (_name, call) => {
      connection = undefined;
      await expectCode(call(), 'Unavailable');
    });

    it('treats an inactive connection the same way', async () => {
      contents.active = false;
      await expectCode(provider.readFile(uri('/readme.md')), 'Unavailable');
      expect(contents.calls).toEqual([]);
    });
  });

  describe('stat', () => {
    it('describes the root, files and folders', async () => {
      await expect(provider.stat(uri('/'))).resolves.toMatchObject({
        type: vscode.FileType.Directory,
      });
      await expect(provider.stat(uri('/notebooks'))).resolves.toMatchObject({
        type: vscode.FileType.Directory,
      });
      await expect(provider.stat(uri('/readme.md'))).resolves.toEqual({
        type: vscode.FileType.File,
        ctime: Date.parse('2026-01-01T00:00:00Z'),
        mtime: Date.parse('2026-01-02T00:00:00Z'),
        size: 4,
        permissions: undefined,
      });
    });

    it('marks files the server says are not writable as read-only', async () => {
      await expect(provider.stat(uri('/locked.txt'))).resolves.toMatchObject({
        permissions: vscode.FilePermission.Readonly,
      });
    });

    it('reports missing files as FileNotFound', async () => {
      await expectCode(provider.stat(uri('/missing.txt')), 'FileNotFound');
    });
  });

  it('lists a folder', async () => {
    await expect(provider.readDirectory(uri('/'))).resolves.toEqual(
      expect.arrayContaining([
        ['notebooks', vscode.FileType.Directory],
        ['readme.md', vscode.FileType.File],
      ])
    );
    await expectCode(provider.readDirectory(uri('/readme.md')), 'FileNotADirectory');
  });

  it('reads files straight from the server each time', async () => {
    expect(Buffer.from(await provider.readFile(uri('/readme.md'))).toString()).toBe('# hi');
    contents.addFile('/readme.md', 'changed on the server');
    expect(Buffer.from(await provider.readFile(uri('/readme.md'))).toString()).toBe(
      'changed on the server'
    );
  });

  describe('writeFile', () => {
    it('creates a new file', async () => {
      await provider.writeFile(uri('/notebooks/new.py'), text('print(1)'), {
        create: true,
        overwrite: false,
      });
      expect(contents.text('/notebooks/new.py')).toBe('print(1)');
      expect(events).toEqual([
        [{ type: vscode.FileChangeType.Created, uri: uri('/notebooks/new.py') }],
      ]);
    });

    it('overwrites an existing file when allowed', async () => {
      await provider.writeFile(uri('/readme.md'), text('new'), { create: true, overwrite: true });
      expect(contents.text('/readme.md')).toBe('new');
      expect(events[0][0].type).toBe(vscode.FileChangeType.Changed);
    });

    it('saves an existing file (create: false)', async () => {
      await provider.writeFile(uri('/readme.md'), text('saved'), {
        create: false,
        overwrite: true,
      });
      expect(contents.text('/readme.md')).toBe('saved');
    });

    it('keeps binary content intact', async () => {
      const bytes = Buffer.from([0, 255, 128, 10, 13, 0]);
      await provider.writeFile(uri('/image.png'), bytes, { create: true, overwrite: false });
      expect(Buffer.from(await provider.readFile(uri('/image.png')))).toEqual(bytes);
    });

    it('refuses to replace a file when overwrite is false', async () => {
      await expectCode(
        provider.writeFile(uri('/readme.md'), text('x'), { create: true, overwrite: false }),
        'FileExists'
      );
      expect(contents.text('/readme.md')).toBe('# hi');
    });

    it('refuses to create a file when create is false', async () => {
      await expectCode(
        provider.writeFile(uri('/new.txt'), text('x'), { create: false, overwrite: true }),
        'FileNotFound'
      );
      expect(contents.has('/new.txt')).toBe(false);
    });

    it('refuses to write into a missing folder', async () => {
      await expectCode(
        provider.writeFile(uri('/nowhere/new.txt'), text('x'), { create: true, overwrite: false }),
        'FileNotFound'
      );
    });

    it('refuses to write over a folder', async () => {
      await expectCode(
        provider.writeFile(uri('/notebooks'), text('x'), { create: true, overwrite: true }),
        'FileIsADirectory'
      );
    });

    it('does not report a failed save as saved', async () => {
      contents.failWith = new JupyterHubError('other', 'disk full', 500);
      await expectCode(
        provider.writeFile(uri('/readme.md'), text('lost?'), { create: true, overwrite: true }),
        'Unavailable'
      );
      contents.failWith = undefined;
      expect(Buffer.from(await provider.readFile(uri('/readme.md'))).toString()).toBe('# hi');
      expect(events).toEqual([]);
    });
  });

  describe('createDirectory', () => {
    it('creates a folder', async () => {
      await provider.createDirectory(uri('/data'));
      expect(contents.has('/data')).toBe(true);
      expect(events[0][0]).toEqual({ type: vscode.FileChangeType.Created, uri: uri('/data') });
    });

    it('refuses an existing path or a missing parent', async () => {
      await expectCode(provider.createDirectory(uri('/notebooks')), 'FileExists');
      await expectCode(provider.createDirectory(uri('/a/b')), 'FileNotFound');
    });
  });

  it('deletes and reports the change', async () => {
    await provider.delete(uri('/notebooks'));
    expect(contents.has('/notebooks')).toBe(false);
    expect(contents.has('/notebooks/analysis.ipynb')).toBe(false);
    expect(events[0][0]).toEqual({ type: vscode.FileChangeType.Deleted, uri: uri('/notebooks') });
    await expectCode(provider.delete(uri('/notebooks')), 'FileNotFound');
  });

  describe('rename', () => {
    it('renames a file through the API in one step', async () => {
      await provider.rename(uri('/readme.md'), uri('/README.md'), { overwrite: false });
      expect(contents.text('/README.md')).toBe('# hi');
      expect(contents.has('/readme.md')).toBe(false);
      expect(contents.calls).toContain('rename /readme.md -> /README.md');
      expect(events[0]).toEqual([
        { type: vscode.FileChangeType.Deleted, uri: uri('/readme.md') },
        { type: vscode.FileChangeType.Created, uri: uri('/README.md') },
      ]);
    });

    it('renames folders with their contents', async () => {
      await provider.rename(uri('/notebooks'), uri('/archive'), { overwrite: false });
      expect(contents.text('/archive/analysis.ipynb')).toBe('{"cells": []}');
    });

    it('respects overwrite', async () => {
      await expectCode(
        provider.rename(uri('/readme.md'), uri('/locked.txt'), { overwrite: false }),
        'FileExists'
      );
      await provider.rename(uri('/readme.md'), uri('/locked.txt'), { overwrite: true });
      expect(contents.text('/locked.txt')).toBe('# hi');
      expect(contents.paths()).toEqual([
        '/',
        '/locked.txt',
        '/notebooks',
        '/notebooks/analysis.ipynb',
      ]);
    });

    it('puts the replaced file back when the rename fails', async () => {
      contents.failOn = call =>
        call === 'rename /readme.md -> /locked.txt'
          ? new JupyterHubError('forbidden', 'Permission denied (HTTP 403)', 403)
          : undefined;

      await expectCode(
        provider.rename(uri('/readme.md'), uri('/locked.txt'), { overwrite: true }),
        'NoPermissions'
      );

      expect(contents.text('/locked.txt')).toBe('read only');
      expect(contents.text('/readme.md')).toBe('# hi');
      expect(contents.paths()).toEqual([
        '/',
        '/locked.txt',
        '/notebooks',
        '/notebooks/analysis.ipynb',
        '/readme.md',
      ]);
      expect(contents.calls).not.toContainEqual(expect.stringMatching(/^delete/));
    });

    it('says where the replaced file is when it cannot be put back', async () => {
      contents.failOn = call =>
        call.startsWith('rename /readme.md') || call.startsWith('rename /.locked.txt')
          ? new JupyterHubError('network', 'Connection lost')
          : undefined;

      const error = await provider
        .rename(uri('/readme.md'), uri('/locked.txt'), { overwrite: true })
        .catch(e => e);

      const backup = contents.paths().find(path => path.startsWith('/.locked.txt.'));
      expect(backup).toMatch(/^\/\.locked\.txt\.[0-9a-f]{8}\.replaced$/);
      expect(contents.text(backup!)).toBe('read only');
      expect(error).toMatchObject({ code: 'Unavailable' });
      expect(String(error.message)).toContain(backup);
    });

    it('does nothing when renaming onto itself', async () => {
      await provider.rename(uri('/readme.md'), uri('/readme.md'), { overwrite: true });
      expect(contents.text('/readme.md')).toBe('# hi');
      expect(contents.calls).toEqual([]);
    });

    it('reports a missing source', async () => {
      await expectCode(
        provider.rename(uri('/missing'), uri('/x'), { overwrite: false }),
        'FileNotFound'
      );
    });
  });

  describe('files from another connection', () => {
    const elsewhere = (path: string) => jupyterHubUri('other-server', path);

    it('refuses to save them, so another server is never written to', async () => {
      await expectCode(
        provider.writeFile(elsewhere('/readme.md'), text('from server A'), {
          create: true,
          overwrite: true,
        }),
        'Unavailable'
      );
      expect(contents.text('/readme.md')).toBe('# hi');
      expect(contents.calls).toEqual([]);
    });

    it('refuses every other operation too', async () => {
      await expectCode(provider.readFile(elsewhere('/readme.md')), 'Unavailable');
      await expectCode(provider.stat(elsewhere('/')), 'Unavailable');
      await expectCode(provider.delete(elsewhere('/readme.md')), 'Unavailable');
      await expectCode(
        provider.rename(uri('/readme.md'), elsewhere('/moved.md'), { overwrite: false }),
        'Unavailable'
      );
      expect(contents.calls).toEqual([]);
    });

    it('also refuses URIs without a connection, such as ones restored from 1.0.x', async () => {
      const legacy = vscode.Uri.from({ scheme: 'jupyter-hub', path: '/readme.md' });
      await expectCode(provider.readFile(legacy), 'Unavailable');
    });
  });

  it('keeps # and ? as part of file names', async () => {
    contents.addFile('/report #1?.txt', 'odd name');
    const fileUri = uri('/report #1?.txt');
    expect(fileUri.path).toBe('/report #1?.txt');
    expect(Buffer.from(await provider.readFile(fileUri)).toString()).toBe('odd name');
  });
});

describe('toFileSystemError', () => {
  const target = uri('/x');

  it.each([
    ['notFound', 'FileNotFound'],
    ['badPath', 'FileNotFound'],
    ['conflict', 'FileExists'],
    ['notADirectory', 'FileNotADirectory'],
    ['forbidden', 'NoPermissions'],
    ['auth', 'NoPermissions'],
    ['timeout', 'Unavailable'],
    ['other', 'Unavailable'],
  ] as const)('maps %s to %s', (kind, code) => {
    expect(toFileSystemError(new JupyterHubError(kind, 'm'), target).code).toBe(code);
  });

  it('passes FileSystemErrors through', () => {
    const original = vscode.FileSystemError.FileExists(target);
    expect(toFileSystemError(original, target)).toBe(original);
  });
});
