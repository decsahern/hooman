import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateCockpitIconSvg,
  installDesktopLauncher,
} from "../src/desktop/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Cross-platform zero-terminal desktop launchers", () => {
  it("generates silent Windows VBS launcher and .lnk shortcut helper strictly inside temp outputDir", () => {
    const outDir = createTempDir("hooman-win32-");
    const workspaceDir = createTempDir("hooman-ws-");
    const cliPath = join(workspaceDir, "dist", "cli.js");

    const result = installDesktopLauncher({
      platform: "win32",
      port: 4288,
      cliPath,
      workspaceDir,
      outputDir: outDir,
      createShortcut: false,
    });

    expect(result.platform).toBe("win32");
    expect(result.port).toBe(4288);
    expect(result.url).toBe("http://127.0.0.1:4288");
    expect(result.dryRun).toBe(false);

    const vbsPath = join(outDir, "Hooman-Cockpit-Silent.vbs");
    const shortcutHelperPath = join(
      outDir,
      "Create-Hooman-Cockpit-Shortcut.vbs",
    );
    expect(result.primaryPath).toBe(vbsPath);
    expect(existsSync(vbsPath)).toBe(true);
    expect(existsSync(shortcutHelperPath)).toBe(true);

    const vbs = readFileSync(vbsPath, "utf8");
    expect(vbs).toContain('CreateObject("WScript.Shell")');
    expect(vbs).toContain("shell.Run serverCmd, 0, False");
    expect(vbs).toContain("http://127.0.0.1:4288/api/overview");
    expect(vbs).toContain("cockpit --no-open --port 4288");
    expect(vbs).toContain("msedge.exe");
    expect(vbs).toContain("chrome.exe");
    expect(vbs).toContain("--app=");
    expect(vbs).toContain("shell.Run baseUrl, 1, False");
    expect(vbs).not.toContain("Err.Number = 0 And http.Status");
    expect(vbs).toContain("statusCode = http.Status");
    expect(vbs).toContain("For attempt = 1 To 40");

    const shortcutVbs = readFileSync(shortcutHelperPath, "utf8");
    expect(shortcutVbs).toContain("CreateShortcut");
    expect(shortcutVbs).toContain("Hooman Cockpit.lnk");
    expect(shortcutVbs).toContain("wscript.exe");
    expect(shortcutVbs).toContain("Hooman-Cockpit-Silent.vbs");
    expect(shortcutVbs).toContain("link.WindowStyle = 7");
  });

  it("generates macOS Hooman Cockpit.app bundle and optional com.hooman.cockpit.plist LaunchAgent inside temp outputDir", () => {
    const outDir = createTempDir("hooman-darwin-");
    const workspaceDir = createTempDir("hooman-ws-");
    const cliPath = join(workspaceDir, "dist", "cli.js");

    const result = installDesktopLauncher({
      platform: "darwin",
      port: 4173,
      cliPath,
      workspaceDir,
      outputDir: outDir,
    });

    const appBundle = join(outDir, "Hooman Cockpit.app");
    const infoPlistPath = join(appBundle, "Contents", "Info.plist");
    const execPath = join(appBundle, "Contents", "MacOS", "hooman-cockpit");
    const launchAgentPath = join(outDir, "com.hooman.cockpit.plist");

    expect(result.primaryPath).toBe(appBundle);
    expect(existsSync(infoPlistPath)).toBe(true);
    expect(existsSync(execPath)).toBe(true);
    expect(existsSync(launchAgentPath)).toBe(true);

    const infoPlist = readFileSync(infoPlistPath, "utf8");
    expect(infoPlist).toContain("<key>CFBundleIdentifier</key>");
    expect(infoPlist).toContain("<string>com.hooman.cockpit</string>");
    expect(infoPlist).toContain("<string>hooman-cockpit</string>");

    const launcherScript = readFileSync(execPath, "utf8");
    expect(launcherScript).toContain("#!/usr/bin/env bash");
    expect(launcherScript).toContain("http://127.0.0.1:4173/api/overview");
    expect(launcherScript).toContain("cockpit --no-open --port");
    expect(launcherScript).toContain("--app=$BASE_URL");

    const launchAgent = readFileSync(launchAgentPath, "utf8");
    expect(launchAgent).toContain("<string>com.hooman.cockpit</string>");
    expect(launchAgent).toContain("<key>RunAtLoad</key>");
    expect(launchAgent).toContain("<true/>");
    expect(launchAgent).toContain("<string>--no-open</string>");

    // Also verify installAutoStart: false omits the LaunchAgent plist.
    const noAutoDir = createTempDir("hooman-darwin-noauto-");
    installDesktopLauncher({
      platform: "darwin",
      cliPath,
      workspaceDir,
      outputDir: noAutoDir,
      installAutoStart: false,
    });
    expect(existsSync(join(noAutoDir, "com.hooman.cockpit.plist"))).toBe(false);
  });

  it("generates Linux .desktop entry and silent launcher script inside temp outputDir", () => {
    const outDir = createTempDir("hooman-linux-");
    const workspaceDir = createTempDir("hooman-ws-");
    const cliPath = join(workspaceDir, "dist", "cli.js");

    const result = installDesktopLauncher({
      platform: "linux",
      port: 4199,
      cliPath,
      workspaceDir,
      outputDir: outDir,
    });

    const desktopFile = join(outDir, "hooman-cockpit.desktop");
    const scriptFile = join(outDir, "hooman-cockpit.sh");
    const iconFile = join(outDir, "hooman-cockpit.svg");

    expect(result.primaryPath).toBe(desktopFile);
    expect(existsSync(desktopFile)).toBe(true);
    expect(existsSync(scriptFile)).toBe(true);
    expect(existsSync(iconFile)).toBe(true);

    const desktop = readFileSync(desktopFile, "utf8");
    expect(desktop).toContain("[Desktop Entry]");
    expect(desktop).toContain("Name=Hooman CEO Cockpit");
    expect(desktop).toContain("Terminal=false");
    expect(desktop).toContain(scriptFile);

    const script = readFileSync(scriptFile, "utf8");
    expect(script).toContain("#!/usr/bin/env bash");
    expect(script).toContain("http://127.0.0.1:4199/api/overview");
    expect(script).toContain("cockpit --no-open --port");
    expect(script).toContain("xdg-open");

    const icon = readFileSync(iconFile, "utf8");
    expect(icon).toContain("#0091cd");
    expect(generateCockpitIconSvg()).toContain("#0091cd");
  });

  it("supports dryRun without writing any files to disk", () => {
    const outDir = join(createTempDir("hooman-dryrun-"), "nested-not-created");

    for (const platform of ["win32", "darwin", "linux"] as const) {
      const result = installDesktopLauncher({
        platform,
        outputDir: outDir,
        dryRun: true,
      });
      expect(result.dryRun).toBe(true);
      expect(result.files.length).toBeGreaterThanOrEqual(2);
      expect(existsSync(outDir)).toBe(false);
    }
  });
});

