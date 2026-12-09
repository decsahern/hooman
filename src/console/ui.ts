export function renderConsoleSvgIcon(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#0f1419"/>
  <circle cx="32" cy="32" r="20" fill="#0091cd"/>
  <path d="M22 21v22M42 21v22M22 32h20" stroke="#ffffff" stroke-width="5" stroke-linecap="round"/>
</svg>`;
}

export function renderConsoleManifest(): string {
  return JSON.stringify(
    {
      name: "Hooman CEO Cockpit",
      short_name: "Hooman",
      start_url: "/",
      display: "standalone",
      background_color: "#0f1419",
      theme_color: "#0091cd",
      icons: [
        {
          src: "/icon.svg",
          sizes: "64x64",
          type: "image/svg+xml",
        },
      ],
    },
    null,
    2,
  );
}

export function renderConsoleHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0091cd" />
  <link rel="manifest" href="/manifest.json" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <title>Hooman CEO Cockpit</title>
  <style>
    :root {
      --primary: #0091cd;
      --secondary: #56a0d3;
      --warning: #ecb731;
      --error: #ee4c58;
      --success: #8ec06c;
      --info: #c4dff6;
      --muted: #9ba5a8;
      --bg: #0f1419;
      --panel: #161d24;
      --border: #27323d;
      --fg: #eef3f7;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--fg);
      line-height: 1.45;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 20px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 14px; }
    .dot { width: 10px; height: 10px; border-radius: 9999px; background: var(--primary); }
    .dot.warn { background: var(--warning); }
    .dot.ok { background: var(--success); }
    nav { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .header-actions { display: flex; align-items: center; gap: 8px; }
    .user-meta { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
    .tab {
      background: transparent;
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 5px 10px;
      font-size: 12px;
      height: 30px;
      cursor: pointer;
    }
    .tab:hover { color: var(--fg); border-color: var(--secondary); }
    .tab.active { background: var(--primary); color: #fff; border-color: var(--primary); }
    main { max-width: 1120px; margin: 18px auto; padding: 0 18px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 14px;
    }
    .label { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
    .value { font-size: 20px; font-weight: 600; }
    .toolbar { display: flex; gap: 8px; margin-bottom: 12px; align-items: center; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .field label { font-size: 11.5px; color: var(--muted); }
    input, select, textarea {
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12.5px;
      font-family: inherit;
    }
    input, select { height: 32px; }
    .toolbar input { flex: 1; }
    .field input, .field select { width: 100%; }
    textarea { width: 100%; min-height: 100px; resize: vertical; }
    .btn {
      height: 32px;
      border-radius: 6px;
      padding: 0 12px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }
    .btn:hover { border-color: var(--secondary); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary { background: var(--primary); color: #fff; border-color: var(--primary); }
    .btn-primary:hover { background: var(--secondary); border-color: var(--secondary); }
    .btn-ghost { border-color: transparent; color: var(--muted); }
    .btn-ghost:hover { color: var(--fg); border-color: var(--border); }
    .btn-success { color: var(--success); border-color: var(--success); }
    .btn-warn { color: var(--warning); border-color: var(--warning); }
    .btn-error { color: var(--error); border-color: var(--error); }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 11px;
      border: 1px solid var(--border);
      color: var(--info);
      margin-right: 4px;
    }
    .pill.confirmed, .pill.allowed, .pill.connected, .pill.completed { color: var(--success); border-color: var(--success); }
    .pill.candidate, .pill.pending, .pill.waiting_approval, .pill.waiting_schedule, .pill.queued { color: var(--warning); border-color: var(--warning); }
    .pill.running { color: var(--primary); border-color: var(--primary); }
    .pill.error, .pill.restricted, .pill.failed { color: var(--error); border-color: var(--error); }
    .pill.superseded, .pill.denied, .pill.cancelled, .pill.skipped { color: var(--muted); }
    .progress-track { width: 100%; height: 6px; border-radius: 9999px; background: var(--bg); border: 1px solid var(--border); overflow: hidden; }
    .progress-fill { height: 100%; border-radius: 9999px; background: var(--primary); }
    .progress-fill.warn { background: var(--warning); }
    .progress-fill.err { background: var(--error); }
    .kpi-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .kpi-table th, .kpi-table td { text-align: left; padding: 6px 8px; border-top: 1px solid var(--border); }
    .kpi-table th { color: var(--muted); font-weight: 500; font-size: 11px; border-top: none; }
    .kpi-table td.num, .kpi-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
    .delta-up { color: var(--success); font-weight: 500; }
    .delta-down { color: var(--error); font-weight: 500; }
    .delta-flat { color: var(--muted); }
    .form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; align-items: end; }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .chat-box { max-height: 380px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px; }
    .msg { padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border); font-size: 13px; white-space: pre-wrap; }
    .msg.user { background: #132230; border-color: var(--secondary); }
    .msg.assistant { background: var(--panel); }
    .notice {
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 12px;
      margin-bottom: 12px;
      border: 1px solid var(--border);
      background: var(--panel);
    }
    .notice.error { border-color: var(--error); color: var(--error); }
    .notice.success { border-color: var(--success); color: var(--success); }
    .notice.info { border-color: var(--secondary); color: var(--info); }
    pre {
      background: #0b0f13;
      padding: 10px;
      border-radius: 6px;
      overflow-x: auto;
      font-size: 12px;
      color: var(--info);
      margin: 8px 0 0;
      white-space: pre-wrap;
    }
    .auth-shell {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .auth-card {
      width: 100%;
      max-width: 390px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 22px;
    }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(8, 12, 16, 0.78);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 50;
    }
    .modal {
      width: 100%;
      max-width: 580px;
      max-height: 90vh;
      overflow-y: auto;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 18px;
    }
    .modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }
    .stepper {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 14px;
    }
    .step-item {
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11.5px;
      color: var(--muted);
    }
    .step-item.active { border-color: var(--primary); color: var(--fg); }
    .step-item.done { border-color: var(--success); color: var(--success); }
    .modal-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div id="auth-screen" class="auth-shell hidden">
    <div class="auth-card">
      <div class="brand" style="margin-bottom:10px;"><span class="dot"></span>Hooman CEO Cockpit</div>
      <div style="font-size:15px;font-weight:600;margin-bottom:4px;">Sign in to continue</div>
      <p style="font-size:12px;color:var(--muted);margin:0 0 14px;">Enter your cockpit access token to open your executive workspace.</p>
      <div id="auth-error" class="notice error hidden"></div>
      <form id="auth-form" onsubmit="submitLogin(event)">
        <div class="field">
          <label for="login-token">Access token</label>
          <input id="login-token" type="password" autocomplete="current-password" placeholder="Paste access token" required />
        </div>
        <div class="field">
          <label for="login-email">Work email (optional, for role lookup)</label>
          <input id="login-email" type="email" autocomplete="email" placeholder="ceo@company.com" />
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;margin-top:4px;">Sign in</button>
      </form>
    </div>
  </div>

  <div id="cockpit-shell">
    <header>
      <div class="brand"><span class="dot" id="status-dot"></span><span id="brand-title">Hooman CEO Cockpit</span></div>
      <nav>
        <button class="tab active" data-tab="chat">Home &amp; chat</button>
        <button class="tab" data-tab="approvals" id="tab-approvals">Approvals</button>
        <button class="tab" data-tab="jobs">Jobs &amp; margin</button>
        <button class="tab" data-tab="chief">Chief of staff</button>
        <button class="tab" data-tab="knowledge">Knowledge &amp; entities</button>
        <button class="tab" data-tab="workflows">Workflows &amp; artifacts</button>
        <button class="tab" data-tab="connectors">Connectors</button>
        <button class="tab" data-tab="governance">Governance &amp; spend</button>
      </nav>
      <div class="header-actions">
        <button class="btn" id="btn-open-setup" onclick="openSetupWizard(1)">Setup wizard</button>
        <div id="auth-user-box" class="user-meta hidden"></div>
      </div>
    </header>
    <main>
      <div id="global-notice" class="notice hidden"></div>
      <div id="app">Loading...</div>
    </main>
  </div>

  <div id="setup-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="First-run setup wizard">
    <div class="modal" id="setup-modal-body"></div>
  </div>

  <script>
    let currentTab = "chat";
    let chatHistory = [];
    let latestBrief = "";
    let authState = { authEnabled: false, authenticated: true, user: null };
    let setupState = { configured: true, hasWorkspace: true, hasModel: true };
    let wizardOpen = false;
    let wizardStep = 1;
    let wizardDismissed = false;
    let wizardForm = {
      companyName: "",
      dailyBudgetUsd: "10",
      provider: "anthropic",
      apiKey: "",
      modelId: "claude-sonnet-4-6",
      baseUrl: "",
    };
    let wizardError = "";
    let wizardConnectors = [];
    let digestState = {
      channel: "slack",
      webhookUrl: "",
      title: "Executive Morning Brief",
      markdown: "",
      status: null,
      statusType: "info",
    };
    let graphPreviewState = {
      query: "",
      loading: false,
      result: null,
      error: null,
    };
    let latestTurnaroundReport = "";

    const PROVIDER_DEFAULTS = {
      anthropic: { label: "Anthropic (Claude)", model: "claude-sonnet-4-6", needsKey: true, supportsBaseUrl: true },
      openai: { label: "OpenAI (GPT)", model: "gpt-5.5", needsKey: true, supportsBaseUrl: true },
      google: { label: "Google (Gemini)", model: "gemini-3.5-flash", needsKey: true, supportsBaseUrl: false },
      openrouter: { label: "OpenRouter", model: "google/gemma-4-26b-a4b-it:free", needsKey: true, supportsBaseUrl: true },
      ollama: { label: "Ollama (local)", model: "gemma4:e4b", needsKey: false, supportsBaseUrl: true },
      azure: { label: "Azure OpenAI", model: "gpt-5.4-mini", needsKey: true, supportsBaseUrl: true },
      groq: { label: "Groq", model: "openai/gpt-oss-20b", needsKey: true, supportsBaseUrl: true },
      xai: { label: "xAI (Grok)", model: "grok-4.3", needsKey: true, supportsBaseUrl: true },
      bedrock: { label: "AWS Bedrock", model: "anthropic.claude-sonnet-4-6", needsKey: false, supportsBaseUrl: false },
      "llama-cpp": { label: "llama.cpp (local)", model: "unsloth/gemma-4-E2B-it-GGUF:Q4_K_M", needsKey: false, supportsBaseUrl: false },
    };

    function showNotice(text, type) {
      const el = document.getElementById("global-notice");
      if (!el) return;
      if (!text) {
        el.className = "notice hidden";
        el.textContent = "";
        return;
      }
      el.className = "notice " + (type || "info");
      el.textContent = text;
    }

    async function api(path, opts) {
      const res = await fetch(path, opts);
      let data = {};
      try {
        data = await res.json();
      } catch {}
      if (res.status === 401 && path !== "/api/auth/login") {
        authState = { ...authState, authEnabled: true, authenticated: false, user: null };
        renderAuthGate();
        throw new Error(data.error || "Authentication required");
      }
      if (res.status === 403) {
        showNotice(data.error || "You do not have permission for this action.", "error");
      }
      return { ok: res.ok, status: res.status, data };
    }

    function esc(str) {
      return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function renderAuthGate() {
      const authEl = document.getElementById("auth-screen");
      const shellEl = document.getElementById("cockpit-shell");
      const userBox = document.getElementById("auth-user-box");

      if (authState.authEnabled && !authState.authenticated) {
        authEl.classList.remove("hidden");
        shellEl.classList.add("hidden");
        closeSetupWizard(false);
        return;
      }

      authEl.classList.add("hidden");
      shellEl.classList.remove("hidden");

      if (authState.authEnabled && authState.user) {
        userBox.classList.remove("hidden");
        const label = authState.user.email || authState.user.name || authState.user.id;
        userBox.innerHTML =
          "<span>" + esc(label) + "</span>" +
          "<span class='pill'>" + esc(authState.user.role) + "</span>" +
          (authState.user.method === "cookie"
            ? "<button class='btn btn-ghost' onclick='submitLogout()'>Sign out</button>"
            : "");
      } else {
        userBox.classList.add("hidden");
        userBox.innerHTML = "";
      }
    }

    async function submitLogin(ev) {
      ev.preventDefault();
      const errEl = document.getElementById("auth-error");
      errEl.classList.add("hidden");
      const token = document.getElementById("login-token")?.value || "";
      const email = document.getElementById("login-email")?.value?.trim() || "";
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token, email: email || undefined }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          errEl.textContent = data.error || "Sign-in failed.";
          errEl.classList.remove("hidden");
          return;
        }
        document.getElementById("login-token").value = "";
        await bootstrap();
      } catch (err) {
        errEl.textContent = err?.message || "Unable to reach server.";
        errEl.classList.remove("hidden");
      }
    }

    async function submitLogout() {
      await fetch("/api/auth/logout", { method: "POST" });
      authState = { ...authState, authenticated: false, user: null };
      renderAuthGate();
    }

    async function loadSetupStatus() {
      const { data } = await api("/api/setup/status");
      setupState = data || { configured: false, hasWorkspace: false, hasModel: false };

      const dot = document.getElementById("status-dot");
      if (dot) {
        dot.className = setupState.configured ? "dot ok" : "dot warn";
      }
      const brand = document.getElementById("brand-title");
      if (brand) {
        brand.textContent = setupState.orgName
          ? setupState.orgName + " — Hooman Cockpit"
          : "Hooman CEO Cockpit";
      }
      if (setupState.orgName && !wizardForm.companyName) {
        wizardForm.companyName = setupState.orgName;
      }
      if (setupState.dailyBudgetUsd) {
        wizardForm.dailyBudgetUsd = String(setupState.dailyBudgetUsd);
      }
      if (setupState.provider && PROVIDER_DEFAULTS[setupState.provider]) {
        wizardForm.provider = setupState.provider;
      }
      if (setupState.modelId) {
        wizardForm.modelId = setupState.modelId;
      }
      if (!setupState.configured && !wizardDismissed) {
        openSetupWizard(1);
      }
    }

    function openSetupWizard(step) {
      wizardStep = step || 1;
      wizardOpen = true;
      wizardError = "";
      document.getElementById("setup-modal").classList.remove("hidden");
      if (wizardStep === 3) {
        refreshWizardConnectors();
      } else {
        renderSetupWizard();
      }
    }

    function closeSetupWizard(markDismissed) {
      wizardOpen = false;
      if (markDismissed) wizardDismissed = true;
      document.getElementById("setup-modal").classList.add("hidden");
    }

    function syncWizardInputs() {
      const cn = document.getElementById("wiz-company");
      const bd = document.getElementById("wiz-budget");
      const pr = document.getElementById("wiz-provider");
      const ak = document.getElementById("wiz-apikey");
      const md = document.getElementById("wiz-model");
      const bu = document.getElementById("wiz-baseurl");
      if (cn) wizardForm.companyName = cn.value;
      if (bd) wizardForm.dailyBudgetUsd = bd.value;
      if (pr) wizardForm.provider = pr.value;
      if (ak) wizardForm.apiKey = ak.value;
      if (md) wizardForm.modelId = md.value;
      if (bu) wizardForm.baseUrl = bu.value;
    }

    function onWizardProviderChange(provider) {
      syncWizardInputs();
      wizardForm.provider = provider;
      const meta = PROVIDER_DEFAULTS[provider];
      if (meta) {
        wizardForm.modelId = meta.model;
      }
      renderSetupWizard();
    }

    async function refreshWizardConnectors() {
      try {
        const { data } = await api("/api/connectors");
        wizardConnectors = data.connectors || [];
      } catch {
        wizardConnectors = [];
      }
      renderSetupWizard();
    }

    function wizardNextFromStep1() {
      syncWizardInputs();
      if (!wizardForm.companyName.trim()) {
        wizardError = "Enter your company or workspace name to continue.";
        renderSetupWizard();
        return;
      }
      wizardError = "";
      wizardStep = 2;
      renderSetupWizard();
    }

    async function wizardSaveStep2() {
      syncWizardInputs();
      wizardError = "";
      const meta = PROVIDER_DEFAULTS[wizardForm.provider] || { needsKey: true };
      if (!wizardForm.companyName.trim()) {
        wizardError = "Company name is required.";
        renderSetupWizard();
        return;
      }
      if (meta.needsKey && !wizardForm.apiKey.trim() && !setupState.hasModel) {
        wizardError = "Paste an API key for " + (meta.label || wizardForm.provider) + ".";
        renderSetupWizard();
        return;
      }
      const budget = Number(wizardForm.dailyBudgetUsd);
      const payload = {
        companyName: wizardForm.companyName.trim(),
        provider: wizardForm.provider,
        apiKey: wizardForm.apiKey.trim() || undefined,
        modelId: wizardForm.modelId.trim() || undefined,
        baseUrl: wizardForm.baseUrl.trim() || undefined,
        dailyBudgetUsd: Number.isFinite(budget) && budget > 0 ? budget : undefined,
      };
      const { ok, data } = await api("/api/setup/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!ok || !data.ok) {
        wizardError = data.error || "Could not save setup configuration.";
        renderSetupWizard();
        return;
      }
      wizardForm.apiKey = "";
      await loadSetupStatus();
      wizardStep = 3;
      await refreshWizardConnectors();
    }

    function renderSetupWizard() {
      if (!wizardOpen) return;
      const body = document.getElementById("setup-modal-body");
      const meta = PROVIDER_DEFAULTS[wizardForm.provider] || PROVIDER_DEFAULTS.anthropic;

      let stepHtml = "";
      if (wizardStep === 1) {
        stepHtml = \`
          <div style="font-size:14px;font-weight:600;margin-bottom:4px;">Name your company workspace</div>
          <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">Hooman initializes local governance policies, org directory, and executive workflows under <code>.hooman/</code>.</p>
          <div class="field">
            <label for="wiz-company">Company name</label>
            <input id="wiz-company" value="\${esc(wizardForm.companyName)}" placeholder="Acme Corp" />
          </div>
          <div class="field">
            <label for="wiz-budget">Daily AI spend guardrail (USD, optional)</label>
            <input id="wiz-budget" type="number" min="1" step="1" value="\${esc(wizardForm.dailyBudgetUsd)}" placeholder="10" />
          </div>
          <div class="modal-footer">
            <button class="btn btn-ghost" onclick="closeSetupWizard(true)">Dismiss &amp; explore</button>
            <button class="btn btn-primary" onclick="wizardNextFromStep1()">Continue</button>
          </div>\`;
      } else if (wizardStep === 2) {
        stepHtml = \`
          <div style="font-size:14px;font-weight:600;margin-bottom:4px;">Pick AI provider &amp; credentials</div>
          <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">Saved directly to your local Hooman config. API keys never leave your machine or appear in status responses.</p>
          <div class="field">
            <label for="wiz-provider">AI provider</label>
            <select id="wiz-provider" onchange="onWizardProviderChange(this.value)">
              \${Object.entries(PROVIDER_DEFAULTS).map(([id, info]) =>
                "<option value='" + id + "'" + (wizardForm.provider === id ? " selected" : "") + ">" + esc(info.label) + "</option>"
              ).join("")}
            </select>
          </div>
          \${meta.needsKey ? \`
          <div class="field">
            <label for="wiz-apikey">API key</label>
            <input id="wiz-apikey" type="password" value="\${esc(wizardForm.apiKey)}" placeholder="Paste your provider API key" />
          </div>\` : ""}
          <div class="field">
            <label for="wiz-model">Default model ID</label>
            <input id="wiz-model" value="\${esc(wizardForm.modelId)}" placeholder="\${esc(meta.model)}" />
          </div>
          \${meta.supportsBaseUrl ? \`
          <div class="field">
            <label for="wiz-baseurl">Custom base URL (optional)</label>
            <input id="wiz-baseurl" value="\${esc(wizardForm.baseUrl)}" placeholder="https://api.example.com/v1" />
          </div>\` : ""}
          <div class="modal-footer">
            <button class="btn" onclick="syncWizardInputs(); openSetupWizard(1)">Back</button>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-ghost" onclick="closeSetupWizard(true)">Dismiss &amp; explore</button>
              <button class="btn btn-primary" onclick="wizardSaveStep2()">Save &amp; continue</button>
            </div>
          </div>\`;
      } else {
        stepHtml = \`
          <div style="font-size:14px;font-weight:600;margin-bottom:4px;">Connect business tools</div>
          <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">Optional: connect Slack, Google Workspace, GitHub, or CRM tools now, or skip and configure them later under Connectors.</p>
          <div class="list" style="max-height:260px;overflow-y:auto;">
            \${wizardConnectors.slice(0, 6).map(c => \`
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;border:1px solid var(--border);border-radius:6px;padding:8px 10px;">
                <div>
                  <div style="font-size:12.5px;font-weight:600;">\${esc(c.name)} <span class="pill \${c.configured ? "connected" : "pending"}">\${c.configured ? "Connected" : "Optional"}</span></div>
                  <div style="font-size:11.5px;color:var(--muted);">\${esc(c.description)}</div>
                </div>
                \${c.fields.length > 0 ? "<button class='btn' onclick='configureConnector(\\"" + c.id + "\\", true)'>Configure</button>" : ""}
              </div>
            \`).join("") || "<div style='font-size:12px;color:var(--muted);'>No connectors available.</div>"}
          </div>
          <div class="modal-footer">
            <button class="btn" onclick="openSetupWizard(2)">Back</button>
            <button class="btn btn-primary" onclick="closeSetupWizard(true); render();">Finish setup</button>
          </div>\`;
      }

      body.innerHTML = \`
        <div class="modal-header">
          <div class="brand"><span class="dot"></span>First-run setup wizard</div>
          <button class="btn btn-ghost" onclick="closeSetupWizard(true)">Dismiss</button>
        </div>
        <div class="stepper">
          <div class="step-item \${wizardStep === 1 ? "active" : wizardStep > 1 ? "done" : ""}">1. Company</div>
          <div class="step-item \${wizardStep === 2 ? "active" : wizardStep > 2 ? "done" : ""}">2. AI provider</div>
          <div class="step-item \${wizardStep === 3 ? "active" : ""}">3. Connect tools</div>
        </div>
        \${wizardError ? "<div class='notice error'>" + esc(wizardError) + "</div>" : ""}
        \${stepHtml}\`;
    }

    async function refreshApprovalBadge() {
      try {
        const { data } = await api("/api/approvals?status=pending");
        const count = (data.approvals || []).length;
        const el = document.getElementById("tab-approvals");
        if (el) el.textContent = count > 0 ? "Approvals (" + count + ")" : "Approvals";
      } catch {}
    }

    async function render() {
      if (authState.authEnabled && !authState.authenticated) {
        renderAuthGate();
        return;
      }
      const root = document.getElementById("app");
      await refreshApprovalBadge();

      if (currentTab === "chat") {
        const [{ data: ov }, autoRes] = await Promise.all([
          api("/api/overview"),
          api("/api/automations/status").catch(() => ({ ok: false, data: {} })),
        ]);
        const autoData = autoRes?.data || {};
        const gitHooks = autoData.gitHooks || null;
        const packs = Array.isArray(autoData.packs) ? autoData.packs : [];
        const proposals = Array.isArray(autoData.compoundProposals) ? autoData.compoundProposals : [];
        const stalePacks = packs.filter(p => p.status === "update_available");
        const gitPillClass = !gitHooks?.isGitRepo
          ? "superseded"
          : gitHooks.allInstalled
            ? "connected"
            : "pending";
        const gitPillText = !gitHooks?.isGitRepo
          ? "No Git repo"
          : gitHooks.allInstalled
            ? "Git hooks active"
            : "Git hooks missing";
        const packPillClass = packs.length === 0
          ? "superseded"
          : stalePacks.length === 0
            ? "connected"
            : "pending";
        const packPillText = packs.length === 0
          ? "No packs"
          : stalePacks.length === 0
            ? packs.length + " pack(s) up to date"
            : stalePacks.length + " pack update(s)";
        const proposalPillClass = proposals.length > 0 ? "pending" : "connected";
        const proposalPillText = proposals.length > 0
          ? proposals.length + " compound proposal(s)"
          : "0 compound proposals";
        const graphNodes = graphPreviewState.result?.nodes || [];
        const graphEdges = graphPreviewState.result?.edges || [];
        const graphRoot = graphPreviewState.result?.root || null;
        root.innerHTML = \`
          \${!setupState.configured ? \`
          <div class="notice info" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
            <span>Workspace setup is incomplete. Connect your AI provider to unlock full executive automation.</span>
            <button class="btn btn-primary" onclick="openSetupWizard(1)">Open setup wizard</button>
          </div>\` : ""}
          <div class="grid">
            <div class="card">
              <div class="label">Quick executive actions</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
                <button class="btn btn-primary" onclick="runBriefNow()">Run morning brief</button>
                <button class="btn" onclick="switchTab('chief')">Meeting writeback</button>
                <button class="btn" onclick="switchTab('connectors')">Connect tools</button>
              </div>
            </div>
            <div class="card"><div class="label">Company memory</div><div class="value">\${ov.knowledgeCount} records</div></div>
            <div class="card"><div class="label">Today AI spend</div><div class="value">$\${Number(ov.todaySpend?.costUsd || 0).toFixed(4)}</div></div>
            <div class="card"><div class="label">Guardrail rules / hooks</div><div class="value">\${ov.policyRules} / \${ov.hookCount}</div></div>
          </div>
          <div class="card" style="margin-bottom:16px;" id="automations-graph-card">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
              <div>
                <div style="font-size:13px;font-weight:600;">Automations &amp; graph</div>
                <div class="label" style="margin:2px 0 0;">Zero-error guardrails, pack freshness, ledger compounding, and cross-tool entity graph</div>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
                <span class="pill \${gitPillClass}">\${esc(gitPillText)}</span>
                <span class="pill \${packPillClass}">\${esc(packPillText)}</span>
                <span class="pill \${proposalPillClass}">\${esc(proposalPillText)}</span>
                \${proposals.length > 0 ? "<button class='btn' onclick='queueCompoundProposals()'>Queue top proposals</button>" : ""}
              </div>
            </div>
            <div class="toolbar" style="margin-bottom:\${graphPreviewState.result || graphPreviewState.error ? "8px" : "0"};">
              <input id="graph-quick-query" value="\${esc(graphPreviewState.query)}" placeholder="Inspect entity graph (company, person, ticket, or record ID)..." onkeydown="if(event.key==='Enter')inspectEntityGraph()" />
              <button class="btn btn-primary" onclick="inspectEntityGraph()" \${graphPreviewState.loading ? "disabled" : ""}>Inspect graph</button>
            </div>
            \${graphPreviewState.error ? "<div class='label' style='color:var(--error);margin-bottom:0;'>" + esc(graphPreviewState.error) + "</div>" : ""}
            \${graphPreviewState.result ? \`
              <div style="font-size:12px;color:var(--muted);">
                \${graphRoot
                  ? "<strong style='color:var(--fg);'>" + esc(graphRoot.title) + "</strong> · " + graphNodes.length + " connected node(s), " + graphEdges.length + " edge(s)"
                  : "No accessible entity matched that query."}
              </div>
              \${graphNodes.length > 0 ? \`
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
                \${graphNodes.slice(0, 8).map(n => "<span class='pill'>" + esc(n.type) + ": " + esc(n.title) + "</span>").join("")}
              </div>\` : ""}
            \` : ""}
          </div>
          <div class="card">
            <div class="label">Ask Hooman (grounded in your company knowledge, workflows &amp; connectors)</div>
            <div class="chat-box" id="chat-log">
              \${chatHistory.length === 0
                ? "<div style='color:var(--muted);font-size:12.5px;'>Ask a question about decisions, open follow-ups, projects, or company policies — or click <strong>Run morning brief</strong> above.</div>"
                : chatHistory.map(m => "<div class='msg " + m.role + "'><strong>" + (m.role === "user" ? "You" : "Hooman (" + esc(m.mode || "briefing") + ")") + ":</strong>\\n" + esc(m.text) + "</div>").join("")}
            </div>
            <div class="toolbar" style="margin-bottom:0;">
              <select id="chat-mode">
                <option value="report-only">Briefing (read-only)</option>
                <option value="plan">Plan</option>
                <option value="review">Review (read-only)</option>
                <option value="agent">Action</option>
              </select>
              <input id="chat-input" placeholder="Ask anything or give an instruction..." onkeydown="if(event.key==='Enter')sendChat()" />
              <button class="btn btn-primary" onclick="sendChat()">Send</button>
            </div>
          </div>\`;
      } else if (currentTab === "approvals") {
        const { data } = await api("/api/approvals");
        const list = data.approvals || [];
        root.innerHTML = \`
          <div class="list">\${list.map(a => \`
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <span class="pill \${a.status}">\${a.status}</span>
                  \${a.toolName ? "<span class='pill'>" + esc(a.toolName) + "</span>" : ""}
                  <strong>\${esc(a.title)}</strong>
                </div>
                \${a.status === "pending" ? \`
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-success" onclick="decideApproval('\${a.id}', 'allow')">Approve</button>
                  <button class="btn btn-error" onclick="decideApproval('\${a.id}', 'deny')">Deny</button>
                </div>\` : ""}
              </div>
              <p style="font-size:13px;margin:8px 0 4px;">\${esc(a.summary)}</p>
              <div class="label">\${a.createdAt}\${a.note ? " · Note: " + esc(a.note) : ""}</div>
            </div>
          \`).join("") || "<div class='card'>No items waiting in your approval inbox. High-risk actions and draft follow-ups will appear here for 1-click sign-off.</div>"}</div>\`;
      } else if (currentTab === "jobs") {
        const [{ data: jobsData }, { data: kpiData }] = await Promise.all([
          api("/api/jobs"),
          api("/api/kpi/scorecard"),
        ]);
        const jobs = jobsData.jobs || [];
        const scorecard = kpiData.scorecard || {
          orgName: "Organization",
          periodDays: 30,
          levers: [],
          totals: { trackedCount: 0, improvedCount: 0, regressedCount: 0, unchangedCount: 0 },
          aiRoi: { aiSpendUsd: 0, hoursSaved: 0, hoursSavedValueUsd: 0, estimatedMarginImpactUsd: 0, roiMultiple: null },
        };
        const standardKpis = kpiData.standardKpis || [];
        const roi = scorecard.aiRoi || {};
        const roiDisplay = roi.roiMultiple !== null && roi.roiMultiple !== undefined
          ? Number(roi.roiMultiple).toFixed(2) + "x"
          : "N/A";
        const fmtMetricVal = (val, unit) => {
          if (val === null || val === undefined) return "—";
          const n = Number(val);
          if (unit === "usd") return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          if (unit === "pct") return n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
          if (unit === "ratio") return n.toFixed(2) + "x";
          if (unit === "minutes") return n.toLocaleString("en-US", { maximumFractionDigits: 1 }) + " min";
          if (unit === "hours") return n.toLocaleString("en-US", { maximumFractionDigits: 1 }) + " hrs";
          return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
        };

        root.innerHTML = \`
          <div class="grid">
            <div class="card">
              <div class="label">AI spend (\${scorecard.periodDays}d)</div>
              <div class="value">$\${Number(roi.aiSpendUsd || 0).toFixed(2)}</div>
              <div class="label" style="margin:4px 0 0;">Live from execution ledger</div>
            </div>
            <div class="card">
              <div class="label">Estimated margin impact (\${scorecard.periodDays}d)</div>
              <div class="value" style="color:var(--success);">$\${Number(roi.estimatedMarginImpactUsd || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
              <div class="label" style="margin:4px 0 0;">\${Number(roi.hoursSaved || 0).toFixed(1)} team hrs saved</div>
            </div>
            <div class="card">
              <div class="label">AI ROI multiple</div>
              <div class="value" style="color:var(--primary);">\${esc(roiDisplay)}</div>
              <div class="label" style="margin:4px 0 0;">\${scorecard.totals.improvedCount} improved · \${scorecard.totals.regressedCount} regressed / \${scorecard.totals.trackedCount} tracked</div>
            </div>
            <div class="card">
              <div class="label">Board &amp; LP turnaround report</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
                <button class="btn btn-primary" onclick="exportTurnaroundReport()">Export Board / LP report</button>
                <button class="btn" onclick="tickDueJobs()">Run due steps</button>
              </div>
            </div>
          </div>

          <div class="card" style="margin-bottom:14px;">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
              <div>
                <div style="font-size:13.5px;font-weight:600;">Multi-day autonomous jobs</div>
                <div class="label" style="margin:2px 0 0;">Durable outcome plans with hard spend caps, schedule waits, and approval checkpoints</div>
              </div>
              <button class="btn" onclick="tickDueJobs()">Run due steps</button>
            </div>
            <div class="form-row" style="margin-bottom:12px;">
              <div class="field" style="margin-bottom:0;">
                <label for="job-title">Job title</label>
                <input id="job-title" placeholder="Recover failed Stripe payments" />
              </div>
              <div class="field" style="margin-bottom:0;grid-column:span 2;">
                <label for="job-goal">Outcome goal</label>
                <input id="job-goal" placeholder="Audit failed invoices, draft dunning outreach, and verify recovery rate..." />
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="job-budget">Max budget (USD)</label>
                <input id="job-budget" type="number" min="0" step="0.5" value="5" />
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-primary" onclick="createNewJob(true)">Create &amp; start</button>
                <button class="btn" onclick="createNewJob(false)">Queue</button>
              </div>
            </div>
            <div class="list">\${jobs.map(j => {
              const spent = Number(j.spentUsd || 0);
              const max = Number(j.maxBudgetUsd || 0);
              const pct = max > 0 ? Math.min(100, Math.round((spent / max) * 100)) : 0;
              const barClass = pct >= 100 ? "err" : pct >= 75 ? "warn" : "";
              const steps = Array.isArray(j.steps) ? j.steps : [];
              const completedCount = steps.filter(s => s.status === "completed").length;
              return \`
              <div class="card" style="background:var(--bg);padding:12px;">
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                  <div>
                    <span class="pill \${esc(j.status)}">\${esc(j.status.replace(/_/g, " "))}</span>
                    <strong>\${esc(j.title)}</strong>
                    <span style="color:var(--muted);font-size:11.5px;margin-left:6px;">\${completedCount}/\${steps.length} steps</span>
                  </div>
                  <div style="font-size:11.5px;color:var(--muted);">
                    Budget: <strong style="color:var(--fg);">$\${spent.toFixed(2)}</strong> / $\${max.toFixed(2)}
                  </div>
                </div>
                <p style="font-size:12px;color:var(--muted);margin:6px 0 8px;">\${esc(j.goal)}</p>
                <div class="progress-track" style="margin-bottom:8px;">
                  <div class="progress-fill \${barClass}" style="width:\${pct}%;"></div>
                </div>
                \${steps.length > 0 ? \`
                <div style="display:flex;flex-wrap:wrap;gap:4px;">
                  \${steps.map(s => "<span class='pill " + esc(s.status) + "'>" + s.seq + ". " + esc(s.title) + " (" + esc(s.status.replace(/_/g, " ")) + ")</span>").join("")}
                </div>\` : ""}
                \${j.lastError ? "<div class='label' style='color:var(--error);margin:6px 0 0;'>" + esc(j.lastError) + "</div>" : ""}
                <div class="label" style="margin:6px 0 0;">ID: \${esc(j.id)} · Updated: \${esc(j.updatedAt)}\${j.nextRunAt ? " · Next run: " + esc(j.nextRunAt) : ""}</div>
              </div>\`;
            }).join("") || "<div style='color:var(--muted);font-size:12px;'>No autonomous jobs yet. Create a goal above to scaffold a guarded multi-day job.</div>"}</div>
          </div>

          <div class="card" style="margin-bottom:14px;">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
              <div>
                <div style="font-size:13.5px;font-weight:600;">5-Lever margin &amp; value-creation scorecard</div>
                <div class="label" style="margin:2px 0 0;">Baseline vs. current performance across revenue, acquisition, support, engineering, and AI ROI</div>
              </div>
              <button class="btn btn-primary" onclick="exportTurnaroundReport()">Export Board / LP report</button>
            </div>
            <div class="form-row" style="margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
              <div class="field" style="margin-bottom:0;grid-column:span 2;">
                <label for="kpi-metric-key">Metric</label>
                <select id="kpi-metric-key">
                  \${standardKpis.map(k => "<option value='" + esc(k.metricKey) + "'>" + esc(k.label) + " (" + esc(k.metricKey) + ")</option>").join("")}
                </select>
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="kpi-value">Value</label>
                <input id="kpi-value" type="number" step="any" placeholder="0.00" />
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="kpi-notes">Notes (optional)</label>
                <input id="kpi-notes" placeholder="Day 30 snapshot" />
              </div>
              <div style="display:flex;align-items:center;gap:8px;height:32px;">
                <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);cursor:pointer;">
                  <input id="kpi-baseline" type="checkbox" style="width:auto;height:auto;" /> Baseline
                </label>
                <button class="btn btn-primary" onclick="recordKpiPoint()">Record KPI</button>
              </div>
            </div>
            <div class="list">\${(scorecard.levers || []).map(lever => \`
              <div style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;background:var(--bg);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <strong style="font-size:12.5px;">\${esc(lever.label)}</strong>
                  <div style="font-size:11px;color:var(--muted);">
                    <span class="delta-up">▲ \${lever.improvedCount}</span> ·
                    <span class="delta-down">▼ \${lever.regressedCount}</span> ·
                    <span>\${lever.trackedCount} tracked</span>
                  </div>
                </div>
                \${lever.metrics.length === 0
                  ? "<div style='font-size:12px;color:var(--muted);'>No metrics recorded in this lever yet.</div>"
                  : \`<table class="kpi-table">
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th class="num">Baseline</th>
                          <th class="num">Current</th>
                          <th class="num">Delta</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        \${lever.metrics.map(m => {
                          const deltaText = m.delta === null
                            ? "—"
                            : (m.delta > 0 ? "+" : "") + fmtMetricVal(m.delta, m.unit) + (m.pctChange !== null ? " (" + (m.pctChange > 0 ? "+" : "") + Number(m.pctChange).toFixed(1) + "%)" : "");
                          const cls = m.improved ? "delta-up" : m.regressed ? "delta-down" : "delta-flat";
                          const statusTxt = m.improved ? "▲ Improved" : m.regressed ? "▼ Regressed" : m.delta === 0 ? "— Unchanged" : "Baseline pending";
                          return "<tr><td><strong>" + esc(m.label) + "</strong> <span style='color:var(--muted);font-size:11px;'>" + esc(m.metricKey) + "</span></td>"
                            + "<td class='num'>" + esc(fmtMetricVal(m.baselineValue, m.unit)) + "</td>"
                            + "<td class='num'>" + esc(fmtMetricVal(m.currentValue, m.unit)) + "</td>"
                            + "<td class='num " + cls + "'>" + esc(deltaText) + "</td>"
                            + "<td class='" + cls + "'>" + esc(statusTxt) + "</td></tr>";
                        }).join("")}
                      </tbody>
                    </table>\`}
              </div>
            \`).join("")}</div>
          </div>
          \${latestTurnaroundReport ? \`
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div class="label" style="margin:0;">Latest exported Board / LP turnaround report (Markdown)</div>
              <button class="btn" onclick="copyTurnaroundReport()">Copy markdown</button>
            </div>
            <pre>\${esc(latestTurnaroundReport)}</pre>
          </div>\` : ""}\`;
      } else if (currentTab === "chief") {
        const digestMd = digestState.markdown || latestBrief || "";
        root.innerHTML = \`
          <div class="grid">
            <div class="card">
              <div class="label">Morning brief</div>
              <p style="font-size:12.5px;color:var(--muted);">Synthesizes open follow-ups, confirmed decisions, and daily AI spend into a cited report.</p>
              <button class="btn btn-primary" onclick="runBriefNow()">Generate morning brief</button>
              \${latestBrief ? "<pre>" + esc(latestBrief) + "</pre>" : ""}
            </div>
            <div class="card">
              <div class="label">Meeting notes writeback</div>
              <div class="field">
                <label for="mtg-title">Meeting title</label>
                <input id="mtg-title" placeholder="Weekly leadership sync" />
              </div>
              <div class="field">
                <label for="mtg-notes">Notes or transcript</label>
                <textarea id="mtg-notes" placeholder="Paste meeting notes or transcript. Lines starting with Decision: or Action: are automatically indexed..."></textarea>
              </div>
              <button class="btn btn-primary" onclick="submitMeeting()">Save &amp; extract knowledge</button>
            </div>
            <div class="card">
              <div class="label">Send digest</div>
              <p style="font-size:12px;color:var(--muted);margin:0 0 10px;">Deliver your executive morning brief or update directly to Slack, Microsoft Teams, or an email webhook.</p>
              \${digestState.status ? "<div class='notice " + esc(digestState.statusType) + "'>" + esc(digestState.status) + "</div>" : ""}
              <div class="field">
                <label for="digest-channel">Channel</label>
                <select id="digest-channel">
                  <option value="slack"\${digestState.channel === "slack" ? " selected" : ""}>Slack webhook</option>
                  <option value="teams"\${digestState.channel === "teams" ? " selected" : ""}>Microsoft Teams webhook</option>
                  <option value="email"\${digestState.channel === "email" ? " selected" : ""}>Email webhook</option>
                </select>
              </div>
              <div class="field">
                <label for="digest-webhook">Webhook URL</label>
                <input id="digest-webhook" value="\${esc(digestState.webhookUrl)}" placeholder="https://hooks.slack.com/services/..." />
              </div>
              <div class="field">
                <label for="digest-title">Digest title</label>
                <input id="digest-title" value="\${esc(digestState.title)}" placeholder="Executive Morning Brief" />
              </div>
              <div class="field">
                <label for="digest-markdown">Markdown content</label>
                <textarea id="digest-markdown" placeholder="Generate a morning brief or enter markdown summary...">\${esc(digestMd)}</textarea>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary" onclick="sendDigestNow()">Send digest</button>
                \${latestBrief ? "<button class='btn' onclick='useLatestBriefInDigest()'>Use latest brief</button>" : ""}
              </div>
            </div>
          </div>\`;
      } else if (currentTab === "knowledge") {
        const q = document.getElementById("k-search")?.value || "";
        const { data } = await api("/api/knowledge" + (q ? "?q=" + encodeURIComponent(q) : ""));
        root.innerHTML = \`
          <div class="toolbar">
            <input id="k-search" placeholder="Search people, projects, companies, decisions..." value="\${esc(q)}" onkeydown="if(event.key==='Enter')render()" />
            <button class="btn btn-primary" onclick="render()">Search</button>
          </div>
          <div class="list">\${(data.records || []).map(r => \`
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <span class="pill">\${esc(r.type)}</span>
                  <span class="pill \${esc(r.status)}">\${esc(r.status)}</span>
                  <span class="pill">\${esc(r.authority)}</span>
                  \${r.visibility && r.visibility !== "org" ? "<span class='pill " + esc(r.visibility) + "'>" + esc(r.visibility) + "</span>" : ""}
                  <strong>\${esc(r.title)}</strong>
                </div>
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-warn" onclick="flagWrong('\${r.id}')">Flag wrong</button>
                  <button class="btn" onclick="confirmFix('\${r.id}')">Confirm correction</button>
                </div>
              </div>
              <p style="font-size:13px;margin:8px 0 4px;">\${esc(r.compiledTruth)}</p>
              <div class="label">Source: \${esc(r.source)} · Updated: \${esc(r.updatedAt)}</div>
            </div>
          \`).join("") || "<div class='card'>No matching knowledge records.</div>"}</div>\`;
      } else if (currentTab === "workflows") {
        const [{ data: wfData }, { data: artData }] = await Promise.all([api("/api/workflows"), api("/api/artifacts")]);
        root.innerHTML = \`
          <div class="card" style="margin-bottom:14px;">
            <div class="label">Saved workflows (.hooman/workflows/)</div>
            <div class="list">\${(wfData.workflows || []).map(w => \`
              <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--border);padding-top:8px;">
                <div><strong>\${esc(w.definition.name)}</strong> <span style="color:var(--muted);font-size:12px;">\${esc(w.definition.description || "")}</span></div>
                <button class="btn btn-primary" onclick="runWf('\${esc(w.id)}')">Run workflow</button>
              </div>
            \`).join("") || "<div style='color:var(--muted);font-size:12px;'>No workflows configured yet.</div>"}</div>
          </div>
          <div class="list">\${(artData.artifacts || []).map(a => \`
            <div class="card">
              <span class="pill">\${esc(a.type)}</span>
              <strong>\${esc(a.title)}</strong>
              <p style="font-size:12.5px;color:var(--muted);margin:6px 0;">\${esc(a.preview)}</p>
              <div class="label">\${esc(a.filePath)} · \${esc(a.createdAt)}</div>
            </div>
          \`).join("") || "<div class='card'>No durable artifacts saved yet.</div>"}</div>\`;
      } else if (currentTab === "connectors") {
        const [{ data }, { data: syncData }] = await Promise.all([
          api("/api/connectors"),
          api("/api/sync/status"),
        ]);
        const oauthProviders = syncData.providers || [];
        const syncAdapters = syncData.adapters || [];
        root.innerHTML = \`
          <div class="card" style="margin-bottom:14px;">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
              <div>
                <div style="font-size:13.5px;font-weight:600;">1-click OAuth &amp; background sync</div>
                <div style="font-size:12px;color:var(--muted);">Connect Google Workspace, Microsoft 365, Slack, HubSpot, or Nango bridge to sync company knowledge with mirrored ACLs.</div>
              </div>
              <button class="btn btn-primary" onclick="runSyncNow()">Sync now</button>
            </div>
            <div class="grid" style="margin-bottom:0;">\${oauthProviders.map(p => {
              const matching = syncAdapters.filter(a => a.providerId === p.providerId);
              const latestWatermark = matching.map(a => a.watermark).filter(Boolean).sort((a, b) => String(b.lastSyncedAt || b.lastAttemptAt || "").localeCompare(String(a.lastSyncedAt || a.lastAttemptAt || "")))[0];
              const totalSynced = matching.reduce((sum, a) => sum + Number(a.watermark?.itemsSynced || 0), 0);
              const statusClass = p.connected ? (p.expired ? "pending" : "connected") : "pending";
              const statusText = p.connected ? (p.expired ? "Token expired" : "Connected") : (p.configured ? "Ready" : "Needs credentials");
              const syncBadge = latestWatermark?.lastError
                ? "<span class='pill error'>Sync error</span>"
                : latestWatermark?.lastSyncedAt
                  ? "<span class='pill connected'>Last synced " + esc(latestWatermark.lastSyncedAt.slice(0, 16).replace("T", " ")) + " (" + totalSynced + ")</span>"
                  : "<span class='pill'>Never synced</span>";
              return \`
              <div class="card" style="background:var(--bg);padding:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong style="font-size:13px;">\${esc(p.name)}</strong>
                  <span class="pill \${statusClass}">\${statusText}</span>
                </div>
                <p style="font-size:11.5px;color:var(--muted);margin:6px 0 8px;">\${esc(p.description)}</p>
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
                  \${syncBadge}
                  \${p.accountLabel ? "<span class='pill'>" + esc(p.accountLabel) + "</span>" : ""}
                </div>
                \${p.missingEnvVars && p.missingEnvVars.length > 0 ? "<div class='label' style='margin-bottom:8px;'>Set " + esc(p.missingEnvVars.join(", ")) + "</div>" : ""}
                \${latestWatermark?.lastError ? "<div class='label' style='color:var(--error);margin-bottom:8px;'>" + esc(latestWatermark.lastError) + "</div>" : ""}
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  \${p.kind === "oauth2" ? "<button class='btn btn-primary' onclick='startOAuthConnect(\\"" + esc(p.providerId) + "\\")'>" + (p.connected ? "Reconnect" : "Connect") + "</button>" : ""}
                  \${p.connected ? "<button class='btn' onclick='runSyncNow(\\"" + esc(p.providerId) + "\\")'>Sync now</button>" : ""}
                </div>
              </div>\`;
            }).join("")}</div>
          </div>
          <div class="label" style="margin-bottom:8px;">MCP tool connectors</div>
          <div class="grid">\${(data.connectors || []).map(c => \`
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="pill">\${esc(c.category)}</span>
                <span class="pill \${c.configured ? "connected" : "pending"}">\${c.configured ? "Connected" : "Needs setup"}</span>
              </div>
              <div style="font-weight:600;margin:8px 0 4px;">\${esc(c.name)}</div>
              <p style="font-size:12px;color:var(--muted);margin:0 0 10px;">\${esc(c.description)}</p>
              <div class="label">\${esc(c.setupHint)}</div>
              \${c.fields.length > 0 ? "<button class='btn btn-primary' style='margin-top:8px;' onclick='configureConnector(\\"" + c.id + "\\")'>Configure</button>" : ""}
            </div>
          \`).join("")}</div>\`;
      } else if (currentTab === "governance") {
        const [{ data: gov }, { data: ov }] = await Promise.all([api("/api/governance"), api("/api/overview")]);
        root.innerHTML = \`
          <div class="grid">
            <div class="card"><div class="label">Secret scan</div><div class="value">\${gov.policy.secretScan.enabled ? "Enabled" : "Disabled"}</div></div>
            <div class="card"><div class="label">Deny rules</div><div class="value">\${gov.policy.deny.length}</div></div>
            <div class="card"><div class="label">Installed packs</div><div class="value">\${gov.packs.length}</div></div>
            <div class="card"><div class="label">Loaded profiles</div><div class="value">\${gov.profiles.length}</div></div>
          </div>
          <div class="card" style="margin-bottom:14px;">
            <div class="label">Recent ledger events</div>
            <div class="list">\${(ov.recentEvents || []).map(e => \`
              <div style="border-top:1px solid var(--border);padding-top:6px;font-size:12px;">
                <span class="pill">\${esc(e.eventType)}</span>
                <strong>\${esc(e.profileId || "default")}</strong> · \${esc(e.toolName || e.decision || "")} · <span style="color:var(--muted)">\${esc(e.timestamp)}</span>
              </div>
            \`).join("") || "<div style='color:var(--muted);font-size:12px;'>No ledger events recorded yet.</div>"}</div>
          </div>
          <div class="card"><div class="label">Effective policy</div><pre>\${esc(JSON.stringify(gov.policy, null, 2))}</pre></div>\`;
      }
    }

    function switchTab(tab) {
      currentTab = tab;
      showNotice("");
      document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
      render();
    }

    async function sendChat() {
      const input = document.getElementById("chat-input");
      const mode = document.getElementById("chat-mode")?.value || "report-only";
      const message = (input?.value || "").trim();
      if (!message) return;
      chatHistory.push({ role: "user", mode, text: message });
      input.value = "";
      render();
      const { data: res } = await api("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, mode }),
      });
      chatHistory.push({ role: "assistant", mode, text: res.reply || res.error || "Done." });
      render();
    }

    async function runBriefNow() {
      const { ok, data: res } = await api("/api/chief-of-staff/morning-brief", { method: "POST" });
      if (!ok) return;
      latestBrief = res.brief || "";
      if (!digestState.markdown) digestState.markdown = latestBrief;
      if (currentTab === "chat") {
        chatHistory.push({ role: "assistant", mode: "report-only", text: latestBrief });
      }
      render();
    }

    function useLatestBriefInDigest() {
      digestState.markdown = latestBrief;
      digestState.status = null;
      render();
    }

    async function sendDigestNow() {
      const channel = document.getElementById("digest-channel")?.value || "slack";
      const webhookUrl = document.getElementById("digest-webhook")?.value?.trim() || "";
      const title = document.getElementById("digest-title")?.value?.trim() || "Executive Morning Brief";
      const markdown = document.getElementById("digest-markdown")?.value?.trim() || "";
      digestState = { ...digestState, channel, webhookUrl, title, markdown, status: null };
      if (!webhookUrl || !markdown) {
        digestState.status = "Webhook URL and markdown content are required.";
        digestState.statusType = "error";
        render();
        return;
      }
      const { ok, data } = await api("/api/chief-of-staff/deliver", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel, webhookUrl, title, markdown }),
      });
      if (ok && data.ok) {
        digestState.status = "Digest delivered via " + channel + ".";
        digestState.statusType = "success";
      } else {
        digestState.status = data.error || "Digest delivery failed.";
        digestState.statusType = "error";
      }
      render();
    }

    async function submitMeeting() {
      const title = document.getElementById("mtg-title")?.value?.trim() || "Meeting Notes";
      const notes = document.getElementById("mtg-notes")?.value?.trim() || "";
      if (!notes) return;
      const { ok, data: res } = await api("/api/chief-of-staff/meeting-writeback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, notes, enqueueFollowUps: true }),
      });
      if (ok) {
        showNotice("Saved meeting artifact and " + (res.recordsCreated?.length || 0) + " knowledge record(s).", "success");
      }
      render();
    }

    async function decideApproval(id, decision) {
      const { ok, data } = await api("/api/approvals/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      if (ok && data.job) {
        showNotice(
          "Approval recorded; job '" + data.job.title + "' is now " + data.job.status.replace(/_/g, " ") + ".",
          data.job.status === "cancelled" || data.job.status === "failed" ? "error" : "success",
        );
      }
      render();
    }

    async function createNewJob(runNow) {
      const title = document.getElementById("job-title")?.value?.trim() || "";
      const goal = document.getElementById("job-goal")?.value?.trim() || "";
      const maxBudgetRaw = document.getElementById("job-budget")?.value?.trim() || "";
      const maxBudgetUsd = maxBudgetRaw !== "" ? Number(maxBudgetRaw) : undefined;
      if (!goal) {
        showNotice("Enter an outcome goal to create a job.", "error");
        return;
      }
      const { ok, data } = await api("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: title || goal.slice(0, 80),
          goal,
          maxBudgetUsd: Number.isFinite(maxBudgetUsd) ? maxBudgetUsd : undefined,
          runNow: Boolean(runNow),
        }),
      });
      if (!ok) {
        showNotice(data.error || "Could not create job.", "error");
        return;
      }
      showNotice(
        "Job '" + (data.job?.title || title) + "' created (" + (data.job?.status || "queued").replace(/_/g, " ") + ").",
        "success",
      );
      render();
    }

    async function tickDueJobs() {
      const { ok, data } = await api("/api/jobs/tick", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!ok) {
        showNotice(data.error || "Could not run due job steps.", "error");
        return;
      }
      showNotice("Processed " + Number(data.processed || 0) + " due job(s).", "success");
      render();
    }

    async function recordKpiPoint() {
      const metricKey = document.getElementById("kpi-metric-key")?.value?.trim() || "";
      const rawVal = document.getElementById("kpi-value")?.value?.trim() || "";
      const notes = document.getElementById("kpi-notes")?.value?.trim() || "";
      const isBaseline = Boolean(document.getElementById("kpi-baseline")?.checked);
      const value = Number(rawVal);
      if (!metricKey || rawVal === "" || !Number.isFinite(value)) {
        showNotice("Select a metric and enter a numeric value.", "error");
        return;
      }
      const { ok, data } = await api("/api/kpi/record", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metricKey,
          value,
          isBaseline,
          notes: notes || undefined,
        }),
      });
      if (!ok) {
        showNotice(data.error || "Could not record KPI.", "error");
        return;
      }
      showNotice("Recorded " + (isBaseline ? "baseline " : "") + metricKey + " = " + value + ".", "success");
      render();
    }

    async function exportTurnaroundReport() {
      const { ok, data } = await api("/api/kpi/report");
      if (!ok || !data.markdown) {
        showNotice(data.error || "Could not generate turnaround report.", "error");
        return;
      }
      latestTurnaroundReport = data.markdown;
      try {
        const blob = new Blob([data.markdown], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "turnaround-report.md";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch {}
      showNotice("Exported Board / LP turnaround report (turnaround-report.md).", "success");
      render();
    }

    async function copyTurnaroundReport() {
      if (!latestTurnaroundReport) return;
      try {
        await navigator.clipboard.writeText(latestTurnaroundReport);
        showNotice("Copied Board / LP report markdown to clipboard.", "success");
      } catch {
        showNotice("Clipboard unavailable; copy from the preview below.", "info");
      }
    }

    async function runWf(name) {
      const { ok, data: res } = await api("/api/workflows/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (ok) {
        showNotice("Workflow " + name + ": " + (res.ok ? "passed" : "failed"), res.ok ? "success" : "error");
      }
      render();
    }

    async function configureConnector(id, inWizard) {
      const { data } = await api("/api/connectors");
      const conn = (data.connectors || []).find(c => c.id === id);
      if (!conn) return;
      const env = {};
      for (const field of conn.fields) {
        const val = prompt("Enter " + field.label + " (" + field.key + "):");
        if (val === null) return;
        if (val.trim()) env[field.key] = val.trim();
      }
      const { ok } = await api("/api/connectors/configure", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, env }),
      });
      if (ok) {
        showNotice("Saved connector " + conn.name + ".", "success");
      }
      if (inWizard) {
        await refreshWizardConnectors();
      } else {
        render();
      }
    }

    async function startOAuthConnect(providerId) {
      const { ok, data } = await api("/api/sync/oauth/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerId }),
      });
      if (!ok || !data.ok || !data.authorizationUrl) {
        showNotice(data.error || "Could not start OAuth connection.", "error");
        return;
      }
      window.open(data.authorizationUrl, "_blank", "noopener,noreferrer");
      showNotice("Opened " + providerId + " authorization in a new tab. Complete sign-in and refresh.", "info");
    }

    async function runSyncNow(providerId) {
      showNotice("Running background sync...", "info");
      const { ok, data } = await api("/api/sync/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(providerId ? { providerId } : {}),
      });
      if (!ok) {
        showNotice(data.error || "Sync failed.", "error");
        return;
      }
      const results = data.results || [];
      if (results.length === 0) {
        showNotice("No connected OAuth providers to sync yet.", "info");
      } else {
        const total = results.reduce((sum, r) => sum + Number(r.itemsSynced || 0), 0);
        const failed = results.filter(r => !r.ok).length;
        showNotice(
          failed > 0
            ? "Synced " + total + " item(s) with " + failed + " connector error(s)."
            : "Synced " + total + " item(s) across " + results.length + " connector(s).",
          failed > 0 ? "error" : "success",
        );
      }
      render();
    }

    async function flagWrong(id) {
      const reason = prompt("What is wrong with this entry?");
      if (!reason) return;
      await api("/api/knowledge/flag", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ recordId: id, reason }) });
      render();
    }

    async function confirmFix(id) {
      const correctedTruth = prompt("Enter the verified replacement truth:");
      if (!correctedTruth) return;
      await api("/api/knowledge/correct", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ recordId: id, correctedTruth }) });
      render();
    }

    async function inspectEntityGraph() {
      const input = document.getElementById("graph-quick-query");
      const q = (input?.value || "").trim();
      graphPreviewState = { query: q, loading: true, result: null, error: null };
      if (!q) {
        graphPreviewState = { query: "", loading: false, result: null, error: "Enter a query or record ID to inspect its graph." };
        render();
        return;
      }
      render();
      try {
        const { ok, data } = await api("/api/knowledge/graph?q=" + encodeURIComponent(q) + "&depth=2");
        if (!ok) {
          graphPreviewState = { query: q, loading: false, result: null, error: data.error || "Graph lookup failed." };
        } else {
          graphPreviewState = { query: q, loading: false, result: data.graph || data, error: null };
        }
      } catch (err) {
        graphPreviewState = { query: q, loading: false, result: null, error: err?.message || "Graph lookup failed." };
      }
      render();
    }

    async function queueCompoundProposals() {
      const { ok, data } = await api("/api/automations/compound-queue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 5 }),
      });
      if (!ok) {
        showNotice(data.error || "Could not queue compound proposals.", "error");
        return;
      }
      const queuedCount = (data.queued || []).length;
      showNotice(
        queuedCount > 0
          ? "Queued " + queuedCount + " auto-compound proposal(s) into Approvals."
          : "All current compound proposals are already queued or none met the threshold.",
        queuedCount > 0 ? "success" : "info",
      );
      render();
    }

    async function bootstrap() {
      const params = new URLSearchParams(window.location.search);
      const initialTab = params.get("tab");
      if (initialTab && document.querySelector(".tab[data-tab='" + initialTab + "']")) {
        currentTab = initialTab;
        document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === currentTab));
      }
      const res = await fetch("/api/auth/me");
      authState = await res.json();
      renderAuthGate();
      if (authState.authEnabled && !authState.authenticated) {
        return;
      }
      await loadSetupStatus();
      await render();
    }

    document.querySelectorAll(".tab").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    bootstrap();
  </script>
</body>
</html>`;
}
