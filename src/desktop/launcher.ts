import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DesktopPlatform = "win32" | "darwin" | "linux";

export interface DesktopLauncherOptions {
  /** Target OS platform. Defaults to the current host platform. */
  platform?: DesktopPlatform;
  /** Localhost port for Hooman Cockpit. Defaults to 4173. */
  port?: number;
  /** Path to the compiled Hooman CLI (`dist/cli.js`). */
  cliPath?: string;
  /** Path or binary name for Node.js (defaults to `"node"`). */
  nodePath?: string;
  /** Working directory for the Hooman Cockpit workspace. */
  workspaceDir?: string;
  /**
   * Custom directory where all launcher files are written.
   * When provided, no files are ever written to the host Desktop, Start Menu,
   * Applications, LaunchAgents, or XDG directories.
   */
  outputDir?: string;
  /** Display name for the desktop application shortcut. */
  appName?: string;
  /**
   * On macOS, whether to also generate a `com.hooman.cockpit.plist` LaunchAgent
   * so Hooman Cockpit starts silently on login. Defaults to `true`.
   */
  installAutoStart?: boolean;
  /**
   * On Windows, whether to execute the generated shortcut helper script to
   * materialize `.lnk` files. Automatically skipped during `dryRun`, on
   * non-Windows hosts, or when `outputDir` is set unless explicitly enabled.
   */
  createShortcut?: boolean;
  /** When true, return the planned files without writing anything to disk. */
  dryRun?: boolean;
}

export interface GeneratedLauncherFile {
  path: string;
  content: string;
  executable?: boolean;
  kind: "launcher" | "shortcut" | "manifest" | "autostart" | "icon";
}

export interface DesktopLauncherResult {
  platform: DesktopPlatform;
  port: number;
  url: string;
  cliPath: string;
  workspaceDir: string;
  outputDir: string;
  dryRun: boolean;
  primaryPath: string;
  files: GeneratedLauncherFile[];
  shortcutPaths: string[];
  instructions: string[];
}

export interface LauncherTemplateConfig {
  appName: string;
  port: number;
  cliPath: string;
  nodePath: string;
  workspaceDir: string;
}

const DEFAULT_PORT = 4173;
const DEFAULT_APP_NAME = "Hooman CEO Cockpit";
const BRAND_PRIMARY = "#0091cd";
const BRAND_SECONDARY = "#56a0d3";

function resolveDefaultPlatform(): DesktopPlatform {
  if (process.platform === "win32") return "win32";
  if (process.platform === "darwin") return "darwin";
  return "linux";
}

function resolveDefaultCliPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Works both from `src/desktop/` (via tsx) and `dist/desktop/` (compiled).
  return resolve(here, "..", "..", "dist", "cli.js");
}

function normalizePort(port: number | undefined): number {
  if (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  ) {
    return port;
  }
  return DEFAULT_PORT;
}

