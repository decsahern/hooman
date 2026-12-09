# Hooman CEO Cockpit — Desktop App

Standalone Electron shell for shipping signed `.exe` (Windows) and `.dmg` (macOS) installers to non-technical executives who do not have Node.js installed.

## Features

- Boots Hooman Cockpit locally on `127.0.0.1` (no terminal window)
- Native `1280x840` desktop window with minimal `contextBridge` preload (`window.hoomanDesktop`)
- System tray menu: **Open Cockpit**, **Morning Brief**, **Pending Approvals**, **Check Approvals Now**, **Quit**
- Minimizes to tray on close and polls `/api/approvals?status=pending` for native OS notifications

## Development

1. Build the core Hooman runtime from the repository root:

   ```bash
   npm install
   npm run build
   ```

2. Install Electron dependencies and launch locally:

   ```bash
   cd desktop
   npm install
   npm run dev
   ```

## Building Installers

Build installers from `desktop/` (each package script rebuilds `../dist` automatically):

```bash
# Windows one-click NSIS installer (.exe) with Desktop & Start Menu shortcuts
npm run package:win

# macOS universal/arm64/x64 disk image (.dmg)
npm run package:mac

# Linux AppImage and .deb packages
npm run package:linux
```

Packaged installers are written to `desktop/release/`.

## Configuration

| Variable                  | Default | Description                                        |
| ------------------------- | ------- | -------------------------------------------------- |
| `HOOMAN_COCKPIT_PORT`     | `4173`  | Localhost port for the embedded Cockpit server     |
| `HOOMAN_WORKSPACE_DIR`    | `$HOME` | Default workspace directory for `.hooman/` data    |
| `HOOMAN_APPROVAL_POLL_MS` | `30000` | Interval (ms) between pending approval tray checks |

## Code Signing

- **Windows**: Set `CSC_LINK` and `CSC_KEY_PASSWORD` before running `npm run package:win`.
- **macOS**: Set `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` before running `npm run package:mac`.
