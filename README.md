# Uiverse Studio

Uiverse Studio connects coding agents to [Uiverse](https://uiverse.io/) through a local Model Context Protocol (MCP) server. Your agent can search the catalog, preview UI in Chromium, and adapt the source code to your project's framework and styles.

The free [Galaxy catalog](https://github.com/uiverse-io/galaxy) works without an account. You can also use design systems from your [Uiverse Design library](#uiverse-design).

## Quick start

You'll need Git, [Node.js](https://nodejs.org/) 24.14 or later with npm, and Codex or another MCP client that supports stdio.

Clone the repository into a permanent location, then follow the instructions for [Codex](#codex) or [other MCP clients](#other-mcp-clients).

```sh
git clone https://github.com/fidgeraldeveloper/uiverse-design-mcp.git
cd uiverse-design-mcp
```

### Codex

Setup installs dependencies and Chromium, builds the server, and adds the `uiverse-studio` MCP server and `uiverse-design-orchestrator` skill to your Codex home directory.

```sh
npm run setup
node dist/cli.js sync galaxy
npm run doctor
```

Once `npm run doctor` reports `"healthy": true`, start a new Codex session in your project and describe the change you want.

> Use Uiverse to redesign the checkout page. Match the typography on our product pages, keep the payment flow intact, and check the result on mobile and desktop.

### Other MCP clients

To build the server without changing your Codex configuration, run these commands from the cloned repository.

```sh
npm ci --include=dev --ignore-scripts
npm run build
npx playwright install chromium
node dist/cli.js sync galaxy
```

Register the server using your client's stdio configuration. For clients that use `mcpServers`, replace the example path below with the absolute path to `dist/cli.js`.

```json
{
  "mcpServers": {
    "uiverse-studio": {
      "command": "node",
      "args": ["/absolute/path/to/uiverse-design-mcp/dist/cli.js", "serve"]
    }
  }
}
```

## Uiverse Design

Ask your agent to use a design system from your [Uiverse Design](https://uiverse.io/design/) library. When prompted, open the one-time link on the computer running the server. Sign in to Uiverse in the separate browser window. Studio verifies your access and downloads the requested files automatically.

Keep sign-in links private and licensed files out of public repositories. To sign out, run `node dist/cli.js logout`. Cached downloads remain on disk.

## License

Uiverse Studio is licensed under the [MIT License](LICENSE). See [NOTICE](NOTICE) for third-party credits and licenses. Imported design systems retain their original terms.