function escapeVbsString(value: string): string {
  return value.replace(/"/g, '""');
}

function escapePosixSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates a crisp Hooman brand SVG icon for desktop bundles and Linux entries.
 */
export function generateCockpitIconSvg(): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">`,
    `  <defs>`,
    `    <linearGradient id="hoomanBg" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `      <stop offset="0%" stop-color="${BRAND_PRIMARY}"/>`,
    `      <stop offset="100%" stop-color="${BRAND_SECONDARY}"/>`,
    `    </linearGradient>`,
    `  </defs>`,
    `  <rect width="128" height="128" rx="24" fill="url(#hoomanBg)"/>`,
    `  <path d="M36 32h16v25h24V32h16v64H76V71H52v25H36V32z" fill="#ffffff"/>`,
    `</svg>`,
    "",
  ].join("\n");
}

/**
 * Generates a silent Windows VBScript (`Hooman-Cockpit-Silent.vbs`) that:
 * 1. Checks whether `http://127.0.0.1:<port>/api/overview` is already responding.
 * 2. Starts `node <cliPath> cockpit --no-open --port <port>` with window style 0
 *    (completely hidden — zero CMD or PowerShell flash).
 * 3. Polls `/api/overview` briefly until healthy.
 * 4. Opens Microsoft Edge or Google Chrome in chromeless `--app=` window mode,
 *    falling back to the default system browser.
 */
export function generateWindowsSilentVbs(
  config: LauncherTemplateConfig,
): string {
  const port = normalizePort(config.port);
  const url = `http://127.0.0.1:${port}`;
  const healthUrl = `${url}/api/overview`;
  const nodePath = escapeVbsString(config.nodePath);
  const cliPath = escapeVbsString(config.cliPath);
  const workspaceDir = escapeVbsString(config.workspaceDir);

  return [
    "' Hooman CEO Cockpit — Zero-Terminal Silent Windows Launcher",
    "' Launches Hooman Cockpit in the background without showing CMD or PowerShell.",
    "Option Explicit",
    "",
    "Dim shell, fso, baseUrl, healthUrl, cliPath, nodePath, workspaceDir, serverCmd",
    'Set shell = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    "",
    `baseUrl = "${escapeVbsString(url)}"`,
    `healthUrl = "${escapeVbsString(healthUrl)}"`,
    `nodePath = "${nodePath}"`,
    `cliPath = "${cliPath}"`,
    `workspaceDir = "${workspaceDir}"`,
    "",
    "Function IsCockpitHealthy(checkUrl)",
    "  On Error Resume Next",
    "  Dim http",
    '  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")',
    "  If Err.Number <> 0 Then",
    "    Err.Clear",
    '    Set http = CreateObject("MSXML2.XMLHTTP")',
    "  End If",
    "  If Err.Number = 0 Then",
    "    http.setTimeouts 500, 500, 500, 800",
    "    Err.Clear",
    '    http.Open "GET", checkUrl, False',
    "    http.Send",
    "    If Err.Number = 0 Then",
    "      Dim statusCode",
    "      statusCode = http.Status",
    "      If Err.Number = 0 Then",
    "        If statusCode >= 200 And statusCode < 500 Then",
    "          IsCockpitHealthy = True",
    "          Exit Function",
    "        End If",
    "      End If",
    "    End If",
    "  End If",
    "  Err.Clear",
    "  IsCockpitHealthy = False",
    "End Function",
    "",
    "Function FindAppBrowser()",
    "  Dim candidates, i, expanded",
    "  candidates = Array( _",
    '    "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe", _',
    '    "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe", _',
    '    "%LocalAppData%\\Microsoft\\Edge\\Application\\msedge.exe", _',
    '    "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe", _',
    '    "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe", _',
    '    "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" _',
    "  )",
    "  For i = 0 To UBound(candidates)",
    "    expanded = shell.ExpandEnvironmentStrings(candidates(i))",
    "    If fso.FileExists(expanded) Then",
    "      FindAppBrowser = expanded",
    "      Exit Function",
    "    End If",
    "  Next",
    '  FindAppBrowser = ""',
    "End Function",
    "",
    "If Not IsCockpitHealthy(healthUrl) Then",
    "  If fso.FolderExists(workspaceDir) Then",
    "    shell.CurrentDirectory = workspaceDir",
    "  End If",
    `  serverCmd = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & cliPath & Chr(34) & " cockpit --no-open --port ${port}"`,
    "  shell.Run serverCmd, 0, False",
    "",
    "  Dim attempt",
    "  For attempt = 1 To 40",
    "    WScript.Sleep 300",
    "    If IsCockpitHealthy(healthUrl) Then",
    "      Exit For",
    "    End If",
    "  Next",
    "End If",
    "",
    "Dim browserPath",
    "browserPath = FindAppBrowser()",
    'If browserPath <> "" Then',
    '  shell.Run Chr(34) & browserPath & Chr(34) & " --app=" & baseUrl, 1, False',
    "Else",
    "  shell.Run baseUrl, 1, False",
    "End If",
    "",
  ].join("\r\n");
}

export interface WindowsShortcutOptions {
  vbsPath: string;
  shortcutPaths: string[];
  workspaceDir: string;
  appName?: string;
}

/**
 * Generates a VBScript helper that creates Windows `.lnk` shortcuts pointing
 * to `wscript.exe "<vbsPath>"` so double-clicking launches silently.
 */
export function generateWindowsShortcutVbs(
  options: WindowsShortcutOptions,
): string {
  const appName = escapeVbsString(options.appName ?? DEFAULT_APP_NAME);
  const vbsPath = escapeVbsString(options.vbsPath);
  const workspaceDir = escapeVbsString(options.workspaceDir);
  const lines = [
    "' Hooman CEO Cockpit — Windows Shortcut (.lnk) Creator",
    "Option Explicit",
    "Dim shell, link",
    'Set shell = CreateObject("WScript.Shell")',
    "",
  ];

  for (const shortcutPath of options.shortcutPaths) {
    const escapedPath = escapeVbsString(shortcutPath);
    lines.push(
      `Set link = shell.CreateShortcut("${escapedPath}")`,
      'link.TargetPath = shell.ExpandEnvironmentStrings("%SystemRoot%\\System32\\wscript.exe")',
      `link.Arguments = Chr(34) & "${vbsPath}" & Chr(34)`,
      `link.WorkingDirectory = "${workspaceDir}"`,
      `link.Description = "${appName}"`,
      "link.WindowStyle = 7",
      'link.IconLocation = shell.ExpandEnvironmentStrings("%SystemRoot%\\System32\\SHELL32.dll") & ",13"',
      "link.Save",
      "",
    );
  }

  return lines.join("\r\n");
}

/**
 * Generates the macOS `Info.plist` for `Hooman Cockpit.app`.
 */
export function generateMacInfoPlist(appName = DEFAULT_APP_NAME): string {
  const safeName = escapeXml(appName);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>CFBundleDevelopmentRegion</key>",
    "  <string>en</string>",
    "  <key>CFBundleDisplayName</key>",
    `  <string>${safeName}</string>`,
    "  <key>CFBundleExecutable</key>",
    "  <string>hooman-cockpit</string>",
    "  <key>CFBundleIdentifier</key>",
    "  <string>com.hooman.cockpit</string>",
    "  <key>CFBundleInfoDictionaryVersion</key>",
    "  <string>6.0</string>",
    "  <key>CFBundleName</key>",
    `  <string>${safeName}</string>`,
    "  <key>CFBundlePackageType</key>",
    "  <string>APPL</string>",
    "  <key>CFBundleShortVersionString</key>",
    "  <string>1.0.0</string>",
    "  <key>CFBundleVersion</key>",
    "  <string>1</string>",
    "  <key>LSMinimumSystemVersion</key>",
    "  <string>12.0</string>",
    "  <key>NSHighResolutionCapable</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/**
 * Generates the executable macOS launcher script placed inside
 * `Hooman Cockpit.app/Contents/MacOS/hooman-cockpit`.
 */
export function generateMacAppLauncherScript(
  config: LauncherTemplateConfig,
): string {
  const port = normalizePort(config.port);
  const url = `http://127.0.0.1:${port}`;
  const healthUrl = `${url}/api/overview`;
  const nodeExpr = escapePosixSingleQuoted(config.nodePath);
  const cliExpr = escapePosixSingleQuoted(config.cliPath);
  const workspaceExpr = escapePosixSingleQuoted(config.workspaceDir);

  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/current/bin:$PATH"',
    `PORT=${port}`,
    `BASE_URL="${url}"`,
    `HEALTH_URL="${healthUrl}"`,
    `NODE_BIN=${nodeExpr}`,
    `CLI_PATH=${cliExpr}`,
    `WORKSPACE_DIR=${workspaceExpr}`,
    'LOG_DIR="$HOME/Library/Logs"',
    'mkdir -p "$LOG_DIR"',
    "",
    'if ! curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then',
    '  cd "$WORKSPACE_DIR" 2>/dev/null || true',
    '  nohup "$NODE_BIN" "$CLI_PATH" cockpit --no-open --port "$PORT" >>"$LOG_DIR/hooman-cockpit.log" 2>&1 &',
    "  for _ in $(seq 1 25); do",
    "    sleep 0.3",
    '    if curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then',
    "      break",
    "    fi",
    "  done",
    "fi",
    "",
    'CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"',
    'EDGE_BIN="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"',
    'if [ -x "$CHROME_BIN" ]; then',
    '  nohup "$CHROME_BIN" "--app=$BASE_URL" >/dev/null 2>&1 &',
    'elif [ -x "$EDGE_BIN" ]; then',
    '  nohup "$EDGE_BIN" "--app=$BASE_URL" >/dev/null 2>&1 &',
    "else",
    '  open "$BASE_URL"',
    "fi",
    "",
  ].join("\n");
}

/**
 * Generates an optional macOS LaunchAgent (`com.hooman.cockpit.plist`) so
 * Hooman Cockpit runs silently in the background on login.
 */
export function generateMacLaunchAgentPlist(
  config: LauncherTemplateConfig,
  logPath = "/tmp/hooman-cockpit.log",
): string {
  const port = normalizePort(config.port);
  const safeNode = escapeXml(config.nodePath);
  const safeCli = escapeXml(config.cliPath);
  const safeWorkspace = escapeXml(config.workspaceDir);
  const safeLog = escapeXml(logPath);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    "  <string>com.hooman.cockpit</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${safeNode}</string>`,
    `    <string>${safeCli}</string>`,
    "    <string>cockpit</string>",
    "    <string>--no-open</string>",
    "    <string>--port</string>",
    `    <string>${port}</string>`,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${safeWorkspace}</string>`,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>StandardOutPath</key>",
    `  <string>${safeLog}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${safeLog}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/**
 * Generates a silent Linux shell launcher script (`hooman-cockpit.sh`).
 */
export function generateLinuxLauncherScript(
  config: LauncherTemplateConfig,
): string {
  const port = normalizePort(config.port);
  const url = `http://127.0.0.1:${port}`;
  const healthUrl = `${url}/api/overview`;
  const nodeExpr = escapePosixSingleQuoted(config.nodePath);
  const cliExpr = escapePosixSingleQuoted(config.cliPath);
  const workspaceExpr = escapePosixSingleQuoted(config.workspaceDir);

  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    `PORT=${port}`,
    `BASE_URL="${url}"`,
    `HEALTH_URL="${healthUrl}"`,
    `NODE_BIN=${nodeExpr}`,
    `CLI_PATH=${cliExpr}`,
    `WORKSPACE_DIR=${workspaceExpr}`,
    'LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/hooman"',
    'mkdir -p "$LOG_DIR"',
    "",
    'if ! curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then',
    '  cd "$WORKSPACE_DIR" 2>/dev/null || true',
    '  nohup "$NODE_BIN" "$CLI_PATH" cockpit --no-open --port "$PORT" >>"$LOG_DIR/cockpit.log" 2>&1 </dev/null &',
    "  for _ in $(seq 1 25); do",
    "    sleep 0.3",
    '    if curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then',
    "      break",
    "    fi",
    "  done",
    "fi",
    "",
    "for browser in microsoft-edge google-chrome chromium chromium-browser; do",
    '  if command -v "$browser" >/dev/null 2>&1; then',
    '    nohup "$browser" "--app=$BASE_URL" >/dev/null 2>&1 </dev/null &',
    "    exit 0",
    "  fi",
    "done",
    "",
    'nohup xdg-open "$BASE_URL" >/dev/null 2>&1 </dev/null &',
    "",
  ].join("\n");
}

/**
 * Generates an XDG `.desktop` entry (`hooman-cockpit.desktop`) for Linux
 * desktop environments.
 */
export function generateLinuxDesktopEntry(options: {
  execPath: string;
  iconPath: string;
  appName?: string;
}): string {
  const appName = options.appName ?? DEFAULT_APP_NAME;
  return [
    "[Desktop Entry]",
    "Version=1.0",
    "Type=Application",
    `Name=${appName}`,
    "GenericName=AI Chief of Staff",
    "Comment=Zero-terminal Hooman CEO Cockpit",
    `Exec="${options.execPath}"`,
    `Icon=${options.iconPath}`,
    "Terminal=false",
    "Categories=Office;Utility;",
    "StartupNotify=true",
    "StartupWMClass=hooman-cockpit",
    "",
  ].join("\n");
}

function writePlannedFiles(files: GeneratedLauncherFile[]): void {
  for (const file of files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.content, "utf8");
    if (file.executable && process.platform !== "win32") {
      chmodSync(file.path, 0o755);
    }
  }
}

