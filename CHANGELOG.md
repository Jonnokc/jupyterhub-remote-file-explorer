# Change Log

All notable changes to the "jupyterhub-remote-file-explorer" extension will be documented in this file.

## [1.1.0]

### Security

- API tokens are now kept in VS Code's secret storage (your operating system's credential store). Tokens saved by 1.0.x are moved there on first start.
- Allowing self-signed certificates no longer turns off certificate checks for every extension in VS Code. It now applies to this extension's requests only and changes nothing else about TLS. The setting is off by default and can't be set by a workspace.
- The token is never sent to another host. Redirects are not followed, and server addresses must be on the hub's host.
- File paths are encoded in request URLs, and `.` and `..` path segments are refused.
- A file left open after switching to another hub or server can't be saved to the new one.
- Logs no longer include request headers, so the token can't end up in them.
- You are warned before a token is sent over plain HTTP to another machine.
- Updated axios to 1.22.0 and refreshed the development dependencies.

### Added

- Support for JupyterHub named servers. Thanks to @jdcourcol for reporting this in #3.
- Rename for files and folders.
- A Connect button in the empty JupyterHub Explorer view.
- File icons follow your icon theme.
- New File opens the file, and new notebooks start as a valid empty notebook.

### Fixed

- The explorer and open files kept using the old connection after reconnecting or switching servers.
- A 403 on a single file disconnected you and deleted the saved connection. Only a rejected token now asks for a new one, and the saved connection is kept.
- A failed save could still read back as saved.
- Binary files were corrupted on save.
- New File could overwrite an existing file.
- `autoConnect` showed the connection picker instead of connecting.
- Forget Saved Connection could miss the connection, and the username was saved to the wrong connection.
- The status bar click did not show the connection status after connecting.
- The explorer showed a warning popup while disconnected.

## [1.0.5]

- Initial release
