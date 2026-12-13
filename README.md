# JupyterHub Remote File Explorer

A Visual Studio Code extension that replicates PyCharm's functionality for interacting with a remote JupyterHub file system directly from your editor.

## Features

- Connect to a JupyterHub server with an API token
- Save and manage several JupyterHub connections
- Browse remote files and folders in a tree view
- Open and edit remote files and notebooks directly in VS Code
- Create, rename and delete files and folders
- Works with JupyterHub named servers
- Tokens are kept in your operating system's credential store

## How to Use

### Getting Your JupyterHub API Token

To use this extension, you'll need an API token from your JupyterHub server:

1. Log in to your JupyterHub instance in a web browser
2. Go to the Hub Control Panel (usually at `/hub/home` or by clicking on "Control Panel")
3. Click on "Token" in the sidebar (or visit `/hub/token`)
4. Generate a new API token
5. Copy the token for use with the extension

The token needs access to your user and your servers. A token created on the Token page with the default settings works.

### Connecting to JupyterHub

1. Open the JupyterHub Explorer view in the Explorer sidebar and click **Connect to JupyterHub**. You can also run "JupyterHub: Connect to JupyterHub" from the Command Palette (`Ctrl+Shift+P` or `Cmd+Shift+P` on macOS).
2. Pick a saved connection, or choose **New connection**.
3. For a new connection:
   - Enter your JupyterHub address, for example `https://your-jupyterhub-server.com`. You can paste any hub page, like `.../hub/home`.
   - Enter your API token
   - Give the connection a name
   - Choose whether to save it for next time

Your Jupyter server needs to be running. If it isn't, the extension offers to open JupyterHub so you can start it.

### Named Servers

If you run more than one server, the extension asks which one to use the first time and remembers the choice for that connection. If only one server is running, it uses that one.

To switch to another server later, run "JupyterHub: Manage Saved Connections", pick the connection and choose **Choose Server**.

### Managing Saved Connections

1. Open the Command Palette
2. Run "JupyterHub: Manage Saved Connections"
3. Select a connection
4. Choose **Connect**, **Choose Server**, **Update Token** or **Forget**

### Credential Management

Tokens can expire or be revoked. When the hub rejects your token, the extension tells you once and asks for a new one. Your saved connection stays in place.

To change a token yourself, run "JupyterHub: Update API Token". To remove a saved connection and its token, run "JupyterHub: Forget Saved Connection".

Click the JupyterHub item in the status bar to see what you are connected to.

### Working with Remote Files

Once connected:

1. Browse the remote file system in the JupyterHub Explorer view
2. Click on a file to open it in the editor
3. Edit and save as you would with a local file

### File Operations

- **New file or folder**: use the buttons at the top of the view, or right-click a folder. New notebooks (`.ipynb`) start as a valid empty notebook.
- **Rename**: right-click an item and select "Rename...".
- **Delete**: right-click an item and select "Delete", or use the trash icon. You are asked to confirm first.
- **Refresh**: click the "Refresh" button in the view.

## Security

- Tokens are stored with VS Code's secret storage, which uses your operating system's credential store. Connections saved by version 1.0.x had their tokens in plain text in VS Code's state. Version 1.1.0 moves them into secret storage the first time it starts.
- The extension only sends your token to the hub you entered. It does not follow redirects, and it only uses a server address on the same host as the hub.
- Use an `https://` address. The extension warns you before sending a token over plain HTTP to another machine.
- If your hub uses a certificate from your organisation's own certificate authority, add that CA to your operating system's trust store. VS Code picks it up automatically.
- Logs are written to the "JupyterHub" output channel. They never include your token.

## Requirements

- VS Code 1.96.0 or higher
- A JupyterHub server with its REST API reachable from your machine
- A JupyterHub API token

## Extension Settings

This extension contributes the following settings:

- `jupyterhub.autoConnect`: Reconnect to the last used server when VS Code starts (off by default)
- `jupyterhub.connectionTimeout`: Timeout in milliseconds for requests to the server (default 10000)
- `jupyterhub.allowSelfSignedCertificates`: Accept self-signed or invalid TLS certificates (off by default). This turns off certificate checks for this extension, so anyone on the network between you and the hub could read your token. Prefer adding your CA to the trust store. It can only be set in user or remote settings, never by a workspace.

## Known Limitations

- JupyterHub has no change notifications, so files changed on the server show up after a refresh.
- Hubs that serve user servers from subdomains (`subdomain_host`) are not supported yet.

## Release Notes

See [CHANGELOG.md](CHANGELOG.md).

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This extension is licensed under the [MIT License](LICENSE).
