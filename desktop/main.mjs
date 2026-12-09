import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray,
} from "electron";

const __dirname = dirname(fileURLToPath(import.meta.url));
const COCKPIT_HOST = "127.0.0.1";
const COCKPIT_PORT = Number.parseInt(
  process.env.HOOMAN_COCKPIT_PORT ?? "4173",
  10,
);
const APPROVAL_POLL_MS = Number.parseInt(
  process.env.HOOMAN_APPROVAL_POLL_MS ?? "30000",
  10,
);
const WORKSPACE_DIR =
  process.env.HOOMAN_WORKSPACE_DIR?.trim() || app.getPath("home");

let baseUrl = `http://${COCKPIT_HOST}:${COCKPIT_PORT}`;
let mainWindow = null;
let tray = null;
let embeddedServer = null;
let cliProcess = null;
let approvalPollTimer = null;
let isQuitting = false;
let pendingCount = 0;
const seenApprovalIds = new Set();

function createBrandIcon(size = 32) {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">`,
    '<rect width="64" height="64" rx="14" fill="#0091cd"/>',
    '<path d="M18 16h8v12.5h12V16h8v32h-8V35.5H26V48h-8V16z" fill="#ffffff"/>',
    "</svg>",
  ].join("");
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
  return nativeImage.createFromDataURL(dataUrl);
}

async function isCockpitHealthy(url) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${url}/api/overview`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return res.ok || res.status === 401;
  } catch {
    return false;
  }
}

async function waitForCockpit(url, maxAttempts = 40) {
  for (let i = 0; i < maxAttempts; i += 1) {
    if (await isCockpitHealthy(url)) {
      return true;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  return false;
}

function resolveCoreDistPath(...segments) {
  const candidates = [
    resolve(__dirname, "..", "dist", ...segments),
    join(process.resourcesPath ?? __dirname, "hooman", "dist", ...segments),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

async function bootCockpitServer() {
  if (await isCockpitHealthy(baseUrl)) {
    return baseUrl;
  }

  const serverModulePath = resolveCoreDistPath("console", "server.js");
  if (existsSync(serverModulePath)) {
    try {
      const mod = await import(pathToFileURL(serverModulePath).href);
      if (typeof mod.createConsoleServer === "function") {
        embeddedServer = mod.createConsoleServer({
          cwd: WORKSPACE_DIR,
          host: COCKPIT_HOST,
          port: COCKPIT_PORT,
        });
        const bound = await embeddedServer.start();
        baseUrl = `http://${bound.host}:${bound.port}`;
        return baseUrl;
      }
    } catch {
      // Fall back to spawning the compiled CLI below.
    }
  }

  const cliPath = resolveCoreDistPath("cli.js");
  if (!existsSync(cliPath)) {
    throw new Error(
      `Hooman build output not found at ${cliPath}. Run "npm run build" in the repository root first.`,
    );
  }

  cliProcess = spawn(
    process.execPath,
    [cliPath, "cockpit", "--no-open", "--port", String(COCKPIT_PORT)],
    {
      cwd: WORKSPACE_DIR,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        HOOMAN_CONSOLE_HOST: COCKPIT_HOST,
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );

  const healthy = await waitForCockpit(baseUrl);
  if (!healthy) {
    throw new Error(`Hooman Cockpit failed to start on ${baseUrl}.`);
  }
  return baseUrl;
}

function showCockpitWindow(hash = "") {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(hash);
    return;
  }
  if (hash) {
    const target = `${baseUrl}/${hash.startsWith("#") ? hash : `#${hash}`}`;
    void mainWindow.loadURL(target);
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(initialHash = "") {
  mainWindow = new BrowserWindow({
    title: "Hooman CEO Cockpit",
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0f172a",
    autoHideMenuBar: true,
    icon: createBrandIcon(64),
    webPreferences: {
      preload: join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const targetUrl = initialHash
    ? `${baseUrl}/${initialHash.startsWith("#") ? initialHash : `#${initialHash}`}`
    : baseUrl;
  void mainWindow.loadURL(targetUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function refreshTrayMenu() {
  if (!tray) return;
  const approvalsLabel =
    pendingCount > 0
      ? `Pending Approvals (${pendingCount})`
      : "Pending Approvals";

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open Cockpit",
      click: () => showCockpitWindow(),
    },
    {
      label: "Morning Brief",
      click: () => showCockpitWindow("#chief-of-staff"),
    },
    {
      label: approvalsLabel,
      click: () => showCockpitWindow("#approvals"),
    },
    {
      label: "Check Approvals Now",
      click: () => {
        void pollPendingApprovals({ manual: true });
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip(
    pendingCount > 0
      ? `Hooman CEO Cockpit (${pendingCount} pending approvals)`
      : "Hooman CEO Cockpit",
  );
  tray.setContextMenu(contextMenu);
}

function setupTray() {
  tray = new Tray(createBrandIcon(16));
  tray.on("click", () => showCockpitWindow());
  tray.on("double-click", () => showCockpitWindow());
  refreshTrayMenu();
}

async function pollPendingApprovals({ manual = false } = {}) {
  try {
    const res = await fetch(`${baseUrl}/api/approvals?status=pending`);
    if (!res.ok) return;
    const data = await res.json();
    const approvals = Array.isArray(data?.approvals) ? data.approvals : [];
    pendingCount = approvals.length;
    refreshTrayMenu();

    const newlyArrived = [];
    for (const item of approvals) {
      const id = typeof item?.id === "string" ? item.id : "";
      if (id && !seenApprovalIds.has(id)) {
        seenApprovalIds.add(id);
        newlyArrived.push(item);
      }
    }

    if (Notification.isSupported() && newlyArrived.length > 0) {
      const first = newlyArrived[0];
      const title =
        newlyArrived.length === 1
          ? "Hooman approval needed"
          : `${newlyArrived.length} Hooman approvals needed`;
      const body =
        typeof first?.title === "string" && first.title.trim()
          ? first.title.trim()
          : "Review pending actions in Hooman CEO Cockpit.";
      const notice = new Notification({ title, body });
      notice.on("click", () => showCockpitWindow("#approvals"));
      notice.show();
    } else if (manual && Notification.isSupported() && approvals.length === 0) {
      new Notification({
        title: "Hooman CEO Cockpit",
        body: "No pending approvals right now.",
      }).show();
    }
  } catch {
    // Ignore transient network errors while polling localhost.
  }
}

async function shutdownBackend() {
  if (approvalPollTimer) {
    clearInterval(approvalPollTimer);
    approvalPollTimer = null;
  }
  if (embeddedServer && typeof embeddedServer.close === "function") {
    await embeddedServer.close().catch(() => {});
    embeddedServer = null;
  }
  if (cliProcess && !cliProcess.killed) {
    cliProcess.kill();
    cliProcess = null;
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showCockpitWindow();
  });

  app.whenReady().then(async () => {
    await bootCockpitServer();
    createMainWindow();
    setupTray();
    void pollPendingApprovals();
    approvalPollTimer = setInterval(
      () => {
        void pollPendingApprovals();
      },
      Number.isFinite(APPROVAL_POLL_MS) && APPROVAL_POLL_MS >= 5000
        ? APPROVAL_POLL_MS
        : 30000,
    );

    app.on("activate", () => {
      showCockpitWindow();
    });
  });

  app.on("window-all-closed", () => {
    // Stay resident in the OS system tray until the user chooses Quit.
  });

  app.on("before-quit", () => {
    isQuitting = true;
    void shutdownBackend();
  });
}