describe("Packaged Electron desktop shell (desktop/)", () => {
  it("contains valid package.json, main.mjs, preload.mjs, electron-builder.yml, and README.md", () => {
    const pkgPath = join(repoRoot, "desktop", "package.json");
    const mainPath = join(repoRoot, "desktop", "main.mjs");
    const preloadPath = join(repoRoot, "desktop", "preload.mjs");
    const builderPath = join(repoRoot, "desktop", "electron-builder.yml");
    const readmePath = join(repoRoot, "desktop", "README.md");

    for (const filePath of [
      pkgPath,
      mainPath,
      preloadPath,
      builderPath,
      readmePath,
    ]) {
      expect(existsSync(filePath)).toBe(true);
    }

    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      type: string;
      main: string;
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.type).toBe("module");
    expect(pkg.main).toBe("main.mjs");
    expect(pkg.scripts.dev).toBeDefined();
    expect(pkg.scripts["package:win"]).toBeDefined();
    expect(pkg.scripts["package:mac"]).toBeDefined();
    expect(pkg.scripts["package:linux"]).toBeDefined();
    expect(pkg.devDependencies.electron).toBeDefined();
    expect(pkg.devDependencies["electron-builder"]).toBeDefined();

    // Verify JS syntax cleanly parses under Node 24 ESM.
    execFileSync(process.execPath, ["--check", mainPath], { stdio: "pipe" });
    execFileSync(process.execPath, ["--check", preloadPath], { stdio: "pipe" });

    const mainSrc = readFileSync(mainPath, "utf8");
    expect(mainSrc).toContain("127.0.0.1");
    expect(mainSrc).toContain('title: "Hooman CEO Cockpit"');
    expect(mainSrc).toContain("width: 1280");
    expect(mainSrc).toContain("height: 840");
    expect(mainSrc).toContain("Open Cockpit");
    expect(mainSrc).toContain("Morning Brief");
    expect(mainSrc).toContain("Pending Approvals");
    expect(mainSrc).toContain("Check Approvals Now");
    expect(mainSrc).toContain("Quit");
    expect(mainSrc).toContain("/api/approvals?status=pending");
    expect(mainSrc).toContain("new Notification(");
    expect(mainSrc).toContain("#0091cd");

    const preloadSrc = readFileSync(preloadPath, "utf8");
    expect(preloadSrc).toContain("contextBridge.exposeInMainWorld");
    expect(preloadSrc).toContain("isDesktopApp: true");
    expect(preloadSrc).toContain("platform: process.platform");

    const builderYml = readFileSync(builderPath, "utf8");
    expect(builderYml).toContain("oneClick: true");
    expect(builderYml).toContain("createDesktopShortcut: true");
    expect(builderYml).toContain("createStartMenuShortcut: true");
    expect(builderYml).toContain("dmg");
    expect(builderYml).toContain("nsis");

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("npm run dev");
    expect(readme).toContain("npm run package:win");
    expect(readme).toContain("npm run package:mac");
  });
});

