export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type RenderControlPlaneHtmlOptions = {
  title?: string;
  orgName?: string;
};

/**
 * Renders the strict-CSP (`default-src 'self'`) HTML shell for the Zero-Terminal
 * Executive Control Plane. Contains zero inline scripts, zero inline styles, and
 * zero inline event handlers.
 */
export function renderControlPlaneHtml(
  options: RenderControlPlaneHtmlOptions = {},
): string {
  const orgName = options.orgName?.trim() || "Organization";
  const title = options.title?.trim() || `${orgName} — Hooman control plane`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="hooman-org" content="${escapeHtml(orgName)}" />
  <title>${escapeHtml(title)}</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <link rel="manifest" href="/manifest.json" />
  <link rel="stylesheet" href="/styles.css" />
  <script src="/app.js" defer></script>
</head>
<body>
  <header class="topbar">
    <div class="topbar-brand">
      <img src="/icon.svg" alt="" class="brand-logo" width="22" height="22" />
      <div class="brand-copy">
        <span class="brand-title" id="org-title">${escapeHtml(orgName)}</span>
        <span class="brand-sub">Executive control plane</span>
      </div>
    </div>

    <nav class="nav-tabs" aria-label="Control plane views">
      <button type="button" class="nav-tab is-active" data-view="scorecard">
        Scorecard
      </button>
      <button type="button" class="nav-tab" data-view="approvals">
        Approvals
        <span class="badge badge-warning is-hidden" id="approvals-badge">0</span>
      </button>
      <button type="button" class="nav-tab" data-view="playbooks">
        Playbooks
      </button>
      <button type="button" class="nav-tab" data-view="brain">
        Company brain
      </button>
    </nav>

    <div class="topbar-actions">
      <span class="sse-status" id="sse-indicator" title="Live event stream">
        <span class="sse-dot" id="sse-dot"></span>
        <span id="sse-label">Offline</span>
      </span>
      <span class="role-chip is-hidden" id="user-chip"></span>
      <button type="button" class="btn btn-ghost" id="theme-toggle">Light surface</button>
      <button type="button" class="btn btn-secondary" id="refresh-btn">Refresh</button>
      <button type="button" class="btn btn-ghost is-hidden" id="logout-btn">Sign out</button>
    </div>
  </header>

  <div class="toast is-hidden" id="toast" role="status" aria-live="polite"></div>

  <section class="auth-panel is-hidden" id="auth-panel" aria-label="Authentication required">
    <div class="card auth-card">
      <h1 class="section-title">Sign in to control plane</h1>
      <p class="muted-text">
        Enter the 256-bit boot token printed by <code>hooman cockpit</code> (or open the one-time bootstrap URL).
      </p>
      <form id="login-form" class="stack-form">
        <label class="field-label" for="login-token">Access token</label>
        <input
          id="login-token"
          name="token"
          type="password"
          class="input"
          autocomplete="off"
          placeholder="Paste control plane token"
          required
        />
        <label class="field-label" for="login-actor">Actor email or ID (optional)</label>
        <input
          id="login-actor"
          name="actor"
          type="text"
          class="input"
          autocomplete="off"
          placeholder="exec@company.com"
        />
        <div class="row-actions">
          <button type="submit" class="btn btn-primary">Sign in</button>
        </div>
      </form>
    </div>
  </section>

  <main class="main-shell is-hidden" id="main-shell">
    <!-- 1. Scorecard view -->
    <section class="view-pane" id="view-scorecard">
      <div class="kpi-strip" id="roi-strip"></div>

      <div class="card toolbar-card">
        <form id="kpi-record-form" class="inline-toolbar">
          <select id="kpi-metric-select" class="input" aria-label="Metric key"></select>
          <input
            id="kpi-custom-key"
            type="text"
            class="input is-hidden"
            placeholder="Custom metric key"
          />
          <select id="kpi-custom-lever" class="input is-hidden" aria-label="Custom lever">
            <option value="revenue_churn">Revenue &amp; churn</option>
            <option value="acquisition">Acquisition &amp; growth</option>
            <option value="operations_support">Operations &amp; support</option>
            <option value="engineering_velocity">Engineering velocity</option>
            <option value="ai_roi">AI operations &amp; ROI</option>
          </select>
          <input
            id="kpi-value-input"
            type="number"
            step="any"
            class="input input-compact"
            placeholder="Value"
            required
          />
          <input
            id="kpi-notes-input"
            type="text"
            class="input"
            placeholder="Snapshot note (optional)"
          />
          <label class="checkbox-inline">
            <input id="kpi-baseline-check" type="checkbox" />
            <span>Baseline</span>
          </label>
          <button type="submit" class="btn btn-primary">Record metric</button>
          <button type="button" class="btn btn-secondary" id="toggle-baseline-import">
            Import baseline
          </button>
        </form>

        <form id="baseline-import-form" class="stack-form is-hidden">
          <label class="field-label" for="baseline-json-input">
            Paste <code>kpi-baseline.template.json</code> payload
          </label>
          <textarea
            id="baseline-json-input"
            class="textarea"
            rows="5"
            placeholder="{ &quot;orgName&quot;: &quot;Acme&quot;, &quot;levers&quot;: { ... } }"
          ></textarea>
          <div class="row-actions">
            <button type="submit" class="btn btn-primary">Apply baseline</button>
            <button type="button" class="btn btn-ghost" id="cancel-baseline-import">Cancel</button>
          </div>
        </form>
      </div>

      <div class="levers-grid" id="levers-container"></div>
    </section>

    <!-- 2. Approvals view -->
    <section class="view-pane is-hidden" id="view-approvals">
      <div class="section-header">
        <div>
          <h2 class="section-title">Approval inbox</h2>
          <p class="muted-text">Governed workflow and tool actions awaiting sign-off.</p>
        </div>
        <div class="filter-group">
          <button type="button" class="btn btn-secondary is-selected" data-approval-filter="pending">
            Pending
          </button>
          <button type="button" class="btn btn-ghost" data-approval-filter="approved">
            Approved
          </button>
          <button type="button" class="btn btn-ghost" data-approval-filter="rejected">
            Rejected
          </button>
        </div>
      </div>
      <div id="approvals-list" class="stack-list"></div>
    </section>

    <!-- 3. Playbooks view -->
    <section class="view-pane is-hidden" id="view-playbooks">
      <div class="two-col-grid">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="section-title">Workflows &amp; playbooks</h2>
              <p class="muted-text">Declarative operational playbooks in <code>.hooman/workflows</code>.</p>
            </div>
            <button type="button" class="btn btn-secondary" id="harvest-sync-btn">
              Harvest sources
            </button>
          </div>
          <div id="workflows-list" class="stack-list"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="section-title">Installed packs</h2>
              <p class="muted-text">Versioned organization packs and lockfile integrity.</p>
            </div>
            <button type="button" class="btn btn-secondary" id="verify-packs-btn">
              Verify packs
            </button>
          </div>
          <div id="packs-list" class="stack-list"></div>
        </div>
      </div>
    </section>

    <!-- 4. Company brain view -->
    <section class="view-pane is-hidden" id="view-brain">
      <div class="card toolbar-card">
        <form id="brain-search-form" class="inline-toolbar">
          <input
            id="brain-query-input"
            type="search"
            class="input input-grow"
            placeholder="Search grounded decisions, entities, and operational notes…"
          />
          <button type="submit" class="btn btn-primary">Search brain</button>
        </form>
      </div>

      <div class="two-col-grid">
        <div class="card">
          <h2 class="section-title">Knowledge records</h2>
          <div id="brain-results-list" class="stack-list"></div>
        </div>

        <div class="card" id="brain-detail-card">
          <h2 class="section-title">Entity inspector &amp; truth correction</h2>
          <div id="brain-entity-detail" class="muted-text">
            Select a knowledge record to inspect its timeline, graph links, or submit a truth correction.
          </div>
        </div>
      </div>
    </section>
  </main>
</body>
</html>`;
}

/**
 * Brand-token stylesheet strictly following `AGENTS.md`:
 * Primary `#0091cd`, Secondary `#56a0d3`, Warning `#ecb731`, Error `#ee4c58`,
 * Success `#8ec06c`, Info `#c4dff6`, Muted `#9ba5a8`, compact `0.375rem` corners.
 */
export function renderControlPlaneCss(): string {
  return `:root {
  --brand-primary: #0091cd;
  --brand-secondary: #56a0d3;
  --brand-warning: #ecb731;
  --brand-error: #ee4c58;
  --brand-success: #8ec06c;
  --brand-info: #c4dff6;
  --brand-muted: #9ba5a8;

  --surface-bg: #0f1419;
  --surface-card: #161d24;
  --surface-elevated: #1c252e;
  --surface-border: #26323d;
  --text-main: #eef3f7;

  --radius-md: 0.375rem;
  --control-h: 2rem;
}

@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    --surface-bg: #f6f8fa;
    --surface-card: #ffffff;
    --surface-elevated: #eef2f6;
    --surface-border: #d7dfe6;
    --text-main: #111820;
  }
}

:root[data-theme="light"] {
  --surface-bg: #f6f8fa;
  --surface-card: #ffffff;
  --surface-elevated: #eef2f6;
  --surface-border: #d7dfe6;
  --text-main: #111820;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.45;
  background: var(--surface-bg);
  color: var(--text-main);
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: var(--radius-md);
  background: var(--surface-elevated);
}

.is-hidden {
  display: none !important;
}

.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 18px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--surface-border);
}

.topbar-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-copy {
  display: flex;
  flex-direction: column;
}

.brand-title {
  font-size: 13px;
  font-weight: 600;
}

.brand-sub {
  font-size: 11px;
  color: var(--brand-muted);
}

.nav-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
}

.nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--control-h);
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--brand-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.nav-tab:hover {
  color: var(--text-main);
  background: var(--surface-elevated);
}

.nav-tab.is-active {
  color: var(--text-main);
  border-color: var(--brand-primary);
  background: rgba(0, 145, 205, 0.12);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sse-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--brand-muted);
}

.sse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--brand-muted);
}

.sse-dot.is-live {
  background: var(--brand-success);
}

.role-chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--radius-md);
  border: 1px solid var(--surface-border);
  font-size: 11px;
  color: var(--brand-secondary);
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--control-h);
  padding: 0 11px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--brand-primary);
  color: #ffffff;
}

.btn-primary:hover:not(:disabled) {
  background: var(--brand-secondary);
}

.btn-secondary {
  background: var(--surface-elevated);
  border-color: var(--surface-border);
  color: var(--text-main);
}

.btn-secondary.is-selected,
.btn-secondary:hover:not(:disabled) {
  border-color: var(--brand-secondary);
}

.btn-ghost {
  background: transparent;
  color: var(--brand-muted);
}

.btn-ghost:hover:not(:disabled) {
  color: var(--text-main);
  background: var(--surface-elevated);
}

.btn-danger {
  background: transparent;
  border-color: var(--brand-error);
  color: var(--brand-error);
}

.btn-danger:hover:not(:disabled) {
  background: rgba(238, 76, 88, 0.14);
}

.input,
.textarea {
  border: 1px solid var(--surface-border);
  border-radius: var(--radius-md);
  background: var(--surface-bg);
  color: var(--text-main);
  font-size: 12px;
  padding: 0 10px;
}

.input {
  height: var(--control-h);
}

.input-compact {
  width: 110px;
}

.input-grow {
  flex: 1 1 240px;
}

.textarea {
  width: 100%;
  padding: 8px 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.input:focus,
.textarea:focus {
  outline: none;
  border-color: var(--brand-primary);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--radius-md);
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--surface-border);
  color: var(--brand-muted);
}

.badge-success {
  border-color: var(--brand-success);
  color: var(--brand-success);
}

.badge-warning {
  border-color: var(--brand-warning);
  color: var(--brand-warning);
}

.badge-error {
  border-color: var(--brand-error);
  color: var(--brand-error);
}

.badge-info {
  border-color: var(--brand-secondary);
  color: var(--brand-info);
}

.main-shell {
  max-width: 1240px;
  margin: 0 auto;
  padding: 18px;
}

.auth-panel {
  display: flex;
  justify-content: center;
  padding: 48px 16px;
}

.auth-card {
  max-width: 420px;
  width: 100%;
}

.card {
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  border-radius: var(--radius-md);
  padding: 14px;
}

.toolbar-card {
  margin-bottom: 14px;
}

.card-header,
.section-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.muted-text {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--brand-muted);
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.stat-card {
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  border-radius: var(--radius-md);
  padding: 12px;
}

.stat-label {
  font-size: 11px;
  color: var(--brand-muted);
}

.stat-value {
  margin-top: 4px;
  font-size: 20px;
  font-weight: 600;
}

.stat-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--brand-muted);
}

.inline-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.checkbox-inline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--brand-muted);
}

.stack-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

.field-label {
  font-size: 11px;
  color: var(--brand-muted);
}

.row-actions,
.filter-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.levers-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: 12px;
}

.two-col-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
  gap: 12px;
}

.metric-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.metric-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 500;
  color: var(--brand-muted);
  padding: 6px 4px;
  border-bottom: 1px solid var(--surface-border);
}

.metric-table td {
  padding: 7px 4px;
  border-bottom: 1px solid var(--surface-border);
}

.metric-table tr:last-child td {
  border-bottom: none;
}

.stack-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.list-item {
  border: 1px solid var(--surface-border);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  background: var(--surface-bg);
}

.list-item-clickable {
  cursor: pointer;
}

.list-item-clickable:hover {
  border-color: var(--brand-secondary);
}

.list-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.list-item-title {
  font-weight: 600;
  font-size: 12px;
}

.list-item-body {
  margin-top: 5px;
  font-size: 12px;
  color: var(--brand-muted);
  white-space: pre-wrap;
}

.toast {
  position: fixed;
  right: 18px;
  bottom: 18px;
  max-width: 360px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-card);
  border: 1px solid var(--brand-primary);
  font-size: 12px;
  z-index: 40;
}

.toast.is-error {
  border-color: var(--brand-error);
  color: var(--brand-error);
}
`;
}

/**
 * Modular, zero-dependency, XSS-safe browser controller served at `/app.js`.
 * Sends `Content-Type: application/json` on every mutating `/api/*` request and
 * subscribes to `/api/events` SSE for live approval badges and KPI updates.
 */
export function renderControlPlaneJs(): string {
  return `(function () {
  "use strict";

  if (window.location.pathname === "/auth/bootstrap" || window.location.search.indexOf("token=") !== -1) {
    window.history.replaceState(null, "", "/");
  }

  var state = {
    activeView: "scorecard",
    approvalFilter: "pending",
    user: null,
    catalog: {},
    selectedRecordId: null,
    sse: null,
    theme: "dark"
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function esc(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  var toastTimer = null;
  function showToast(msg, isError) {
    var el = byId("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("is-error", Boolean(isError));
    el.classList.remove("is-hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add("is-hidden");
    }, 3500);
  }

  async function apiGet(path) {
    var res = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" }
    });
    var data = await res.json().catch(function () { return {}; });
    if (res.status === 401) {
      setAuthenticated(null);
      throw new Error(data.error || "Authentication required");
    }
    if (!res.ok) {
      throw new Error(data.error || ("Request failed (" + res.status + ")"));
    }
    return data;
  }

  async function apiPost(path, payload) {
    var res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload || {})
    });
    var data = await res.json().catch(function () { return {}; });
    if (res.status === 401 && path !== "/api/auth/login") {
      setAuthenticated(null);
      throw new Error(data.error || "Authentication required");
    }
    if (!res.ok) {
      throw new Error(data.error || ("Request failed (" + res.status + ")"));
    }
    return data;
  }

  function formatMetricValue(val, unit) {
    if (val == null || Number.isNaN(Number(val))) return "—";
    var n = Number(val);
    if (unit === "usd") {
      return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    if (unit === "pct") {
      return n.toFixed(1) + "%";
    }
    if (unit === "ratio") {
      return n.toFixed(2) + "x";
    }
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 }) + (unit && unit !== "count" ? " " + unit : "");
  }

  function updatePendingBadge(count) {
    var badge = byId("approvals-badge");
    if (!badge) return;
    var n = Number(count) || 0;
    badge.textContent = String(n);
    badge.classList.toggle("is-hidden", n <= 0);
  }

  function setAuthenticated(user) {
    state.user = user;
    var authPanel = byId("auth-panel");
    var mainShell = byId("main-shell");
    var userChip = byId("user-chip");
    var logoutBtn = byId("logout-btn");

    if (!user) {
      if (authPanel) authPanel.classList.remove("is-hidden");
      if (mainShell) mainShell.classList.add("is-hidden");
      if (userChip) userChip.classList.add("is-hidden");
      if (logoutBtn) logoutBtn.classList.add("is-hidden");
      disconnectSse();
      return;
    }

    if (authPanel) authPanel.classList.add("is-hidden");
    if (mainShell) mainShell.classList.remove("is-hidden");
    if (userChip) {
      userChip.textContent = user.name + " (" + user.role + ")";
      userChip.classList.remove("is-hidden");
    }
    if (logoutBtn) logoutBtn.classList.remove("is-hidden");
    connectSse();
  }

  function disconnectSse() {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
    var dot = byId("sse-dot");
    var label = byId("sse-label");
    if (dot) dot.classList.remove("is-live");
    if (label) label.textContent = "Offline";
  }

  function connectSse() {
    if (state.sse || typeof EventSource === "undefined") return;
    var es = new EventSource("/api/events");
    state.sse = es;
    var dot = byId("sse-dot");
    var label = byId("sse-label");

    function markLive() {
      if (dot) dot.classList.add("is-live");
      if (label) label.textContent = "Live";
    }

    es.addEventListener("connected", markLive);
    es.onopen = markLive;
    es.onerror = function () {
      if (dot) dot.classList.remove("is-live");
      if (label) label.textContent = "Reconnecting";
    };

    function onRemoteUpdate() {
      refreshOverviewCounts();
      if (state.activeView === "approvals") loadApprovals();
      if (state.activeView === "scorecard") loadScorecard();
      if (state.activeView === "playbooks") loadPlaybooks();
      if (state.activeView === "brain") loadBrain();
    }

    es.addEventListener("approval.created", onRemoteUpdate);
    es.addEventListener("approval.decided", onRemoteUpdate);
    es.addEventListener("kpi.updated", onRemoteUpdate);
    es.addEventListener("kpi.baseline_imported", onRemoteUpdate);
    es.addEventListener("workflow.run", onRemoteUpdate);
    es.addEventListener("knowledge.corrected", onRemoteUpdate);
    es.addEventListener("sync.completed", onRemoteUpdate);
  }

  async function refreshOverviewCounts() {
    try {
      var data = await apiGet("/api/overview");
      if (data.orgName) {
        var orgTitle = byId("org-title");
        if (orgTitle) orgTitle.textContent = data.orgName;
      }
      if (data.approvals) {
        updatePendingBadge(data.approvals.pendingCount);
      }
    } catch (_err) {
      // Handled by caller or auth state
    }
  }

  function populateMetricSelect(catalog) {
    state.catalog = catalog || {};
    var sel = byId("kpi-metric-select");
    if (!sel || sel.options.length > 0) return;
    var keys = Object.keys(state.catalog);
    var html = "";
    for (var i = 0; i < keys.length; i++) {
      var def = state.catalog[keys[i]];
      html += '<option value="' + esc(def.metricKey) + '">' + esc(def.label) + "</option>";
    }
    html += '<option value="__custom__">Custom metric…</option>';
    sel.innerHTML = html;
  }

  function renderScorecardView(scorecard, ledgerOverview) {
    var strip = byId("roi-strip");
    if (strip) {
      var roi = scorecard.aiRoi;
      var roiLabel = roi.roiMultiple != null ? roi.roiMultiple.toFixed(2) + "x" : "—";
      var budgetNote = ledgerOverview && ledgerOverview.budgetStatus
        ? "Daily cap: " + ledgerOverview.budgetStatus.status
        : (roi.ledger.turnCount + " agent turns (" + scorecard.periodDays + "d)");

      strip.innerHTML =
        '<div class="stat-card">' +
          '<div class="stat-label">AI ROI multiple</div>' +
          '<div class="stat-value">' + esc(roiLabel) + "</div>" +
          '<div class="stat-sub">Net value ' + esc(formatMetricValue(roi.netValueUsd, "usd")) + "</div>" +
        "</div>" +
        '<div class="stat-card">' +
          '<div class="stat-label">Estimated margin impact (30d)</div>' +
          '<div class="stat-value">' + esc(formatMetricValue(roi.estimatedMarginImpactUsd, "usd")) + "</div>" +
          '<div class="stat-sub">' + esc(String(roi.hoursSaved)) + " hrs @ $" + esc(String(scorecard.hourlyRateUsd)) + "/hr</div>" +
        "</div>" +
        '<div class="stat-card">' +
          '<div class="stat-label">AI compute spend (30d)</div>' +
          '<div class="stat-value">' + esc(formatMetricValue(roi.aiSpendUsd, "usd")) + "</div>" +
          '<div class="stat-sub">' + esc(budgetNote) + "</div>" +
        "</div>" +
        '<div class="stat-card">' +
          '<div class="stat-label">Tracked turnaround KPIs</div>' +
          '<div class="stat-value">' + esc(String(scorecard.totals.trackedCount)) + "</div>" +
          '<div class="stat-sub">' +
            esc(String(scorecard.totals.improvedCount)) + " improved · " +
            esc(String(scorecard.totals.regressedCount)) + " regressed" +
          "</div>" +
        "</div>";
    }

    var container = byId("levers-container");
    if (!container) return;
    var cards = "";
    for (var i = 0; i < scorecard.levers.length; i++) {
      var lv = scorecard.levers[i];
      var rowsHtml = "";
      if (lv.metrics.length === 0) {
        rowsHtml = '<tr><td colspan="5" class="muted-text">No baseline or snapshots recorded yet.</td></tr>';
      } else {
        for (var j = 0; j < lv.metrics.length; j++) {
          var m = lv.metrics[j];
          var badgeCls = m.improved ? "badge-success" : (m.regressed ? "badge-error" : "");
          var deltaText = m.delta == null ? "—" : ((m.delta > 0 ? "+" : "") + formatMetricValue(m.delta, m.unit));
          if (m.pctChange != null) {
            deltaText += " (" + (m.pctChange > 0 ? "+" : "") + m.pctChange.toFixed(1) + "%)";
          }
          rowsHtml +=
            "<tr>" +
              "<td>" + esc(m.label) + "</td>" +
              "<td>" + esc(m.baselineValue != null ? formatMetricValue(m.baselineValue, m.unit) : "—") + "</td>" +
              "<td>" + esc(formatMetricValue(m.currentValue, m.unit)) + "</td>" +
              "<td>" + esc(m.target90d != null ? formatMetricValue(m.target90d, m.unit) : "—") + "</td>" +
              '<td><span class="badge ' + badgeCls + '">' + esc(deltaText) + "</span></td>" +
            "</tr>";
        }
      }

      cards +=
        '<div class="card">' +
          '<div class="card-header">' +
            '<h3 class="section-title">' + esc(lv.label) + "</h3>" +
            '<span class="badge badge-info">' + esc(String(lv.improvedCount)) + "/" + esc(String(lv.trackedCount)) + " improving</span>" +
          "</div>" +
          '<table class="metric-table">' +
            "<thead><tr><th>Metric</th><th>Baseline</th><th>Current</th><th>90d target</th><th>Delta</th></tr></thead>" +
            "<tbody>" + rowsHtml + "</tbody>" +
          "</table>" +
        "</div>";
    }
    container.innerHTML = cards;
  }

  async function loadScorecard() {
    var data = await apiGet("/api/kpis/scorecard");
    var overview = await apiGet("/api/overview");
    if (overview.approvals) updatePendingBadge(overview.approvals.pendingCount);
    populateMetricSelect(data.catalog);
    renderScorecardView(data.scorecard, overview.ledger);
  }

  async function loadApprovals() {
    var data = await apiGet("/api/approvals?status=" + encodeURIComponent(state.approvalFilter));
    updatePendingBadge(data.pendingCount);
    var list = byId("approvals-list");
    if (!list) return;

    if (!data.configured) {
      list.innerHTML = '<div class="card muted-text">Approval inbox store is not yet attached to this workspace.</div>';
      return;
    }
    if (!data.approvals || data.approvals.length === 0) {
      list.innerHTML = '<div class="card muted-text">No ' + esc(state.approvalFilter) + " approvals.</div>";
      return;
    }

    var html = "";
    for (var i = 0; i < data.approvals.length; i++) {
      var item = data.approvals[i];
      var actions = "";
      if (item.status === "pending") {
        actions =
          '<div class="row-actions">' +
            '<button type="button" class="btn btn-primary" data-decide-id="' + esc(item.id) + '" data-decision="approved">Approve</button>' +
            '<button type="button" class="btn btn-danger" data-decide-id="' + esc(item.id) + '" data-decision="rejected">Reject</button>' +
          "</div>";
      } else {
        var cls = item.status === "approved" ? "badge-success" : "badge-error";
        actions = '<span class="badge ' + cls + '">' + esc(item.status) + "</span>";
      }

      html +=
        '<div class="card">' +
          '<div class="list-item-head">' +
            '<span class="list-item-title">' + esc(item.title) + "</span>" +
            actions +
          "</div>" +
          (item.prompt ? '<div class="list-item-body">' + esc(item.prompt) + "</div>" : "") +
          '<div class="muted-text">Source: ' + esc(item.source || "workflow") +
            (item.toolName ? " · Tool: " + esc(item.toolName) : "") +
            " · Created: " + esc(item.createdAt) + "</div>" +
        "</div>";
    }
    list.innerHTML = html;
  }

  async function loadPlaybooks() {
    var wfData = await apiGet("/api/workflows");
    var packData = await apiGet("/api/packs");

    var wfList = byId("workflows-list");
    if (wfList) {
      if (!wfData.configured) {
        wfList.innerHTML = '<div class="muted-text">Workflow engine not yet attached; install a playbook pack to enable 1-click runs.</div>';
      } else if (!wfData.workflows || wfData.workflows.length === 0) {
        wfList.innerHTML = '<div class="muted-text">No declarative workflows discovered in .hooman/workflows.</div>';
      } else {
        var wfHtml = "";
        for (var i = 0; i < wfData.workflows.length; i++) {
          var wf = wfData.workflows[i];
          wfHtml +=
            '<div class="list-item">' +
              '<div class="list-item-head">' +
                '<span class="list-item-title">' + esc(wf.name || wf.id) + "</span>" +
                '<button type="button" class="btn btn-primary" data-run-workflow="' + esc(wf.id) + '">Run playbook</button>' +
              "</div>" +
              (wf.description ? '<div class="list-item-body">' + esc(wf.description) + "</div>" : "") +
              (wf.scheduleCron ? '<div class="muted-text">Schedule: <code>' + esc(wf.scheduleCron) + "</code></div>" : "") +
            "</div>";
        }
        wfList.innerHTML = wfHtml;
      }
    }

    var packsList = byId("packs-list");
    if (packsList) {
      if (!packData.packs || packData.packs.length === 0) {
        packsList.innerHTML = '<div class="muted-text">No packs installed in .hooman/packs.lock.json.</div>';
      } else {
        var pHtml = "";
        for (var j = 0; j < packData.packs.length; j++) {
          var p = packData.packs[j];
          pHtml +=
            '<div class="list-item">' +
              '<div class="list-item-head">' +
                '<span class="list-item-title">' + esc(p.name) + "@" + esc(p.version) + "</span>" +
                '<span class="badge badge-info">' + esc(String((p.installedFiles || []).length)) + " files</span>" +
              "</div>" +
              '<div class="muted-text">Source: ' + esc(p.source) + "</div>" +
            "</div>";
        }
        packsList.innerHTML = pHtml;
      }
    }
  }

  async function loadBrain(query) {
    var q = query != null ? query : ((byId("brain-query-input") && byId("brain-query-input").value) || "");
    var data = await apiGet("/api/knowledge/search?q=" + encodeURIComponent(q));
    var list = byId("brain-results-list");
    if (!list) return;

    var hits = data.hits || [];
    if (hits.length === 0) {
      list.innerHTML = '<div class="muted-text">No accessible knowledge records matched your query.</div>';
      return;
    }

    var html = "";
    for (var i = 0; i < hits.length; i++) {
      var rec = hits[i].record;
      var visBadge = rec.visibility === "restricted" ? "badge-warning" : "badge-info";
      html +=
        '<div class="list-item list-item-clickable" data-record-id="' + esc(rec.id) + '">' +
          '<div class="list-item-head">' +
            '<span class="list-item-title">' + esc(rec.title) + "</span>" +
            '<div class="row-actions">' +
              '<span class="badge">' + esc(rec.authority) + "</span>" +
              '<span class="badge ' + visBadge + '">' + esc(rec.visibility || "org") + "</span>" +
            "</div>" +
          "</div>" +
          '<div class="list-item-body">' + esc(rec.compiledTruth) + "</div>" +
          '<div class="muted-text">' + esc(rec.type) + " · " + esc(rec.source) + "</div>" +
        "</div>";
    }
    list.innerHTML = html;
  }

  async function inspectEntity(recordId) {
    state.selectedRecordId = recordId;
    var detail = byId("brain-entity-detail");
    if (!detail) return;
    var entity = await apiGet("/api/knowledge/entity/" + encodeURIComponent(recordId));
    var graph = await apiGet("/api/knowledge/graph?id=" + encodeURIComponent(recordId));
    var rec = entity.record;

    var timelineHtml = "";
    var events = entity.timeline || [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      timelineHtml += "<li><code>" + esc(ev.eventType) + "</code> by " + esc(ev.actor) + " — " + esc(ev.note) + "</li>";
    }

    var neighborsHtml = "";
    var nodes = (graph.nodes || []).filter(function (n) { return n.id !== rec.id; });
    if (nodes.length === 0) {
      neighborsHtml = '<div class="muted-text">No linked graph neighbors.</div>';
    } else {
      for (var j = 0; j < nodes.length; j++) {
        neighborsHtml += '<span class="badge badge-info">' + esc(nodes[j].title) + "</span> ";
      }
    }

    detail.innerHTML =
      '<div class="stack-list">' +
        '<div><strong>' + esc(rec.title) + '</strong> <span class="badge">' + esc(rec.status) + "</span></div>" +
        '<div class="list-item-body">' + esc(rec.compiledTruth) + "</div>" +
        '<div><div class="field-label">Linked entities</div><div>' + neighborsHtml + "</div></div>" +
        '<div><div class="field-label">Audit timeline</div><ul class="muted-text">' + timelineHtml + "</ul></div>" +
        '<form id="correct-truth-form" class="stack-form">' +
          '<label class="field-label" for="corrected-truth-input">1-click truth correction</label>' +
          '<textarea id="corrected-truth-input" class="textarea" rows="3" required>' + esc(rec.compiledTruth) + "</textarea>" +
          '<div class="row-actions">' +
            '<button type="submit" class="btn btn-primary">Save correction</button>' +
          "</div>" +
        "</form>" +
      "</div>";

    var form = byId("correct-truth-form");
    if (form) {
      form.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var textarea = byId("corrected-truth-input");
        if (!textarea || !textarea.value.trim()) return;
        try {
          var out = await apiPost("/api/knowledge/correct", {
            recordId: rec.id,
            correctedTruth: textarea.value.trim()
          });
          showToast("Confirmed corrected truth.");
          await loadBrain();
          if (out.record && out.record.id) {
            await inspectEntity(out.record.id);
          }
        } catch (err) {
          showToast(err.message || "Failed to save correction", true);
        }
      });
    }
  }

  async function switchView(view) {
    state.activeView = view;
    var tabs = document.querySelectorAll(".nav-tab");
    tabs.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-view") === view);
    });
    var panes = ["scorecard", "approvals", "playbooks", "brain"];
    panes.forEach(function (name) {
      var el = byId("view-" + name);
      if (el) el.classList.toggle("is-hidden", name !== view);
    });

    try {
      if (view === "scorecard") await loadScorecard();
      if (view === "approvals") await loadApprovals();
      if (view === "playbooks") await loadPlaybooks();
      if (view === "brain") await loadBrain();
    } catch (err) {
      showToast(err.message || "Failed to load view", true);
    }
  }

  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var view = btn.getAttribute("data-view");
        if (view) switchView(view);
      });
    });

    var themeBtn = byId("theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        state.theme = state.theme === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", state.theme);
        themeBtn.textContent = state.theme === "dark" ? "Light surface" : "Dark surface";
      });
    }

    var refreshBtn = byId("refresh-btn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        if (state.user) switchView(state.activeView);
      });
    }

    var logoutBtn = byId("logout-btn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async function () {
        try {
          await apiPost("/api/auth/logout", {});
        } catch (_err) {
          // ignore
        }
        setAuthenticated(null);
      });
    }

    var loginForm = byId("login-form");
    if (loginForm) {
      loginForm.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var tokenEl = byId("login-token");
        var actorEl = byId("login-actor");
        try {
          var res = await apiPost("/api/auth/login", {
            token: tokenEl ? tokenEl.value.trim() : "",
            actor: actorEl && actorEl.value.trim() ? actorEl.value.trim() : undefined
          });
          if (tokenEl) tokenEl.value = "";
          setAuthenticated(res.user);
          await switchView(state.activeView);
        } catch (err) {
          showToast(err.message || "Sign-in failed", true);
        }
      });
    }

    var metricSelect = byId("kpi-metric-select");
    if (metricSelect) {
      metricSelect.addEventListener("change", function () {
        var isCustom = metricSelect.value === "__custom__";
        byId("kpi-custom-key").classList.toggle("is-hidden", !isCustom);
        byId("kpi-custom-lever").classList.toggle("is-hidden", !isCustom);
      });
    }

    var kpiForm = byId("kpi-record-form");
    if (kpiForm) {
      kpiForm.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var sel = byId("kpi-metric-select");
        var isCustom = sel && sel.value === "__custom__";
        var metricKey = isCustom ? byId("kpi-custom-key").value.trim() : (sel ? sel.value : "");
        var val = Number(byId("kpi-value-input").value);
        if (!metricKey || Number.isNaN(val)) return;

        var payload = {
          metricKey: metricKey,
          value: val,
          isBaseline: Boolean(byId("kpi-baseline-check").checked)
        };
        if (isCustom) payload.lever = byId("kpi-custom-lever").value;
        var notes = byId("kpi-notes-input").value.trim();
        if (notes) payload.notes = notes;

        try {
          await apiPost("/api/kpis/record", payload);
          byId("kpi-value-input").value = "";
          byId("kpi-notes-input").value = "";
          showToast("Recorded snapshot for " + metricKey + ".");
          await loadScorecard();
        } catch (err) {
          showToast(err.message || "Failed to record metric", true);
        }
      });
    }

    var toggleImportBtn = byId("toggle-baseline-import");
    var importForm = byId("baseline-import-form");
    var cancelImportBtn = byId("cancel-baseline-import");
    if (toggleImportBtn && importForm) {
      toggleImportBtn.addEventListener("click", function () {
        importForm.classList.toggle("is-hidden");
      });
    }
    if (cancelImportBtn && importForm) {
      cancelImportBtn.addEventListener("click", function () {
        importForm.classList.add("is-hidden");
      });
    }
    if (importForm) {
      importForm.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var raw = byId("baseline-json-input").value.trim();
        if (!raw) return;
        try {
          var parsed = JSON.parse(raw);
          var res = await apiPost("/api/kpis/import-baseline", parsed);
          importForm.classList.add("is-hidden");
          showToast("Imported " + res.importedCount + " baseline KPIs.");
          await loadScorecard();
        } catch (err) {
          showToast(err.message || "Invalid baseline JSON", true);
        }
      });
    }

    document.querySelectorAll("[data-approval-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.approvalFilter = btn.getAttribute("data-approval-filter") || "pending";
        document.querySelectorAll("[data-approval-filter]").forEach(function (other) {
          var active = other === btn;
          other.className = active ? "btn btn-secondary is-selected" : "btn btn-ghost";
        });
        loadApprovals().catch(function (err) {
          showToast(err.message || "Failed to load approvals", true);
        });
      });
    });

    var approvalsList = byId("approvals-list");
    if (approvalsList) {
      approvalsList.addEventListener("click", async function (ev) {
        var target = ev.target.closest("[data-decide-id]");
        if (!target) return;
        var id = target.getAttribute("data-decide-id");
        var decision = target.getAttribute("data-decision");
        if (!id || !decision) return;
        try {
          await apiPost("/api/approvals/decide", { approvalId: id, decision: decision });
          showToast("Marked approval " + decision + ".");
          await loadApprovals();
        } catch (err) {
          showToast(err.message || "Decision failed", true);
        }
      });
    }

    var wfList = byId("workflows-list");
    if (wfList) {
      wfList.addEventListener("click", async function (ev) {
        var btn = ev.target.closest("[data-run-workflow]");
        if (!btn) return;
        var workflowId = btn.getAttribute("data-run-workflow");
        if (!workflowId) return;
        try {
          var res = await apiPost("/api/workflows/run", { workflowId: workflowId });
          if (res.configured === false) {
            showToast(res.message || "Workflow engine unconfigured", true);
          } else {
            showToast("Triggered playbook " + workflowId + ".");
            await loadPlaybooks();
          }
        } catch (err) {
          showToast(err.message || "Workflow trigger failed", true);
        }
      });
    }

    var harvestBtn = byId("harvest-sync-btn");
    if (harvestBtn) {
      harvestBtn.addEventListener("click", async function () {
        try {
          var res = await apiPost("/api/sync/harvest", {});
          if (res.configured === false) {
            showToast(res.message || "Sync harvester unconfigured", true);
          } else {
            showToast("Sync harvest finished.");
          }
        } catch (err) {
          showToast(err.message || "Harvest failed", true);
        }
      });
    }

    var verifyPacksBtn = byId("verify-packs-btn");
    if (verifyPacksBtn) {
      verifyPacksBtn.addEventListener("click", async function () {
        try {
          var res = await apiPost("/api/packs/verify", {});
          showToast(res.ok ? "All pack checksums verified." : "Pack verification found drift.", !res.ok);
          await loadPlaybooks();
        } catch (err) {
          showToast(err.message || "Verification failed", true);
        }
      });
    }

    var brainSearchForm = byId("brain-search-form");
    if (brainSearchForm) {
      brainSearchForm.addEventListener("submit", function (ev) {
        ev.preventDefault();
        loadBrain().catch(function (err) {
          showToast(err.message || "Search failed", true);
        });
      });
    }

    var brainResults = byId("brain-results-list");
    if (brainResults) {
      brainResults.addEventListener("click", function (ev) {
        var row = ev.target.closest("[data-record-id]");
        if (!row) return;
        var id = row.getAttribute("data-record-id");
        if (id) {
          inspectEntity(id).catch(function (err) {
            showToast(err.message || "Failed to inspect entity", true);
          });
        }
      });
    }
  }

  async function boot() {
    bindEvents();
    try {
      var me = await apiGet("/api/auth/me");
      if (me && me.authenticated && me.user) {
        setAuthenticated(me.user);
        await switchView("scorecard");
      } else {
        setAuthenticated(null);
      }
    } catch (_err) {
      setAuthenticated(null);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
`;
}

export function renderControlPlaneSvgIcon(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect width="32" height="32" rx="6" fill="#0091cd" />
  <path d="M9 8v16M23 8v16M9 16h14" stroke="#ffffff" stroke-width="3" stroke-linecap="round" />
</svg>`;
}

export function renderControlPlaneManifest(orgName = "Hooman"): string {
  return JSON.stringify(
    {
      name: `${orgName} control plane`,
      short_name: "Hooman",
      start_url: "/",
      display: "standalone",
      background_color: "#0f1419",
      theme_color: "#0091cd",
      icons: [
        {
          src: "/icon.svg",
          sizes: "any",
          type: "image/svg+xml",
        },
      ],
    },
    null,
    2,
  );
}
