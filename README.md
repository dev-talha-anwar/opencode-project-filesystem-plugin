# Project Explorer

Browse project files in a VS Code-style explorer, preview syntax-highlighted
files, and edit local text files.

## Install a local fork

For OpenCode Desktop 2.6.7, add the absolute path to this folder to the
`plugins` array in your global `opencode.json` or `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-project-filesystem-plugin"],
}
```

Preserve any existing config fields and plugin entries. In Desktop, enable
**Project Explorer** under **Settings → Extensions → Plugins**. It requests
only `workspace-write`, needed to save files.

## Usage

Open **Project Explorer** from the session side panel’s **+** menu or run
**Open Project Explorer** from the command palette.

## Explorer and editor

The folder tree is on the left, with open file tabs and the selected file on the
right. Selecting a file opens the native syntax-highlighted preview. Choose
**Edit** to switch to the lightweight editor, then **Save** or **Cancel**.
Before saving, the plugin compares the current disk text to the version opened
for editing and refuses a stale draft. Text files up to 512 KiB can be edited.
Browsing and preview work in remote sessions; editing requires a local desktop
session.

![Project tree with a TypeScript file open in the preview](docs/screenshots/project.png)

Git changes remain in OpenCode’s built-in **Review** panel; this plugin only
handles project browsing and file editing.

## Check from source

The Desktop loads TypeScript directly. To run checks without installing Node
dependencies on the host, use Docker from the plugin directory:

```sh
docker run --rm \
  -v "$PWD:/source:ro" \
  node:22-bookworm \
  bash -lc 'cp -a /source /tmp/plugin && cd /tmp/plugin && npm ci --ignore-scripts --no-audit --no-fund && npm run check && npm run format:check'
```

## License and credits

[MIT License](LICENSE). Developed by [Moroz Inc.](https://moroz.cc).

This project is not affiliated with OpenCode or Anomaly.