/**
 * Installs (or previews with `dryRun: true`) a zero-terminal desktop launcher
 * for Hooman CEO Cockpit on Windows, macOS, or Linux.
 *
 * When `outputDir` is specified, every generated artifact stays strictly inside
 * `outputDir` so callers and tests never touch the host Desktop, Start Menu,
 * `~/Applications`, `~/Library/LaunchAgents`, or `~/.local/share/applications`.
 */
export function installDesktopLauncher(
  options: DesktopLauncherOptions = {},
): DesktopLauncherResult {
  const platform = options.platform ?? resolveDefaultPlatform();
  const port = normalizePort(options.port);
  const url = `http://127.0.0.1:${port}`;
  const cliPath = resolve(options.cliPath ?? resolveDefaultCliPath());
  const nodePath =
    options.nodePath ??
    (platform === process.platform ? process.execPath : "node");
  const workspaceDir = resolve(options.workspaceDir ?? process.cwd());
  const appName = options.appName ?? DEFAULT_APP_NAME;
  const dryRun = options.dryRun === true;
  const customOutputDir = options.outputDir
    ? resolve(options.outputDir)
    : undefined;

  const templateConfig: LauncherTemplateConfig = {
    appName,
    port,
    cliPath,
    nodePath,
    workspaceDir,
  };

  const files: GeneratedLauncherFile[] = [];
  const shortcutPaths: string[] = [];
  const instructions: string[] = [];
  let outputDir: string;
  let primaryPath: string;

  if (platform === "win32") {
    outputDir = customOutputDir ?? join(homedir(), ".hooman", "desktop");
    const vbsPath = join(outputDir, "Hooman-Cockpit-Silent.vbs");
    const shortcutScriptPath = join(
      outputDir,
      "Create-Hooman-Cockpit-Shortcut.vbs",
    );

    if (customOutputDir) {
      shortcutPaths.push(join(customOutputDir, "Hooman Cockpit.lnk"));
    } else {
      const desktopLink = join(homedir(), "Desktop", "Hooman Cockpit.lnk");
      const appData =
        process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
      const startMenuLink = join(
        appData,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Hooman Cockpit.lnk",
      );
      shortcutPaths.push(desktopLink, startMenuLink);
    }

    files.push(
      {
        path: vbsPath,
        content: generateWindowsSilentVbs(templateConfig),
        kind: "launcher",
      },
      {
        path: shortcutScriptPath,
        content: generateWindowsShortcutVbs({
          vbsPath,
          shortcutPaths,
          workspaceDir,
          appName,
        }),
        kind: "shortcut",
      },
    );

    primaryPath = vbsPath;

    if (!dryRun) {
      writePlannedFiles(files);
      const shouldRunShortcutScript =
        options.createShortcut ??
        (process.platform === "win32" && !customOutputDir);
      if (shouldRunShortcutScript && process.platform === "win32") {
        for (const shortcutPath of shortcutPaths) {
          mkdirSync(dirname(shortcutPath), { recursive: true });
        }
        execFileSync("cscript.exe", ["//nologo", shortcutScriptPath], {
          stdio: "ignore",
          windowsHide: true,
        });
      }
    }

    instructions.push(
      `Silent launcher created at ${vbsPath}.`,
      `Double-click "Hooman Cockpit" (or run wscript.exe "${vbsPath}") to open ${url} with no terminal window.`,
    );
  } else if (platform === "darwin") {
    outputDir = customOutputDir ?? join(homedir(), "Applications");
    const appBundleDir = join(outputDir, "Hooman Cockpit.app");
    const infoPlistPath = join(appBundleDir, "Contents", "Info.plist");
    const executablePath = join(
      appBundleDir,
      "Contents",
      "MacOS",
      "hooman-cockpit",
    );
    const iconPath = join(
      appBundleDir,
      "Contents",
      "Resources",
      "hooman-cockpit.svg",
    );

    files.push(
      {
        path: infoPlistPath,
        content: generateMacInfoPlist(appName),
        kind: "manifest",
      },
      {
        path: executablePath,
        content: generateMacAppLauncherScript(templateConfig),
        executable: true,
        kind: "launcher",
      },
      {
        path: iconPath,
        content: generateCockpitIconSvg(),
        kind: "icon",
      },
    );

    if (options.installAutoStart !== false) {
      const launchAgentPath = customOutputDir
        ? join(customOutputDir, "com.hooman.cockpit.plist")
        : join(
            homedir(),
            "Library",
            "LaunchAgents",
            "com.hooman.cockpit.plist",
          );
      const logPath = customOutputDir
        ? join(customOutputDir, "hooman-cockpit.log")
        : join(homedir(), "Library", "Logs", "hooman-cockpit.log");
      files.push({
        path: launchAgentPath,
        content: generateMacLaunchAgentPlist(templateConfig, logPath),
        kind: "autostart",
      });
      shortcutPaths.push(launchAgentPath);
      instructions.push(
        `LaunchAgent written to ${launchAgentPath}. Enable auto-start with: launchctl load -w "${launchAgentPath}"`,
      );
    }

    primaryPath = appBundleDir;
    shortcutPaths.unshift(appBundleDir);

    if (!dryRun) {
      writePlannedFiles(files);
    }

    instructions.unshift(
      `macOS app bundle created at ${appBundleDir}. Open it from Finder, Spotlight, or Dock to launch ${url}.`,
    );
  } else {
    outputDir = customOutputDir ?? join(homedir(), ".hooman", "desktop");
    const launcherScriptPath = join(outputDir, "hooman-cockpit.sh");
    const iconPath = join(outputDir, "hooman-cockpit.svg");
    const desktopEntryPath = customOutputDir
      ? join(customOutputDir, "hooman-cockpit.desktop")
      : join(
          homedir(),
          ".local",
          "share",
          "applications",
          "hooman-cockpit.desktop",
        );

    files.push(
      {
        path: launcherScriptPath,
        content: generateLinuxLauncherScript(templateConfig),
        executable: true,
        kind: "launcher",
      },
      {
        path: iconPath,
        content: generateCockpitIconSvg(),
        kind: "icon",
      },
      {
        path: desktopEntryPath,
        content: generateLinuxDesktopEntry({
          execPath: launcherScriptPath,
          iconPath,
          appName,
        }),
        kind: "manifest",
      },
    );

    primaryPath = desktopEntryPath;
    shortcutPaths.push(desktopEntryPath);

    if (!dryRun) {
      writePlannedFiles(files);
    }

    instructions.push(
      `Desktop entry created at ${desktopEntryPath}.`,
      `Launch "${appName}" from your application menu to open ${url} silently.`,
    );
  }

  return {
    platform,
    port,
    url,
    cliPath,
    workspaceDir,
    outputDir,
    dryRun,
    primaryPath,
    files,
    shortcutPaths,
    instructions,
  };
}
