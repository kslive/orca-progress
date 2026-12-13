**English** · [Russian](DEVELOPMENT.ru.md)

# Progress development

Orca loads the TypeScript entry points in [the manifest](orca-plugin.json) directly. Clone this repository into its own folder. No sibling repositories or runtime package installation are required.

## Check a checkout

Use Node.js 24, npm and the Orca CLI. Run these commands at the repository root.

```sh
orca plugin validate . --json
orca plugin inspect . --json
npm run typecheck
npm test
npm run check
```

Validation and inspection are static. Only run tests on code you trust. The server tests exercise the CLI and MCP in temporary home directories. Panel fixtures cover run navigation, replies and file previews.

The type check generates `.orca/types` and installs the pinned compiler dependencies in a temporary directory. Orca rejects symbolic links inside plugin folders, including links in `node_modules/.bin`. Keep development packages outside the checkout. The HTML panel needs a separate visual check because `plugin check` only renders components panels.

## Check both languages

The language preference is `auto`, `en` or `ru`. The panel reports Orca’s UI language to its worker. Before a panel opens, the worker falls back to the system locale. An explicit selection overrides both. Orca’s own settings and command list use static bilingual labels.

Keep translations in [the message table](src/shared/messages.ts). Interpolate names and paths after translation. Test both panel languages, switch back to automatic mode, then reopen the panel and check the status bar.

## Updates

- **Git install.** Use `orca plugin list --json` to find the full key ending in `.progress`. Run `orca plugin update` followed by that key. Tagged Git installations track version tags. Review changed permissions before applying them.
- **Folder install.** Check out a reviewed tag in the same folder and run `orca plugin update local.progress --json`. This preserves the local plugin key.
- **Development folder.** Orca watches a loaded folder. Edits can run immediately with previously granted access. Work on a separate checkout when preparing a release.

A Git install derives its publisher from the repository owner. A folder uses `local`. They are separate plugin identities with separate settings. Avoid enabling two copies because both manage the same launcher and skill paths.

## Release checklist

1. Test from a clean checkout and confirm the version matches the intended tag.
2. Inspect the file list and review permissions against the previous version.
3. Use only synthetic examples for screenshots. Exclude local settings, logs, credentials, personal paths and generated typings.
4. Verify the tagged checkout before updating an existing installation.