describe("Turnkey hosted cloud deploy kit (deploy/) and tsconfig.json", () => {
  it("contains valid Dockerfile, Caddyfile, docker-compose.cloud.yml, and README.md", () => {
    const dockerfilePath = join(repoRoot, "deploy", "Dockerfile");
    const caddyfilePath = join(repoRoot, "deploy", "Caddyfile");
    const composePath = join(repoRoot, "deploy", "docker-compose.cloud.yml");
    const readmePath = join(repoRoot, "deploy", "README.md");

    for (const filePath of [
      dockerfilePath,
      caddyfilePath,
      composePath,
      readmePath,
    ]) {
      expect(existsSync(filePath)).toBe(true);
    }

    const dockerfile = readFileSync(dockerfilePath, "utf8");
    expect(dockerfile).toContain("FROM node:24-slim AS builder");
    expect(dockerfile).toContain("RUN npm run build");
    expect(dockerfile).toContain("COPY --from=builder /app/dist ./dist");
    expect(dockerfile).toContain("EXPOSE 4173");

    const caddyfile = readFileSync(caddyfilePath, "utf8");
    expect(caddyfile).toContain("{$HOOMAN_DOMAIN:ai.example.com}");
    expect(caddyfile).toContain("reverse_proxy cockpit:4173");
    expect(caddyfile).toContain("Strict-Transport-Security");
    expect(caddyfile).toContain("X-Content-Type-Options");

    const compose = readFileSync(composePath, "utf8");
    expect(compose).toContain("caddy:");
    expect(compose).toContain("hooman-cockpit:");
    expect(compose).toContain("hooman-daemon:");
    expect(compose).toContain('HOOMAN_CONSOLE_HOST: "0.0.0.0"');
    expect(compose).toContain("HOOMAN_CONSOLE_AUTH_TOKEN");
    expect(compose).toContain("- cockpit");
    expect(compose).toContain("hooman-data:");
    expect(compose).toContain("hooman-workspace:");

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("docker compose");
    expect(readme).toContain("HOOMAN_CONSOLE_AUTH_TOKEN");
  });

  it("excludes desktop from root tsconfig.json", () => {
    const tsconfig = JSON.parse(
      readFileSync(join(repoRoot, "tsconfig.json"), "utf8"),
    ) as { exclude?: string[] };
    expect(tsconfig.exclude).toContain("desktop");
  });
});
