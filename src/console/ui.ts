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
      background_color: "#f8fafc",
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
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0091cd" />
  <link rel="manifest" href="/manifest.json" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <title>Hooman CEO Cockpit</title>
  <style>
    :root,
    [data-theme="light"] {
      color-scheme: light;
      --primary: #0091cd;
      --primary-hover: #007bb0;
      --primary-btn: #0074a6;
      --primary-btn-hover: #005f8a;
      --primary-text: #006b99;
      --primary-soft: rgba(0, 145, 205, 0.10);
      --secondary: #56a0d3;
      --warning: #ecb731;
      --warning-text: #855e00;
      --warning-soft: rgba(236, 183, 49, 0.16);
      --error: #ee4c58;
      --error-text: #b82230;
      --error-soft: rgba(238, 76, 88, 0.12);
      --success: #8ec06c;
      --success-text: #35661c;
      --success-soft: rgba(142, 192, 108, 0.18);
      --info: #c4dff6;
      --info-text: #006b99;
      --info-soft: rgba(196, 223, 246, 0.35);
      --muted: #9ba5a8;
      --muted-text: #59656c;
      --bg: #f8fafc;
      --sidebar-bg: #f1f5f9;
      --panel: #ffffff;
      --surface-subtle: #f4f7fa;
      --surface-hover: #e9eff5;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --fg: #0f172a;
      --fg-secondary: #475569;
      --code-bg: #f1f5f9;
      --backdrop: rgba(15, 23, 42, 0.52);
      --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);
      --shadow-modal: 0 20px 50px rgba(15, 23, 42, 0.16);
      --skeleton-base: #e9eff5;
      --skeleton-highlight: #f4f7fa;
    }

    [data-theme="dark"] {
      color-scheme: dark;
      --primary: #0091cd;
      --primary-hover: #56a0d3;
      --primary-btn: #0074a6;
      --primary-btn-hover: #005f8a;
      --primary-text: #56a0d3;
      --primary-soft: rgba(0, 145, 205, 0.16);
      --secondary: #56a0d3;
      --warning: #ecb731;
      --warning-text: #ecb731;
      --warning-soft: rgba(236, 183, 49, 0.14);
      --error: #ee4c58;
      --error-text: #f37079;
      --error-soft: rgba(238, 76, 88, 0.15);
      --success: #8ec06c;
      --success-text: #8ec06c;
      --success-soft: rgba(142, 192, 108, 0.14);
      --info: #c4dff6;
      --info-text: #c4dff6;
      --info-soft: rgba(196, 223, 246, 0.10);
      --muted: #9ba5a8;
      --muted-text: #9ba5a8;
      --bg: #0f1419;
      --sidebar-bg: #131920;
      --panel: #161d24;
      --surface-subtle: #1c242d;
      --surface-hover: #222c37;
      --border: #27323d;
      --border-strong: #374654;
      --fg: #eef3f7;
      --fg-secondary: #b9c5ce;
      --code-bg: #0b0f13;
      --backdrop: rgba(6, 10, 14, 0.72);
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.24);
      --shadow-modal: 0 24px 60px rgba(0, 0, 0, 0.56);
      --skeleton-base: #1c242d;
      --skeleton-highlight: #25303c;
    }

    *, *::before, *::after { box-sizing: border-box; }

    ::selection {
      background: rgba(0, 145, 205, 0.24);
      color: var(--fg);
    }

    :focus-visible {
      outline: 2px solid var(--primary);
      outline-offset: 2px;
    }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
    }

    body {
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--fg);
      font-size: 13.5px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      transition: background-color 150ms ease, color 150ms ease;
    }

    a {
      color: var(--primary-text);
      text-decoration: none;
    }
    a:hover { text-decoration: underline; }

    button, input, select, textarea {
      font-family: inherit;
    }

    /* App Shell */
    .shell {
      display: flex;
      min-height: 100vh;
      width: 100%;
    }

    .mobile-topbar {
      display: none;
      position: sticky;
      top: 0;
      z-index: 30;
      height: 52px;
      padding: 0 14px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .sidebar-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 39;
      background: var(--backdrop);
    }
    .sidebar-backdrop.open { display: block; }

    .sidebar {
      width: 232px;
      flex: 0 0 232px;
      position: sticky;
      top: 0;
      height: 100vh;
      background: var(--sidebar-bg);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      z-index: 40;
      transition: background-color 150ms ease, border-color 150ms ease, transform 150ms ease;
    }

    .sidebar-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 14px 12px 12px 14px;
      border-bottom: 1px solid var(--border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      font-weight: 600;
      font-size: 13.5px;
      color: var(--fg);
      letter-spacing: -0.01em;
    }

    .brand-name {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 9999px;
      background: var(--primary);
      flex-shrink: 0;
    }
    .dot.ok { background: var(--success); }
    .dot.warn { background: var(--warning); }
    .dot.err { background: var(--error); }

    .kbd-trigger {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 24px;
      padding: 0 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--muted-text);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
      transition: border-color 150ms ease, color 150ms ease, background-color 150ms ease;
    }
    .kbd-trigger:hover {
      border-color: var(--border-strong);
      color: var(--fg);
    }

    .sidebar-nav {
      flex: 1;
      overflow-y: auto;
      padding: 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .nav-group-label {
      padding: 4px 8px 6px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--muted-text);
    }

    .nav-divider {
      height: 1px;
      background: var(--border);
      margin: 10px 6px;
    }

    .tab {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 9px;
      height: 32px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg-secondary);
      font-size: 13px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
    }
    .tab svg {
      color: var(--muted-text);
      flex-shrink: 0;
      transition: color 150ms ease;
    }
    .tab:hover {
      background: var(--surface-hover);
      color: var(--fg);
    }
    .tab:hover svg {
      color: var(--fg);
    }
    .tab.active {
      background: var(--panel);
      color: var(--fg);
      border-color: var(--border);
      box-shadow: var(--shadow-sm);
    }
    .tab.active svg {
      color: var(--primary);
    }

    .nav-label {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .nav-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      background: var(--warning-soft);
      color: var(--warning-text);
    }

    .sidebar-footer {
      padding: 10px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .sidebar-footer-btn {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 8px;
      height: 30px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 150ms ease, color 150ms ease;
    }
    .sidebar-footer-btn:hover {
      background: var(--surface-hover);
      color: var(--fg);
    }
    .sidebar-footer-btn svg {
      color: var(--muted-text);
      flex-shrink: 0;
    }

    .user-meta {
      padding: 8px;
      border-radius: 6px;
      background: var(--panel);
      border: 1px solid var(--border);
      font-size: 11.5px;
      color: var(--fg-secondary);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .user-meta-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .user-meta-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
      color: var(--fg);
    }

    /* Main Content Canvas */
    .main-wrap {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    main {
      width: 100%;
      max-width: 1040px;
      margin: 0 auto;
      padding: 28px 32px 56px;
    }

    .page-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 20px;
    }

    .page-title {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
      line-height: 1.25;
      color: var(--fg);
    }

    .page-subtitle {
      margin: 4px 0 0;
      font-size: 13px;
      color: var(--muted-text);
    }

    .page-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    /* Grids & Panels */
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 20px;
    }

    .kpi-strip-3 {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .kpi-tile {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 14px 16px;
      box-shadow: var(--shadow-sm);
      transition: border-color 150ms ease, background-color 150ms ease;
    }
    .kpi-tile.clickable {
      cursor: pointer;
    }
    .kpi-tile.clickable:hover {
      border-color: var(--border-strong);
      background: var(--surface-subtle);
    }

    .kpi-label {
      font-size: 12px;
      color: var(--muted-text);
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }

    .kpi-value {
      font-size: 21px;
      font-weight: 600;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      color: var(--fg);
      line-height: 1.2;
    }

    .kpi-meta {
      margin-top: 5px;
      font-size: 11.5px;
      color: var(--muted-text);
      font-variant-numeric: tabular-nums;
    }

    .two-col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      margin-bottom: 16px;
    }

    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    .panel {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      box-shadow: var(--shadow-sm);
      margin-bottom: 16px;
      transition: background-color 150ms ease, border-color 150ms ease;
    }

    .panel-pad {
      padding: 16px 18px;
    }

    .panel-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
    }

    .panel-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--fg);
    }

    .panel-desc {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--muted-text);
    }

    .section-heading {
      margin: 22px 0 10px;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    /* Flat rows inside panels (no nested cards!) */
    .row-list {
      display: flex;
      flex-direction: column;
    }

    .row-item {
      padding: 14px 18px;
      border-top: 1px solid var(--border);
    }
    .row-item:first-child {
      border-top: none;
    }

    .row-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .row-title-wrap {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }

    .row-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
    }

    .row-body {
      margin: 6px 0 0;
      font-size: 13px;
      color: var(--fg-secondary);
      max-width: 72ch;
    }

    .row-meta {
      margin-top: 7px;
      font-size: 11.5px;
      color: var(--muted-text);
      font-variant-numeric: tabular-nums;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }

    .empty-state {
      padding: 28px 18px;
      text-align: center;
      color: var(--muted-text);
      font-size: 13px;
    }
    .empty-state-title {
      font-weight: 600;
      color: var(--fg);
      margin-bottom: 4px;
    }
    .empty-state-actions {
      margin-top: 12px;
      display: flex;
      justify-content: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Controls & Inputs */
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin-bottom: 12px;
    }
    .field label {
      font-size: 12px;
      font-weight: 500;
      color: var(--fg-secondary);
    }

    input, select, textarea {
      background: var(--panel);
      color: var(--fg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12.5px;
      transition: border-color 150ms ease, background-color 150ms ease;
    }
    input:hover, select:hover, textarea:hover {
      border-color: var(--border-strong);
    }
    input, select { height: 32px; }
    input::placeholder, textarea::placeholder { color: var(--muted-text); }
    .toolbar input[type="text"],
    .toolbar input:not([type]) { flex: 1; min-width: 180px; }
    .field input, .field select, .field textarea { width: 100%; }
    textarea { min-height: 108px; resize: vertical; line-height: 1.5; }

    .form-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
      align-items: end;
    }

    .field-span-2 {
      grid-column: span 2;
    }

    .btn {
      height: 32px;
      border-radius: 6px;
      padding: 0 12px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
    }
    .btn:hover:not(:disabled) {
      background: var(--surface-subtle);
      border-color: var(--border-strong);
    }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .btn-sm {
      height: 28px;
      padding: 0 9px;
      font-size: 11.5px;
    }

    .btn-icon {
      width: 32px;
      padding: 0;
    }

    .btn-primary {
      background: var(--primary-btn);
      color: #ffffff;
      border-color: var(--primary-btn);
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--primary-btn-hover);
      border-color: var(--primary-btn-hover);
    }

    .btn-ghost {
      background: transparent;
      border-color: transparent;
      color: var(--muted-text);
    }
    .btn-ghost:hover:not(:disabled) {
      background: var(--surface-subtle);
      color: var(--fg);
      border-color: transparent;
    }

    .btn-success {
      background: var(--success-soft);
      color: var(--success-text);
      border-color: var(--success);
    }
    .btn-success:hover:not(:disabled) {
      background: var(--success);
      color: #0f172a;
    }

    .btn-warn {
      background: var(--warning-soft);
      color: var(--warning-text);
      border-color: var(--warning);
    }

    .btn-error {
      background: var(--error-soft);
      color: var(--error-text);
      border-color: var(--error);
    }
    .btn-error:hover:not(:disabled) {
      background: var(--error);
      color: #ffffff;
    }

    /* Status Badges */
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--fg-secondary);
      white-space: nowrap;
    }
    .badge.ok,
    .badge.confirmed,
    .badge.allowed,
    .badge.connected,
    .badge.completed {
      background: var(--success-soft);
      color: var(--success-text);
      border-color: transparent;
    }
    .badge.warn,
    .badge.candidate,
    .badge.pending,
    .badge.waiting_approval,
    .badge.waiting_schedule,
    .badge.queued {
      background: var(--warning-soft);
      color: var(--warning-text);
      border-color: transparent;
    }
    .badge.active,
    .badge.running {
      background: var(--primary-soft);
      color: var(--primary-text);
      border-color: transparent;
    }
    .badge.err,
    .badge.error,
    .badge.restricted,
    .badge.failed {
      background: var(--error-soft);
      color: var(--error-text);
      border-color: transparent;
    }
    .badge.muted,
    .badge.superseded,
    .badge.denied,
    .badge.cancelled,
    .badge.skipped {
      background: var(--surface-subtle);
      color: var(--muted-text);
      border-color: var(--border);
    }

    /* Progress Bars */
    .progress-track {
      width: 100%;
      height: 6px;
      border-radius: 9999px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      border-radius: 9999px;
      background: var(--primary);
      transition: width 150ms ease;
    }
    .progress-fill.ok { background: var(--success); }
    .progress-fill.warn { background: var(--warning); }
    .progress-fill.err { background: var(--error); }

    /* Tables */
    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }

    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
    }
    .data-table th,
    .data-table td {
      text-align: left;
      padding: 9px 12px;
      border-top: 1px solid var(--border);
      vertical-align: middle;
    }
    .data-table thead th {
      border-top: none;
      border-bottom: 1px solid var(--border);
      font-size: 11.5px;
      font-weight: 500;
      color: var(--muted-text);
      background: var(--surface-subtle);
    }
    .data-table td.num,
    .data-table th.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .delta-up { color: var(--success-text); font-weight: 500; }
    .delta-down { color: var(--error-text); font-weight: 500; }
    .delta-flat { color: var(--muted-text); }

    /* Chat Composer & Conversation */
    .prompt-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }
    .prompt-chip {
      height: 30px;
      padding: 0 11px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--fg-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 150ms ease, color 150ms ease, background-color 150ms ease;
    }
    .prompt-chip:hover {
      border-color: var(--primary);
      color: var(--primary-text);
      background: var(--primary-soft);
    }

    .chat-box {
      max-height: 400px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 14px;
    }

    .msg {
      padding: 12px 14px;
      border-radius: 6px;
      border: 1px solid var(--border);
      font-size: 13px;
    }
    .msg.user {
      background: var(--primary-soft);
      border-color: var(--secondary);
    }
    .msg.assistant {
      background: var(--surface-subtle);
    }
    .msg-meta {
      font-size: 11px;
      font-weight: 600;
      color: var(--muted-text);
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    /* Prose Markdown Renderer */
    .prose {
      width: 100%;
      font-size: 13.5px;
      line-height: 1.62;
      color: var(--fg);
      word-wrap: break-word;
    }
    .prose p,
    .prose ul,
    .prose ol,
    .prose blockquote,
    .prose h1,
    .prose h2,
    .prose h3,
    .prose h4 {
      max-width: 72ch;
    }
    .prose > :first-child { margin-top: 0; }
    .prose > :last-child { margin-bottom: 0; }
    .prose h1, .prose h2, .prose h3, .prose h4 {
      color: var(--fg);
      font-weight: 600;
      letter-spacing: -0.015em;
      line-height: 1.3;
      margin: 16px 0 8px;
    }
    .prose h1 { font-size: 18px; }
    .prose h2 { font-size: 15.5px; padding-bottom: 4px; border-bottom: 1px solid var(--border); }
    .prose h3 { font-size: 14px; }
    .prose h4 { font-size: 13px; }
    .prose p { margin: 8px 0; color: var(--fg-secondary); }
    .prose strong { color: var(--fg); font-weight: 600; }
    .prose ul, .prose ol { margin: 8px 0; padding-left: 20px; color: var(--fg-secondary); }
    .prose li { margin: 4px 0; }
    .prose blockquote {
      margin: 10px 0;
      padding: 8px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--fg-secondary);
    }
    .prose code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--code-bg);
      color: var(--fg);
      border: 1px solid var(--border);
    }
    .prose pre {
      margin: 10px 0;
      padding: 12px;
      border-radius: 6px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      overflow-x: auto;
    }
    .prose pre code {
      padding: 0;
      border: none;
      background: transparent;
      font-size: 12px;
      line-height: 1.5;
    }
    .prose hr {
      border: none;
      border-top: 1px solid var(--border);
      margin: 14px 0;
    }
    .prose .md-table {
      width: 100%;
      border-collapse: collapse;
      margin: 10px 0;
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }
    .prose .md-table th,
    .prose .md-table td {
      padding: 7px 10px;
      border: 1px solid var(--border);
      text-align: left;
    }
    .prose .md-table th {
      background: var(--surface-subtle);
      color: var(--fg);
      font-weight: 600;
    }

    /* Notices */
    .notice {
      padding: 10px 14px;
      border-radius: 6px;
      font-size: 12.5px;
      margin-bottom: 16px;
      border: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .notice.error {
      background: var(--error-soft);
      border-color: var(--error);
      color: var(--error-text);
    }
    .notice.success {
      background: var(--success-soft);
      border-color: var(--success);
      color: var(--success-text);
    }
    .notice.info {
      background: var(--primary-soft);
      border-color: var(--secondary);
      color: var(--primary-text);
    }

    /* Technical JSON details block */
    details.tech-disclosure {
      border-top: 1px solid var(--border);
    }
    details.tech-disclosure summary {
      padding: 12px 18px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--muted-text);
      cursor: pointer;
      user-select: none;
    }
    details.tech-disclosure summary:hover { color: var(--fg); }
    .code-dump {
      margin: 0 18px 16px;
      padding: 12px;
      border-radius: 6px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px;
      color: var(--fg-secondary);
      overflow-x: auto;
      white-space: pre-wrap;
    }

    /* Skeleton Loader */
    @keyframes shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    .skeleton-line {
      height: 12px;
      border-radius: 4px;
      background: var(--skeleton-base);
      margin-bottom: 10px;
      opacity: 0.85;
      animation: pulse 1.2s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 0.45; }
      50% { opacity: 0.9; }
    }

    /* Auth Gate & Modals */
    .auth-shell {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--bg);
    }
    .auth-card {
      width: 100%;
      max-width: 396px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 24px;
      box-shadow: var(--shadow-modal);
    }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: var(--backdrop);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 60;
    }
    .modal {
      width: 100%;
      max-width: 560px;
      max-height: 88vh;
      overflow-y: auto;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 20px;
      box-shadow: var(--shadow-modal);
    }
    .modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
    }
    .stepper {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 16px;
    }
    .step-item {
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 500;
      color: var(--muted-text);
      background: var(--surface-subtle);
    }
    .step-item.active {
      border-color: var(--primary);
      color: var(--primary-text);
      background: var(--primary-soft);
    }
    .step-item.done {
      border-color: var(--success);
      color: var(--success-text);
      background: var(--success-soft);
    }
    .modal-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
    }

    /* Command Palette */
    .cmd-modal {
      width: 100%;
      max-width: 500px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow: hidden;
      box-shadow: var(--shadow-modal);
    }
    .cmd-search-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
    }
    .cmd-search-row input {
      flex: 1;
      border: none;
      background: transparent;
      padding: 0;
      height: 28px;
      font-size: 13.5px;
    }
    .cmd-search-row input:focus-visible { outline: none; }
    .cmd-list {
      max-height: 320px;
      overflow-y: auto;
      padding: 6px;
    }
    .cmd-item {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--fg);
      font-size: 13px;
      cursor: pointer;
      text-align: left;
    }
    .cmd-item:hover,
    .cmd-item.selected {
      background: var(--primary-soft);
      color: var(--primary-text);
    }
    .cmd-item-left {
      display: flex;
      align-items: center;
      gap: 9px;
    }
    .cmd-item-hint {
      font-size: 11px;
      color: var(--muted-text);
    }

    .hidden { display: none !important; }

    /* Responsive Breakpoints */
    @media (max-width: 859px) {
      .mobile-topbar { display: flex; }
      .shell { flex-direction: column; }
      .sidebar {
        position: fixed;
        top: 0;
        left: 0;
        bottom: 0;
        width: 264px;
        transform: translateX(-100%);
      }
      .sidebar.open {
        transform: translateX(0);
      }
      main {
        padding: 18px 16px 40px;
      }
      .kpi-strip {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .kpi-strip-3 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .field-span-2 {
        grid-column: auto;
      }
      .two-col {
        grid-template-columns: 1fr;
      }
    }

    @media (max-width: 480px) {
      .kpi-strip,
      .kpi-strip-3,
      .form-row {
        grid-template-columns: 1fr;
      }
      .badge {
        max-width: 100%;
        white-space: normal;
        line-height: 1.3;
      }
    }
  </style>
</head>
<body>
  <div id="auth-screen" class="auth-shell hidden">
    <div class="auth-card">
      <div class="brand" style="margin-bottom:14px;">
        <svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" rx="14" fill="#0091cd"/>
          <path d="M22 20v24M42 20v24M22 32h20" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round"/>
        </svg>
        <span>Hooman CEO Cockpit</span>
      </div>
      <div style="font-size:16px;font-weight:600;margin-bottom:4px;">Sign in to continue</div>
      <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 16px;">Enter your access token to open your executive workspace.</p>
      <div id="auth-error" class="notice error hidden"></div>
      <form id="auth-form" onsubmit="submitLogin(event)">
        <div class="field">
          <label for="login-token">Access token</label>
          <input id="login-token" type="password" autocomplete="current-password" placeholder="Paste access token" required />
        </div>
        <div class="field">
          <label for="login-email">Work email (optional)</label>
          <input id="login-email" type="email" autocomplete="email" placeholder="ceo@company.com" />
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;margin-top:4px;">Sign in</button>
      </form>
    </div>
  </div>

  <div id="cockpit-shell" class="shell">
    <div class="mobile-topbar">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;">
        <button class="btn btn-ghost btn-icon" aria-label="Open navigation menu" onclick="toggleMobileSidebar(true)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
        </button>
        <div class="brand">
          <span class="dot" id="mobile-status-dot"></span>
          <span class="brand-name" id="mobile-brand-title">Hooman CEO Cockpit</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button class="btn btn-ghost btn-icon" aria-label="Quick search" onclick="openCommandPalette()">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
        <button class="btn btn-ghost btn-icon" aria-label="Toggle color theme" onclick="toggleTheme()" id="mobile-theme-btn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
        </button>
      </div>
    </div>

    <div id="sidebar-backdrop" class="sidebar-backdrop" onclick="toggleMobileSidebar(false)"></div>

    <aside class="sidebar" id="sidebar" aria-label="Primary navigation">
      <div class="sidebar-header">
        <div class="brand">
          <svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true" style="flex-shrink:0;">
            <rect width="64" height="64" rx="14" fill="#0091cd"/>
            <path d="M22 20v24M42 20v24M22 32h20" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round"/>
          </svg>
          <span class="brand-name" id="brand-title">Hooman CEO Cockpit</span>
          <span class="dot" id="status-dot" title="Workspace status"></span>
        </div>
        <button class="kbd-trigger" type="button" onclick="openCommandPalette()" title="Quick jump (Ctrl+K)" aria-label="Open command palette">
          <span>Ctrl K</span>
        </button>
      </div>

      <nav class="sidebar-nav">
        <div class="nav-group-label">Workspace</div>
        <button class="tab active" type="button" data-tab="chat">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
          <span class="nav-label">Today</span>
        </button>
        <button class="tab" type="button" data-tab="approvals" id="tab-approvals">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>
          <span class="nav-label">Approvals</span>
          <span class="nav-badge hidden" id="approvals-badge">0</span>
        </button>
        <button class="tab" type="button" data-tab="jobs">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>
          <span class="nav-label">Jobs &amp; margin</span>
        </button>
        <button class="tab" type="button" data-tab="chief">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          <span class="nav-label">Chief of staff</span>
        </button>
        <button class="tab" type="button" data-tab="knowledge">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
          <span class="nav-label">Company brain</span>
        </button>

        <div class="nav-divider"></div>

        <div class="nav-group-label">Settings</div>
        <button class="tab" type="button" data-tab="connectors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
          <span class="nav-label">Connections</span>
        </button>
        <button class="tab" type="button" data-tab="workflows">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          <span class="nav-label">Playbooks</span>
        </button>
        <button class="tab" type="button" data-tab="governance">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <span class="nav-label">Safety &amp; spend</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <button class="sidebar-footer-btn" type="button" id="btn-theme-toggle" onclick="toggleTheme()">
          <span id="theme-icon-slot" style="display:inline-flex;"></span>
          <span id="theme-label-slot">Dark mode</span>
        </button>
        <button class="sidebar-footer-btn" type="button" id="btn-open-setup" onclick="openSetupWizard(1)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
          <span>Setup wizard</span>
        </button>
        <div id="auth-user-box" class="user-meta hidden"></div>
      </div>
    </aside>

    <div class="main-wrap">
      <main>
        <div id="global-notice" class="notice hidden"></div>
        <div id="app">
          <div class="kpi-strip">
            <div class="kpi-tile"><div class="skeleton-line" style="width:55%;"></div><div class="skeleton-line" style="width:40%;height:22px;margin-bottom:0;"></div></div>
            <div class="kpi-tile"><div class="skeleton-line" style="width:60%;"></div><div class="skeleton-line" style="width:35%;height:22px;margin-bottom:0;"></div></div>
            <div class="kpi-tile"><div class="skeleton-line" style="width:50%;"></div><div class="skeleton-line" style="width:45%;height:22px;margin-bottom:0;"></div></div>
            <div class="kpi-tile"><div class="skeleton-line" style="width:55%;"></div><div class="skeleton-line" style="width:38%;height:22px;margin-bottom:0;"></div></div>
          </div>
          <div class="panel panel-pad">
            <div class="skeleton-line" style="width:30%;height:15px;"></div>
            <div class="skeleton-line" style="width:85%;"></div>
            <div class="skeleton-line" style="width:68%;margin-bottom:0;"></div>
          </div>
        </div>
      </main>
    </div>
  </div>

  <div id="setup-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="First-run setup wizard">
    <div class="modal" id="setup-modal-body"></div>
  </div>

  <div id="cmd-palette" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="Command palette" onclick="if(event.target===this)closeCommandPalette()">
    <div class="cmd-modal">
      <div class="cmd-search-row">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:var(--muted-text);flex-shrink:0;"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input id="cmd-input" type="text" placeholder="Jump to a view or run an action..." autocomplete="off" oninput="renderCommandPaletteList()" onkeydown="onCommandKeyDown(event)" />
        <button class="btn btn-ghost btn-sm" type="button" onclick="closeCommandPalette()">Esc</button>
      </div>
      <div class="cmd-list" id="cmd-list"></div>
    </div>
  </div>

  <script>
    let currentTab = "chat";
    let chatHistory = [];
    let chatMode = "report-only";
    let chatSending = false;
    let latestBrief = "";
    let latestTurnaroundReport = "";
    let newJobPanelOpen = false;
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
      fastModelId: "fast",
      deepModelId: "deep",
      baseUrl: "",
    };
    let architectState = {
      name: "",
      description: "",
      loading: false,
      draft: null,
      error: null,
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
    let cmdPaletteOpen = false;
    let cmdSelectedIdx = 0;

    const PROVIDER_DEFAULTS = {
      litellm: { label: "Managed AI Gateway (LiteLLM)", model: "balanced", fastModel: "fast", deepModel: "deep", needsKey: true, supportsBaseUrl: true, isGateway: true },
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

    const STATUS_LABELS = {
      waiting_approval: "Waiting for approval",
      waiting_schedule: "Scheduled",
      running: "In progress",
      completed: "Completed",
      failed: "Needs attention",
      queued: "Queued",
      cancelled: "Cancelled",
      skipped: "Skipped",
      pending: "Pending",
      allowed: "Approved",
      denied: "Denied",
      confirmed: "Confirmed",
      candidate: "Needs review",
      superseded: "Superseded",
      connected: "Connected",
      restricted: "Restricted",
      policy_deny: "Blocked by policy",
      policy_allow: "Allowed",
      tool_call: "Tool run",
      approval_requested: "Approval requested",
      approval_decided: "Approval decided",
      "job:approval": "Job approval",
    };

    const MODE_LABELS = {
      agent: "Ask",
      plan: "Plan",
      review: "Review",
      "report-only": "Report only",
    };

    const UNIT_LABELS = {
      usd: "USD",
      pct: "%",
      ratio: "x",
      minutes: "min",
      hours: "hrs",
      count: "count",
    };

    const SAAS_STARTER_BASELINE = [
      { metricKey: "mrr_usd", value: 120000, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "net_revenue_retention_pct", value: 104, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "failed_payment_recovery_pct", value: 42, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "monthly_churn_pct", value: 2.8, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "organic_clicks_30d", value: 18500, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "cpa_usd", value: 420, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "ai_ticket_deflection_pct", value: 18, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "cost_per_ticket_usd", value: 14.5, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "first_response_minutes", value: 45, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "prs_merged_per_week", value: 24, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "ci_pass_rate_pct", value: 94, isBaseline: true, notes: "SaaS starter baseline" },
      { metricKey: "hours_saved_30d", value: 40, isBaseline: true, notes: "SaaS starter baseline" },
    ];

    const SVG_ICONS = {
      sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
      moon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
      copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
      download: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
      plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
      refresh: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
      arrowRight: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
      send: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
      check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    };

    function esc(str) {
      return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function formatStatusLabel(status) {
      const raw = String(status || "").trim();
      if (!raw) return "Unknown";
      if (STATUS_LABELS[raw]) return STATUS_LABELS[raw];
      const cleaned = raw.replace(/[:_-]+/g, " ").toLowerCase();
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }

    function formatUsd(amount) {
      const n = Number(amount || 0);
      if (!Number.isFinite(n) || n === 0) return "$0.00";
      const abs = Math.abs(n);
      const digits = abs < 0.01 ? 4 : 2;
      return (n < 0 ? "-$" : "$") + abs.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
    }

    function formatModeLabel(mode) {
      return MODE_LABELS[mode] || formatStatusLabel(mode);
    }

    function formatMetricOptionLabel(kpi) {
      const unitLabel = UNIT_LABELS[kpi.unit] || kpi.unit || "";
      const base = String(kpi.label || kpi.metricKey || "");
      return unitLabel && !base.toLowerCase().includes("(" + unitLabel.toLowerCase() + ")")
        ? base + " (" + unitLabel + ")"
        : base;
    }

    function formatTimestamp(iso) {
      if (!iso) return "";
      const s = String(iso);
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return s;
      return d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }

    function renderInlineMarkdown(raw) {
      const escaped = esc(raw);
      const codeSpans = [];
      const withCodeTokens = escaped.replace(/\`([^\`]+)\`/g, function (_, code) {
        const idx = codeSpans.push("<code>" + code + "</code>") - 1;
        return "@@CODE" + idx + "@@";
      });
      let out = withCodeTokens.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, function (_, label, url) {
        const trimmed = url.trim();
        const safe = /^(https?:\\/\\/|\\/)/i.test(trimmed);
        if (!safe) return label;
        return '<a href="' + trimmed + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
      });
      out = out.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
      out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
      out = out.replace(/(^|[^*])\\*([^*]+)\\*(?!\\*)/g, "$1<em>$2</em>");
      out = out.replace(/@@CODE(\\d+)@@/g, function (_, idx) {
        return codeSpans[Number(idx)] || "";
      });
      return out;
    }

    function isTableSeparator(line) {
      return /^\\s*\\|?(\\s*:?-{3,}:?\\s*\\|)+(\\s*:?-{3,}:?\\s*)?\\|?\\s*$/.test(line);
    }

    function splitTableRow(line) {
      const trimmed = line.trim().replace(/^\\|/, "").replace(/\\|$/, "");
      return trimmed.split("|").map(function (c) { return c.trim(); });
    }

    function renderMarkdown(md) {
      const src = String(md || "").replace(/\\r\\n/g, "\\n");
      if (!src.trim()) return "";
      const lines = src.split("\\n");
      const html = [];
      let i = 0;

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
          i++;
          continue;
        }

        if (/^\`\`\`/.test(trimmed)) {
          const codeLines = [];
          i++;
          while (i < lines.length && !/^\`\`\`/.test(lines[i].trim())) {
            codeLines.push(lines[i]);
            i++;
          }
          if (i < lines.length) i++;
          html.push("<pre><code>" + esc(codeLines.join("\\n")) + "</code></pre>");
          continue;
        }

        if (/^(-{3,}|\\*{3,}|_{3,})$/.test(trimmed)) {
          html.push("<hr />");
          i++;
          continue;
        }

        const headingMatch = trimmed.match(/^(#{1,4})\\s+(.+)$/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          html.push("<h" + level + ">" + renderInlineMarkdown(headingMatch[2]) + "</h" + level + ">");
          i++;
          continue;
        }

        if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
          const headers = splitTableRow(line);
          const sepCells = splitTableRow(lines[i + 1]);
          const aligns = sepCells.map(function (c) {
            if (c.endsWith(":") && !c.startsWith(":")) return "right";
            if (c.startsWith(":") && c.endsWith(":")) return "center";
            return "left";
          });
          i += 2;
          const bodyRows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
            bodyRows.push(splitTableRow(lines[i]));
            i++;
          }
          let tbl = '<div class="table-wrap"><table class="md-table"><thead><tr>';
          headers.forEach(function (h, idx) {
            const align = aligns[idx] ? ' style="text-align:' + aligns[idx] + ';"' : "";
            tbl += "<th" + align + ">" + renderInlineMarkdown(h) + "</th>";
          });
          tbl += "</tr></thead><tbody>";
          bodyRows.forEach(function (row) {
            tbl += "<tr>";
            headers.forEach(function (_, idx) {
              const align = aligns[idx] ? ' style="text-align:' + aligns[idx] + ';"' : "";
              tbl += "<td" + align + ">" + renderInlineMarkdown(row[idx] || "") + "</td>";
            });
            tbl += "</tr>";
          });
          tbl += "</tbody></table></div>";
          html.push(tbl);
          continue;
        }

        if (/^>\\s?/.test(trimmed)) {
          const quoteLines = [];
          while (i < lines.length && /^>\\s?/.test(lines[i].trim())) {
            quoteLines.push(lines[i].trim().replace(/^>\\s?/, ""));
            i++;
          }
          html.push("<blockquote>" + quoteLines.map(renderInlineMarkdown).join("<br />") + "</blockquote>");
          continue;
        }

        if (/^[-*•]\\s+/.test(trimmed)) {
          const items = [];
          while (i < lines.length && /^[-*•]\\s+/.test(lines[i].trim())) {
            items.push("<li>" + renderInlineMarkdown(lines[i].trim().replace(/^[-*•]\\s+/, "")) + "</li>");
            i++;
          }
          html.push("<ul>" + items.join("") + "</ul>");
          continue;
        }

        if (/^\\d+\\.\\s+/.test(trimmed)) {
          const items = [];
          while (i < lines.length && /^\\d+\\.\\s+/.test(lines[i].trim())) {
            items.push("<li>" + renderInlineMarkdown(lines[i].trim().replace(/^\\d+\\.\\s+/, "")) + "</li>");
            i++;
          }
          html.push("<ol>" + items.join("") + "</ol>");
          continue;
        }

        const paraLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^\`\`\`/.test(lines[i].trim()) &&
          !/^(#{1,4})\\s+/.test(lines[i].trim()) &&
          !/^(-{3,}|\\*{3,}|_{3,})$/.test(lines[i].trim()) &&
          !/^>\\s?/.test(lines[i].trim()) &&
          !/^[-*•]\\s+/.test(lines[i].trim()) &&
          !/^\\d+\\.\\s+/.test(lines[i].trim()) &&
          !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
        ) {
          paraLines.push(lines[i].trim());
          i++;
        }
        if (paraLines.length > 0) {
          html.push("<p>" + paraLines.map(renderInlineMarkdown).join("<br />") + "</p>");
        }
      }

      return html.join("");
    }

    function getSavedTheme() {
      try {
        const stored = localStorage.getItem("hooman-theme");
        if (stored === "light" || stored === "dark") return stored;
      } catch {}
      if (typeof window !== "undefined" && window.matchMedia) {
        try {
          return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        } catch {}
      }
      return "light";
    }

    function applyTheme(theme) {
      const next = theme === "dark" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("hooman-theme", next);
      } catch {}
      const iconSlot = document.getElementById("theme-icon-slot");
      const labelSlot = document.getElementById("theme-label-slot");
      const mobileBtn = document.getElementById("mobile-theme-btn");
      if (iconSlot) iconSlot.innerHTML = next === "dark" ? SVG_ICONS.sun : SVG_ICONS.moon;
      if (labelSlot) labelSlot.textContent = next === "dark" ? "Light mode" : "Dark mode";
      if (mobileBtn) mobileBtn.innerHTML = next === "dark" ? SVG_ICONS.sun : SVG_ICONS.moon;
    }

    function toggleTheme() {
      const current = document.documentElement.getAttribute("data-theme") || "light";
      applyTheme(current === "dark" ? "light" : "dark");
    }

    function toggleMobileSidebar(open) {
      const sidebar = document.getElementById("sidebar");
      const backdrop = document.getElementById("sidebar-backdrop");
      if (!sidebar || !backdrop) return;
      sidebar.classList.toggle("open", Boolean(open));
      backdrop.classList.toggle("open", Boolean(open));
    }

    function renderSkeletonView() {
      return \`
        <div class="kpi-strip">
          <div class="kpi-tile"><div class="skeleton-line" style="width:55%;"></div><div class="skeleton-line" style="width:42%;height:22px;margin-bottom:0;"></div></div>
          <div class="kpi-tile"><div class="skeleton-line" style="width:62%;"></div><div class="skeleton-line" style="width:35%;height:22px;margin-bottom:0;"></div></div>
          <div class="kpi-tile"><div class="skeleton-line" style="width:48%;"></div><div class="skeleton-line" style="width:44%;height:22px;margin-bottom:0;"></div></div>
          <div class="kpi-tile"><div class="skeleton-line" style="width:58%;"></div><div class="skeleton-line" style="width:36%;height:22px;margin-bottom:0;"></div></div>
        </div>
        <div class="panel panel-pad">
          <div class="skeleton-line" style="width:28%;height:16px;"></div>
          <div class="skeleton-line" style="width:90%;"></div>
          <div class="skeleton-line" style="width:74%;margin-bottom:0;"></div>
        </div>\`;
    }

    function showNotice(text, type) {
      const el = document.getElementById("global-notice");
      if (!el) return;
      if (!text) {
        el.className = "notice hidden";
        el.innerHTML = "";
        return;
      }
      el.className = "notice " + (type || "info");
      el.innerHTML =
        "<span>" + esc(text) + "</span>" +
        '<button type="button" class="btn btn-ghost btn-sm" onclick="showNotice(\\'\\')">Dismiss</button>';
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

    function downloadMarkdownFile(filename, content) {
      try {
        const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch {}
    }

    async function copyText(text, successMsg) {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showNotice(successMsg || "Copied to clipboard.", "success");
      } catch {
        showNotice("Clipboard unavailable in this browser context.", "info");
      }
    }

    function greetingLabel() {
      const hr = new Date().getHours();
      const base = hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
      return setupState.orgName ? base + ", " + setupState.orgName : base;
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
          '<div class="user-meta-top">' +
          '<span class="user-meta-label" title="' + esc(label) + '">' + esc(label) + "</span>" +
          '<span class="badge">' + esc(formatStatusLabel(authState.user.role)) + "</span>" +
          "</div>" +
          (authState.user.method === "cookie"
            ? '<button type="button" class="btn btn-sm" style="width:100%;" onclick="submitLogout()">Sign out</button>'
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

      const dotClass = setupState.configured ? "dot ok" : "dot warn";
      const dot = document.getElementById("status-dot");
      const mDot = document.getElementById("mobile-status-dot");
      if (dot) dot.className = dotClass;
      if (mDot) mDot.className = dotClass;

      const titleText = setupState.orgName || "Hooman CEO Cockpit";
      const brand = document.getElementById("brand-title");
      const mBrand = document.getElementById("mobile-brand-title");
      if (brand) brand.textContent = titleText;
      if (mBrand) mBrand.textContent = titleText;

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
      if (setupState.baseUrl && !wizardForm.baseUrl) {
        wizardForm.baseUrl = setupState.baseUrl;
      }
      if (!setupState.configured && !wizardDismissed) {
        openSetupWizard(1);
      }
    }

    function openSetupWizard(step) {
      wizardStep = step || 1;
      wizardOpen = true;
      wizardError = "";
      toggleMobileSidebar(false);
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
      const fm = document.getElementById("wiz-fastmodel");
      const dm = document.getElementById("wiz-deepmodel");
      const bu = document.getElementById("wiz-baseurl");
      if (cn) wizardForm.companyName = cn.value;
      if (bd) wizardForm.dailyBudgetUsd = bd.value;
      if (pr) wizardForm.provider = pr.value;
      if (ak) wizardForm.apiKey = ak.value;
      if (md) wizardForm.modelId = md.value;
      if (fm) wizardForm.fastModelId = fm.value;
      if (dm) wizardForm.deepModelId = dm.value;
      if (bu) wizardForm.baseUrl = bu.value;
    }

    function onWizardProviderChange(provider) {
      syncWizardInputs();
      wizardForm.provider = provider;
      const meta = PROVIDER_DEFAULTS[provider];
      if (meta) wizardForm.modelId = meta.model;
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
        ...(meta.isGateway ? {
          fastModelId: wizardForm.fastModelId.trim() || "fast",
          deepModelId: wizardForm.deepModelId.trim() || "deep",
        } : {}),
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
          <div style="font-size:14.5px;font-weight:600;margin-bottom:4px;">Name your company workspace</div>
          <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 14px;">Hooman initializes local governance policies, org directory, and executive playbooks under <code>.hooman/</code>.</p>
          <div class="field">
            <label for="wiz-company">Company name</label>
            <input id="wiz-company" value="\${esc(wizardForm.companyName)}" placeholder="Acme Corp" />
          </div>
          <div class="field">
            <label for="wiz-budget">Daily AI spend guardrail (USD, optional)</label>
            <input id="wiz-budget" type="number" min="1" step="1" value="\${esc(wizardForm.dailyBudgetUsd)}" placeholder="10" />
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" onclick="closeSetupWizard(true)">Dismiss &amp; explore</button>
            <button type="button" class="btn btn-primary" onclick="wizardNextFromStep1()">Continue</button>
          </div>\`;
      } else if (wizardStep === 2) {
        stepHtml = \`
          <div style="font-size:14.5px;font-weight:600;margin-bottom:4px;">Pick AI provider &amp; credentials</div>
          <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 14px;">Saved directly to your local Hooman config. API keys stay on your machine and never appear in status responses.</p>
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
            <label for="wiz-model">\${meta.isGateway ? "Balanced / default model ID" : "Default model ID"}</label>
            <input id="wiz-model" value="\${esc(wizardForm.modelId)}" placeholder="\${esc(meta.model)}" />
          </div>
          \${meta.isGateway ? \`
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label for="wiz-fastmodel">Fast tier model (routing)</label>
              <input id="wiz-fastmodel" value="\${esc(wizardForm.fastModelId)}" placeholder="fast" />
            </div>
            <div class="field">
              <label for="wiz-deepmodel">Deep tier model (routing)</label>
              <input id="wiz-deepmodel" value="\${esc(wizardForm.deepModelId)}" placeholder="deep" />
            </div>
          </div>\` : ""}
          \${meta.supportsBaseUrl ? \`
          <div class="field">
            <label for="wiz-baseurl">\${meta.isGateway ? "Gateway base URL (LiteLLM / OpenAI-compatible)" : "Custom base URL (optional)"}</label>
            <input id="wiz-baseurl" value="\${esc(wizardForm.baseUrl)}" placeholder="\${meta.isGateway ? "http://localhost:4000/v1" : "https://api.example.com/v1"}" />
          </div>\` : ""}
          <div class="modal-footer">
            <button type="button" class="btn" onclick="syncWizardInputs(); openSetupWizard(1)">Back</button>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-ghost" onclick="closeSetupWizard(true)">Dismiss &amp; explore</button>
              <button type="button" class="btn btn-primary" onclick="wizardSaveStep2()">Save &amp; continue</button>
            </div>
          </div>\`;
      } else {
        stepHtml = \`
          <div style="font-size:14.5px;font-weight:600;margin-bottom:4px;">Connect business tools</div>
          <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 14px;">Optional: connect Slack, Google Workspace, GitHub, or CRM tools now, or configure them later under Connections.</p>
          <div class="row-list" style="border:1px solid var(--border);border-radius:6px;max-height:260px;overflow-y:auto;">
            \${wizardConnectors.slice(0, 6).map(c => \`
              <div class="row-item" style="padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;">
                    <span>\${esc(c.name)}</span>
                    <span class="badge \${c.configured ? "connected" : "muted"}">\${c.configured ? "Connected" : "Optional"}</span>
                  </div>
                  <div style="font-size:12px;color:var(--muted-text);margin-top:2px;">\${esc(c.description)}</div>
                </div>
                \${c.fields.length > 0 ? "<button type='button' class='btn btn-sm' onclick='configureConnector(\\"" + esc(c.id) + "\\", true)'>Configure</button>" : ""}
              </div>
            \`).join("") || "<div class='empty-state'>No connectors available.</div>"}
          </div>
          <div class="modal-footer">
            <button type="button" class="btn" onclick="openSetupWizard(2)">Back</button>
            <button type="button" class="btn btn-primary" onclick="closeSetupWizard(true); render();">Finish setup</button>
          </div>\`;
      }

      body.innerHTML = \`
        <div class="modal-header">
          <div class="brand"><span class="dot"></span>First-run setup wizard</div>
          <button type="button" class="btn btn-ghost btn-sm" onclick="closeSetupWizard(true)">Dismiss</button>
        </div>
        <div class="stepper">
          <div class="step-item \${wizardStep === 1 ? "active" : wizardStep > 1 ? "done" : ""}">1. Company</div>
          <div class="step-item \${wizardStep === 2 ? "active" : wizardStep > 2 ? "done" : ""}">2. AI provider</div>
          <div class="step-item \${wizardStep === 3 ? "active" : ""}">3. Connect tools</div>
        </div>
        \${wizardError ? "<div class='notice error'>" + esc(wizardError) + "</div>" : ""}
        \${stepHtml}\`;
    }

    function getCommandItems() {
      return [
        { id: "nav-chat", label: "Go to Today", hint: "Workspace", run: () => switchTab("chat") },
        { id: "nav-approvals", label: "Go to Approvals", hint: "Workspace", run: () => switchTab("approvals") },
        { id: "nav-jobs", label: "Go to Jobs & margin", hint: "Workspace", run: () => switchTab("jobs") },
        { id: "nav-chief", label: "Go to Chief of staff", hint: "Workspace", run: () => switchTab("chief") },
        { id: "nav-knowledge", label: "Go to Company brain", hint: "Workspace", run: () => switchTab("knowledge") },
        { id: "nav-connectors", label: "Go to Connections", hint: "Settings", run: () => switchTab("connectors") },
        { id: "nav-workflows", label: "Go to Playbooks", hint: "Settings", run: () => switchTab("workflows") },
        { id: "nav-governance", label: "Go to Safety & spend", hint: "Settings", run: () => switchTab("governance") },
        { id: "act-brief", label: "Generate morning brief", hint: "Action", run: () => { switchTab("chief"); setTimeout(runBriefNow, 50); } },
        { id: "act-job", label: "Create autonomous job", hint: "Action", run: () => { newJobPanelOpen = true; switchTab("jobs"); } },
        { id: "act-report", label: "Export Board / LP report", hint: "Action", run: () => { switchTab("jobs"); setTimeout(exportTurnaroundReport, 50); } },
        { id: "act-theme", label: "Toggle Light / Dark theme", hint: "Appearance", run: () => toggleTheme() },
        { id: "act-setup", label: "Open setup wizard", hint: "Settings", run: () => openSetupWizard(1) },
      ];
    }

    function openCommandPalette() {
      cmdPaletteOpen = true;
      cmdSelectedIdx = 0;
      const el = document.getElementById("cmd-palette");
      const input = document.getElementById("cmd-input");
      if (el) el.classList.remove("hidden");
      if (input) {
        input.value = "";
        input.focus();
      }
      renderCommandPaletteList();
    }

    function closeCommandPalette() {
      cmdPaletteOpen = false;
      const el = document.getElementById("cmd-palette");
      if (el) el.classList.add("hidden");
    }

    function getFilteredCommands() {
      const q = (document.getElementById("cmd-input")?.value || "").trim().toLowerCase();
      const items = getCommandItems();
      if (!q) return items;
      return items.filter(it => it.label.toLowerCase().includes(q) || it.hint.toLowerCase().includes(q));
    }

    function renderCommandPaletteList() {
      const listEl = document.getElementById("cmd-list");
      if (!listEl) return;
      const items = getFilteredCommands();
      if (cmdSelectedIdx >= items.length) cmdSelectedIdx = 0;
      if (items.length === 0) {
        listEl.innerHTML = '<div class="empty-state" style="padding:18px;">No matching commands.</div>';
        return;
      }
      listEl.innerHTML = items.map((item, idx) =>
        '<button type="button" class="cmd-item' + (idx === cmdSelectedIdx ? " selected" : "") + '" onclick="runCommandByIndex(' + idx + ')">' +
        '<span class="cmd-item-left"><span>' + esc(item.label) + "</span></span>" +
        '<span class="cmd-item-hint">' + esc(item.hint) + "</span>" +
        "</button>"
      ).join("");
    }

    function runCommandByIndex(idx) {
      const items = getFilteredCommands();
      const item = items[idx];
      closeCommandPalette();
      if (item && item.run) item.run();
    }

    function onCommandKeyDown(ev) {
      const items = getFilteredCommands();
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeCommandPalette();
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        cmdSelectedIdx = items.length ? (cmdSelectedIdx + 1) % items.length : 0;
        renderCommandPaletteList();
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        cmdSelectedIdx = items.length ? (cmdSelectedIdx - 1 + items.length) % items.length : 0;
        renderCommandPaletteList();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        runCommandByIndex(cmdSelectedIdx);
      }
    }

    function renderAutomationsGraphPanel(autoData, includeHeader) {
      const gitHooks = autoData?.gitHooks || null;
      const packs = Array.isArray(autoData?.packs) ? autoData.packs : [];
      const proposals = Array.isArray(autoData?.compoundProposals) ? autoData.compoundProposals : [];
      const stalePacks = packs.filter(p => p.status === "update_available");

      const gitClass = !gitHooks?.isGitRepo ? "muted" : gitHooks.allInstalled ? "ok" : "warn";
      const gitText = !gitHooks?.isGitRepo ? "No Git repo" : gitHooks.allInstalled ? "Git hooks active" : "Git hooks missing";
      const packClass = packs.length === 0 ? "muted" : stalePacks.length === 0 ? "ok" : "warn";
      const packText = packs.length === 0 ? "No packs" : stalePacks.length === 0 ? packs.length + " pack(s) current" : stalePacks.length + " pack update(s)";
      const propClass = proposals.length > 0 ? "warn" : "ok";
      const propText = proposals.length > 0 ? proposals.length + " proposal(s) ready" : "No pending proposals";

      const graphNodes = graphPreviewState.result?.nodes || [];
      const graphEdges = graphPreviewState.result?.edges || [];
      const graphRoot = graphPreviewState.result?.root || null;

      return \`
        <div class="panel" id="automations-graph-card">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">\${includeHeader ? "Automations &amp; entity graph" : "Automations &amp; graph health"}</h2>
              <p class="panel-desc">Guardrail hooks, pack freshness, ledger compounding, and cross-tool entity graph lookup</p>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <span class="badge \${gitClass}">\${esc(gitText)}</span>
              <span class="badge \${packClass}">\${esc(packText)}</span>
              <span class="badge \${propClass}">\${esc(propText)}</span>
              \${proposals.length > 0 ? '<button type="button" class="btn btn-sm btn-primary" onclick="queueCompoundProposals()">Queue top proposals</button>' : ""}
            </div>
          </div>
          <div class="panel-pad">
            <div class="toolbar">
              <input id="graph-quick-query" type="text" value="\${esc(graphPreviewState.query)}" placeholder="Inspect entity graph by company, person, ticket, or record ID..." onkeydown="if(event.key==='Enter')inspectEntityGraph()" />
              <button type="button" class="btn btn-primary" onclick="inspectEntityGraph()" \${graphPreviewState.loading ? "disabled" : ""}>\${graphPreviewState.loading ? "Inspecting..." : "Inspect graph"}</button>
            </div>
            \${graphPreviewState.error ? '<div style="margin-top:8px;font-size:12px;color:var(--error-text);">' + esc(graphPreviewState.error) + "</div>" : ""}
            \${graphPreviewState.result ? \`
              <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
                <div style="font-size:12.5px;color:var(--fg-secondary);font-variant-numeric:tabular-nums;">
                  \${graphRoot
                    ? '<strong style="color:var(--fg);">' + esc(graphRoot.title) + "</strong> · " + graphNodes.length + " connected node(s), " + graphEdges.length + " relationship(s)"
                    : "No accessible entity matched that query."}
                </div>
                \${graphNodes.length > 0 ? \`
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
                  \${graphNodes.slice(0, 12).map(n => '<span class="badge">' + esc(formatStatusLabel(n.type)) + ": " + esc(n.title) + "</span>").join("")}
                </div>\` : ""}
              </div>\` : ""}
          </div>
        </div>\`;
    }

    async function refreshApprovalBadge() {
      try {
        const { data } = await api("/api/approvals?status=pending");
        const count = (data.approvals || []).length;
        const badge = document.getElementById("approvals-badge");
        if (badge) {
          badge.textContent = String(count);
          badge.classList.toggle("hidden", count === 0);
        }
      } catch {}
    }

    async function render(showSkeleton) {
      if (authState.authEnabled && !authState.authenticated) {
        renderAuthGate();
        return;
      }
      const root = document.getElementById("app");
      if (showSkeleton && root) {
        root.innerHTML = renderSkeletonView();
      }
      await refreshApprovalBadge();

      if (currentTab === "chat") {
        const [{ data: ov }, { data: apprData }, { data: jobsData }] = await Promise.all([
          api("/api/overview"),
          api("/api/approvals?status=pending").catch(() => ({ ok: false, data: { approvals: [] } })),
          api("/api/jobs").catch(() => ({ ok: false, data: { jobs: [] } })),
        ]);
        const pendingApprovals = apprData?.approvals || [];
        const allJobs = jobsData?.jobs || [];
        const activeJobs = allJobs.filter(j =>
          j.status === "running" || j.status === "queued" || j.status === "waiting_approval" || j.status === "waiting_schedule"
        );
        const spendUsd = Number(ov.todaySpend?.costUsd || 0);
        const budgetCap = Number(setupState.dailyBudgetUsd || 0);
        const spendSub = budgetCap > 0
          ? "$" + spendUsd.toFixed(2) + " of $" + budgetCap.toFixed(2) + " daily cap"
          : "Recorded in spend ledger";

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">\${esc(greetingLabel())}</h1>
              <p class="page-subtitle">Here is your operational pulse across approvals, autonomous jobs, and company memory.</p>
            </div>
            <div class="page-actions">
              <button type="button" class="btn btn-primary" onclick="runBriefNow()">Run morning brief</button>
              <button type="button" class="btn" onclick="switchTab('chief')">Meeting writeback</button>
            </div>
          </div>

          \${!setupState.configured ? \`
          <div class="notice info">
            <span>Workspace setup is incomplete. Connect your AI provider to unlock full executive automation.</span>
            <button type="button" class="btn btn-sm btn-primary" onclick="openSetupWizard(1)">Open setup wizard</button>
          </div>\` : ""}

          <div class="kpi-strip">
            <div class="kpi-tile clickable" onclick="switchTab('governance')">
              <div class="kpi-label"><span>Today's spend</span></div>
              <div class="kpi-value">\${formatUsd(spendUsd)}</div>
              <div class="kpi-meta">\${esc(spendSub)}</div>
            </div>
            <div class="kpi-tile clickable" onclick="switchTab('approvals')">
              <div class="kpi-label"><span>Pending approvals</span></div>
              <div class="kpi-value" style="\${pendingApprovals.length > 0 ? "color:var(--warning-text);" : ""}">\${pendingApprovals.length}</div>
              <div class="kpi-meta">\${pendingApprovals.length > 0 ? "Waiting for your sign-off" : "Inbox clear"}</div>
            </div>
            <div class="kpi-tile clickable" onclick="switchTab('jobs')">
              <div class="kpi-label"><span>Active jobs</span></div>
              <div class="kpi-value">\${activeJobs.length}</div>
              <div class="kpi-meta">\${allJobs.length} total autonomous job(s)</div>
            </div>
            <div class="kpi-tile clickable" onclick="switchTab('knowledge')">
              <div class="kpi-label"><span>Brain records</span></div>
              <div class="kpi-value">\${Number(ov.knowledgeCount || 0)}</div>
              <div class="kpi-meta">\${Number(ov.policyRules || 0)} safety rules active</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Ask your company brain</h2>
                <p class="panel-desc">Grounded in your verified decisions, connected tools, and playbooks</p>
              </div>
              \${chatHistory.length > 0 ? '<button type="button" class="btn btn-ghost btn-sm" onclick="clearChat()">Clear thread</button>' : ""}
            </div>
            <div class="panel-pad">
              \${chatHistory.length > 0 ? \`
              <div class="chat-box" id="chat-log">
                \${chatHistory.map(m => \`
                  <div class="msg \${m.role}">
                    <div class="msg-meta">
                      <span>\${m.role === "user" ? "You" : "Hooman"}</span>
                      <span class="badge">\${esc(formatModeLabel(m.mode || "report-only"))}</span>
                    </div>
                    \${m.role === "assistant"
                      ? '<div class="prose">' + renderMarkdown(m.text) + "</div>"
                      : '<div style="white-space:pre-wrap;">' + esc(m.text) + "</div>"}
                  </div>\`).join("")}
              </div>\` : ""}
              <div class="toolbar">
                <select id="chat-mode" aria-label="Interaction mode" onchange="chatMode = this.value">
                  <option value="agent"\${chatMode === "agent" ? " selected" : ""}>Ask</option>
                  <option value="plan"\${chatMode === "plan" ? " selected" : ""}>Plan</option>
                  <option value="review"\${chatMode === "review" ? " selected" : ""}>Review</option>
                  <option value="report-only"\${chatMode === "report-only" ? " selected" : ""}>Report only</option>
                </select>
                <input id="chat-input" type="text" placeholder="Ask about decisions, follow-ups, KPIs, or policies..." onkeydown="if(event.key==='Enter')sendChat()" \${chatSending ? "disabled" : ""} />
                <button type="button" class="btn btn-primary" onclick="sendChat()" \${chatSending ? "disabled" : ""}>\${SVG_ICONS.send}<span>\${chatSending ? "Thinking..." : "Send"}</span></button>
              </div>
              \${chatHistory.length === 0 ? \`
              <div class="prompt-chips">
                <button type="button" class="prompt-chip" onclick="sendSuggestedPrompt('What needs my attention today?')">What needs my attention today?</button>
                <button type="button" class="prompt-chip" onclick="sendSuggestedPrompt('Summarize recent decisions')">Summarize recent decisions</button>
                <button type="button" class="prompt-chip" onclick="sendSuggestedPrompt('Show margin progress')">Show margin progress</button>
              </div>\` : ""}
            </div>
          </div>

          <div class="two-col">
            <div class="panel" style="margin-bottom:0;">
              <div class="panel-header">
                <h2 class="panel-title">Pending approvals</h2>
                <button type="button" class="btn btn-ghost btn-sm" onclick="switchTab('approvals')">View all \${SVG_ICONS.arrowRight}</button>
              </div>
              <div class="row-list">
                \${pendingApprovals.slice(0, 3).map(a => \`
                  <div class="row-item">
                    <div class="row-head">
                      <div class="row-title-wrap">
                        <span class="row-title">\${esc(a.title)}</span>
                        \${a.toolName ? '<span class="badge">' + esc(formatStatusLabel(a.toolName)) + "</span>" : ""}
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-sm btn-success" onclick="decideApproval('\${esc(a.id)}', 'allow')">Approve</button>
                        <button type="button" class="btn btn-sm btn-error" onclick="decideApproval('\${esc(a.id)}', 'deny')">Deny</button>
                      </div>
                    </div>
                    <p class="row-body">\${esc(a.summary)}</p>
                  </div>\`).join("") || '<div class="empty-state">No approvals waiting. High-risk actions will surface here for 1-click review.</div>'}
              </div>
            </div>

            <div class="panel" style="margin-bottom:0;">
              <div class="panel-header">
                <h2 class="panel-title">Active jobs</h2>
                <button type="button" class="btn btn-ghost btn-sm" onclick="switchTab('jobs')">View all \${SVG_ICONS.arrowRight}</button>
              </div>
              <div class="row-list">
                \${(activeJobs.length > 0 ? activeJobs : allJobs).slice(0, 3).map(j => {
                  const spent = Number(j.spentUsd || 0);
                  const max = Number(j.maxBudgetUsd || 0);
                  const pct = max > 0 ? Math.min(100, Math.round((spent / max) * 100)) : 0;
                  const barCls = pct >= 100 ? "err" : pct >= 75 ? "warn" : "";
                  return \`
                  <div class="row-item">
                    <div class="row-head">
                      <div class="row-title-wrap">
                        <span class="row-title">\${esc(j.title)}</span>
                        <span class="badge \${esc(j.status)}">\${esc(formatStatusLabel(j.status))}</span>
                      </div>
                      <span style="font-size:11.5px;color:var(--muted-text);font-variant-numeric:tabular-nums;">$\${spent.toFixed(2)} / $\${max.toFixed(2)}</span>
                    </div>
                    <div class="progress-track" style="margin-top:8px;">
                      <div class="progress-fill \${barCls}" style="width:\${pct}%;"></div>
                    </div>
                  </div>\`;
                }).join("") || \`
                  <div class="empty-state">
                    No active jobs yet.
                    <div class="empty-state-actions">
                      <button type="button" class="btn btn-sm" onclick="newJobPanelOpen = true; switchTab('jobs')">Create a job</button>
                    </div>
                  </div>\`}
              </div>
            </div>
          </div>\`;
      } else if (currentTab === "approvals") {
        const { data } = await api("/api/approvals");
        const list = data.approvals || [];
        const pending = list.filter(a => a.status === "pending");
        const resolved = list.filter(a => a.status !== "pending");

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Approvals</h1>
              <p class="page-subtitle">Review and sign off on guarded actions before they execute. Approving a paused job step resumes it automatically.</p>
            </div>
            <div class="page-actions">
              <span class="badge \${pending.length > 0 ? "warn" : "ok"}">\${pending.length} pending</span>
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <h2 class="panel-title">Waiting for sign-off</h2>
            </div>
            <div class="row-list">
              \${pending.map(a => \`
                <div class="row-item">
                  <div class="row-head">
                    <div class="row-title-wrap">
                      <span class="badge warn">Pending</span>
                      \${a.toolName ? '<span class="badge">' + esc(formatStatusLabel(a.toolName)) + "</span>" : ""}
                      <span class="row-title">\${esc(a.title)}</span>
                    </div>
                    <div style="display:flex;gap:8px;">
                      <button type="button" class="btn btn-success" onclick="decideApproval('\${esc(a.id)}', 'allow')">\${SVG_ICONS.check}<span>Approve</span></button>
                      <button type="button" class="btn btn-error" onclick="decideApproval('\${esc(a.id)}', 'deny')">Deny</button>
                    </div>
                  </div>
                  <p class="row-body">\${esc(a.summary)}</p>
                  <div class="row-meta">
                    <span>Requested \${esc(formatTimestamp(a.createdAt))}</span>
                    \${a.note ? "<span>Note: " + esc(a.note) + "</span>" : ""}
                  </div>
                </div>\`).join("") || '<div class="empty-state"><div class="empty-state-title">All caught up</div>No items waiting for your sign-off.</div>'}
            </div>
          </div>

          \${resolved.length > 0 ? \`
          <div class="panel">
            <div class="panel-header">
              <h2 class="panel-title">Resolved history</h2>
              <span style="font-size:12px;color:var(--muted-text);font-variant-numeric:tabular-nums;">\${resolved.length} decision(s)</span>
            </div>
            <div class="row-list">
              \${resolved.map(a => \`
                <div class="row-item">
                  <div class="row-head">
                    <div class="row-title-wrap">
                      <span class="badge \${esc(a.status)}">\${esc(formatStatusLabel(a.status))}</span>
                      \${a.toolName ? '<span class="badge">' + esc(formatStatusLabel(a.toolName)) + "</span>" : ""}
                      <span class="row-title">\${esc(a.title)}</span>
                    </div>
                    <span style="font-size:11.5px;color:var(--muted-text);font-variant-numeric:tabular-nums;">\${esc(formatTimestamp(a.createdAt))}</span>
                  </div>
                  <p class="row-body">\${esc(a.summary)}</p>
                  \${a.note ? '<div class="row-meta"><span>Note: ' + esc(a.note) + "</span></div>" : ""}
                </div>\`).join("")}
            </div>
          </div>\` : ""}\`;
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
          : "—";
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
          <div class="page-header">
            <div>
              <h1 class="page-title">Jobs &amp; margin</h1>
              <p class="page-subtitle">Track multi-day autonomous jobs and measure margin impact across all five value-creation levers.</p>
            </div>
            <div class="page-actions">
              <button type="button" class="btn" onclick="tickDueJobs()">\${SVG_ICONS.refresh}<span>Check progress now</span></button>
              <button type="button" class="btn btn-primary" onclick="exportTurnaroundReport()">\${SVG_ICONS.download}<span>Export Board / LP report</span></button>
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Autonomous jobs</h2>
                <p class="panel-desc">Outcome-driven plans with hard spend caps, scheduled waits, and approval checkpoints</p>
              </div>
              <button type="button" class="btn btn-sm \${newJobPanelOpen ? "" : "btn-primary"}" onclick="toggleNewJobPanel()">
                \${newJobPanelOpen ? "Close form" : SVG_ICONS.plus + "<span>New job</span>"}
              </button>
            </div>

            \${newJobPanelOpen ? \`
            <div class="panel-pad" id="new-job-panel" style="background:var(--surface-subtle);border-bottom:1px solid var(--border);">
              <div class="form-row">
                <div class="field" style="margin-bottom:0;">
                  <label for="job-title">Job title</label>
                  <input id="job-title" placeholder="Recover failed Stripe payments" />
                </div>
                <div class="field field-span-2" style="margin-bottom:0;">
                  <label for="job-goal">Outcome goal</label>
                  <input id="job-goal" placeholder="Audit failed invoices, draft dunning outreach, and verify recovery rate..." />
                </div>
                <div class="field" style="margin-bottom:0;">
                  <label for="job-budget">Max budget (USD)</label>
                  <input id="job-budget" type="number" min="0" step="0.5" value="5" />
                </div>
                <div style="display:flex;gap:8px;">
                  <button type="button" class="btn btn-primary" onclick="createNewJob(true)">Create &amp; start</button>
                  <button type="button" class="btn" onclick="createNewJob(false)">Queue</button>
                </div>
              </div>
            </div>\` : ""}

            <div class="row-list">
              \${jobs.map(j => {
                const spent = Number(j.spentUsd || 0);
                const max = Number(j.maxBudgetUsd || 0);
                const budgetPct = max > 0 ? Math.min(100, Math.round((spent / max) * 100)) : 0;
                const budgetCls = budgetPct >= 100 ? "err" : budgetPct >= 75 ? "warn" : "";
                const steps = Array.isArray(j.steps) ? j.steps : [];
                const completedCount = steps.filter(s => s.status === "completed").length;
                const stepPct = steps.length > 0 ? Math.round((completedCount / steps.length) * 100) : 0;
                return \`
                <div class="row-item">
                  <div class="row-head">
                    <div class="row-title-wrap">
                      <span class="badge \${esc(j.status)}">\${esc(formatStatusLabel(j.status))}</span>
                      <span class="row-title">\${esc(j.title)}</span>
                    </div>
                    <div style="font-size:12px;color:var(--muted-text);font-variant-numeric:tabular-nums;">
                      Budget <strong style="color:var(--fg);">$\${spent.toFixed(2)}</strong> / $\${max.toFixed(2)} · <strong style="color:var(--fg);">\${completedCount}/\${steps.length}</strong> steps
                    </div>
                  </div>
                  <p class="row-body">\${esc(j.goal)}</p>
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:10px;">
                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted-text);margin-bottom:4px;font-variant-numeric:tabular-nums;">
                        <span>Budget used</span><span>\${budgetPct}%</span>
                      </div>
                      <div class="progress-track"><div class="progress-fill \${budgetCls}" style="width:\${budgetPct}%;"></div></div>
                    </div>
                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted-text);margin-bottom:4px;font-variant-numeric:tabular-nums;">
                        <span>Step completion</span><span>\${stepPct}%</span>
                      </div>
                      <div class="progress-track"><div class="progress-fill ok" style="width:\${stepPct}%;"></div></div>
                    </div>
                  </div>
                  \${steps.length > 0 ? \`
                  <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">
                    \${steps.map(s => '<span class="badge ' + esc(s.status) + '">' + s.seq + ". " + esc(s.title) + " · " + esc(formatStatusLabel(s.status)) + "</span>").join("")}
                  </div>\` : ""}
                  \${j.lastError ? '<div style="margin-top:8px;font-size:12px;color:var(--error-text);">' + esc(j.lastError) + "</div>" : ""}
                  <div class="row-meta">
                    <span>Updated \${esc(formatTimestamp(j.updatedAt))}</span>
                    \${j.nextRunAt ? "<span>Next run " + esc(formatTimestamp(j.nextRunAt)) + "</span>" : ""}
                  </div>
                </div>\`;
              }).join("") || \`
                <div class="empty-state">
                  <div class="empty-state-title">No autonomous jobs running</div>
                  Create an outcome goal with a hard spend cap to let Hooman execute multi-day work with approval checkpoints.
                  <div class="empty-state-actions">
                    <button type="button" class="btn btn-primary" onclick="toggleNewJobPanel(true)">\${SVG_ICONS.plus}<span>New job</span></button>
                  </div>
                </div>\`}
            </div>
          </div>

          <div class="kpi-strip kpi-strip-3">
            <div class="kpi-tile">
              <div class="kpi-label"><span>AI spend (\${scorecard.periodDays}d)</span></div>
              <div class="kpi-value">$\${Number(roi.aiSpendUsd || 0).toFixed(2)}</div>
              <div class="kpi-meta">Live from execution ledger</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label"><span>Estimated margin impact (\${scorecard.periodDays}d)</span></div>
              <div class="kpi-value" style="color:var(--success-text);">$\${Number(roi.estimatedMarginImpactUsd || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
              <div class="kpi-meta">\${Number(roi.hoursSaved || 0).toFixed(1)} team hrs saved</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label"><span>AI ROI multiple</span></div>
              <div class="kpi-value" style="color:var(--primary-text);">\${esc(roiDisplay)}</div>
              <div class="kpi-meta">\${scorecard.totals.improvedCount} improved · \${scorecard.totals.regressedCount} regressed of \${scorecard.totals.trackedCount} tracked</div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Margin &amp; value-creation scorecard</h2>
                <p class="panel-desc">Baseline vs. current performance across revenue, acquisition, support, engineering, and AI ROI</p>
              </div>
              \${scorecard.totals.trackedCount === 0
                ? '<div style="display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="btn" onclick="loadStarterBaseline()">Load SaaS starter baseline</button></div>'
                : ""}
            </div>

            <div class="panel-pad" style="border-bottom:1px solid var(--border);background:var(--surface-subtle);">
              <div class="form-row">
                <div class="field field-span-2" style="margin-bottom:0;">
                  <label for="kpi-metric-key">Metric</label>
                  <select id="kpi-metric-key">
                    \${standardKpis.map(k => '<option value="' + esc(k.metricKey) + '">' + esc(formatMetricOptionLabel(k)) + "</option>").join("")}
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
                <div style="display:flex;align-items:center;gap:10px;height:32px;">
                  <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--fg-secondary);cursor:pointer;white-space:nowrap;">
                    <input id="kpi-baseline" type="checkbox" style="width:auto;height:auto;" /> Baseline
                  </label>
                  <button type="button" class="btn btn-primary" onclick="recordKpiPoint()">Record KPI</button>
                </div>
              </div>
            </div>

            \${scorecard.totals.trackedCount === 0 ? \`
              <div class="empty-state">
                <div class="empty-state-title">No baseline metrics recorded yet</div>
                Record your first metric above, or load a starter SaaS baseline across all five levers in one click.
                <div class="empty-state-actions">
                  <button type="button" class="btn btn-primary" onclick="loadStarterBaseline()">Load SaaS starter baseline</button>
                </div>
              </div>\` : \`
              <div class="row-list">
                \${(scorecard.levers || []).map(lever => \`
                  <div class="row-item" style="padding:0;">
                    <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 18px 8px;">
                      <strong style="font-size:13px;">\${esc(lever.label)}</strong>
                      <div style="font-size:11.5px;color:var(--muted-text);font-variant-numeric:tabular-nums;">
                        <span class="delta-up">\${lever.improvedCount} improved</span> ·
                        <span class="delta-down">\${lever.regressedCount} regressed</span> ·
                        <span>\${lever.trackedCount} tracked</span>
                      </div>
                    </div>
                    \${lever.metrics.length === 0
                      ? '<div style="padding:0 18px 14px;font-size:12px;color:var(--muted-text);">No metrics recorded in this lever yet.</div>'
                      : \`<div class="table-wrap"><table class="data-table">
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
                              const statusTxt = m.improved ? "Improved" : m.regressed ? "Regressed" : m.delta === 0 ? "Unchanged" : "Baseline set";
                              const badgeCls = m.improved ? "ok" : m.regressed ? "err" : "muted";
                              return "<tr>"
                                + "<td><strong>" + esc(m.label) + "</strong></td>"
                                + "<td class='num'>" + esc(fmtMetricVal(m.baselineValue, m.unit)) + "</td>"
                                + "<td class='num'>" + esc(fmtMetricVal(m.currentValue, m.unit)) + "</td>"
                                + "<td class='num " + cls + "'>" + esc(deltaText) + "</td>"
                                + "<td><span class='badge " + badgeCls + "'>" + esc(statusTxt) + "</span></td>"
                                + "</tr>";
                            }).join("")}
                          </tbody>
                        </table></div>\`}
                  </div>\`).join("")}
              </div>\`}
          </div>

          \${latestTurnaroundReport ? \`
          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Board / LP turnaround report</h2>
                <p class="panel-desc">Formatted executive summary ready for leadership distribution</p>
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-sm" onclick="copyTurnaroundReport()">\${SVG_ICONS.copy}<span>Copy</span></button>
                <button type="button" class="btn btn-sm btn-primary" onclick="downloadTurnaroundReport()">\${SVG_ICONS.download}<span>Download .md</span></button>
              </div>
            </div>
            <div class="panel-pad">
              <div class="prose">\${renderMarkdown(latestTurnaroundReport)}</div>
            </div>
          </div>\` : ""}\`;
      } else if (currentTab === "chief") {
        const digestMd = digestState.markdown || latestBrief || "";
        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Chief of staff</h1>
              <p class="page-subtitle">Generate cited morning briefs, capture meeting decisions into company memory, and distribute digests.</p>
            </div>
            <div class="page-actions">
              <button type="button" class="btn btn-primary" onclick="runBriefNow()">Generate morning brief</button>
            </div>
          </div>

          <div class="two-col">
            <div class="panel" style="margin-bottom:0;">
              <div class="panel-header">
                <div>
                  <h2 class="panel-title">Executive morning brief</h2>
                  <p class="panel-desc">Open follow-ups, confirmed decisions, and daily AI spend</p>
                </div>
                \${latestBrief ? \`
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-sm" onclick="copyText(latestBrief, 'Copied morning brief to clipboard.')">\${SVG_ICONS.copy}<span>Copy</span></button>
                  <button type="button" class="btn btn-sm" onclick="downloadMarkdownFile('morning-brief.md', latestBrief)">\${SVG_ICONS.download}<span>Download .md</span></button>
                </div>\` : ""}
              </div>
              <div class="panel-pad">
                \${latestBrief
                  ? '<div class="prose">' + renderMarkdown(latestBrief) + "</div>"
                  : '<div class="empty-state" style="padding:20px 8px;"><div class="empty-state-title">No brief generated yet</div>Generate a cited executive brief from your workspace memory and active ledger.<div class="empty-state-actions"><button type="button" class="btn btn-primary" onclick="runBriefNow()">Generate morning brief</button></div></div>'}
              </div>
            </div>

            <div class="panel" style="margin-bottom:0;">
              <div class="panel-header">
                <div>
                  <h2 class="panel-title">Meeting notes writeback</h2>
                  <p class="panel-desc">Lines starting with Decision: or Action: are automatically indexed</p>
                </div>
              </div>
              <div class="panel-pad">
                <div class="field">
                  <label for="mtg-title">Meeting title</label>
                  <input id="mtg-title" placeholder="Weekly leadership sync" />
                </div>
                <div class="field">
                  <label for="mtg-notes">Notes or transcript</label>
                  <textarea id="mtg-notes" placeholder="Paste meeting notes or transcript..."></textarea>
                </div>
                <button type="button" class="btn btn-primary" onclick="submitMeeting()">Save &amp; extract knowledge</button>
              </div>
            </div>
          </div>

          <div class="panel" style="margin-top:16px;">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Send digest</h2>
                <p class="panel-desc">Deliver your executive brief or weekly update to Slack, Microsoft Teams, or an email webhook</p>
              </div>
              \${latestBrief ? '<button type="button" class="btn btn-sm" onclick="useLatestBriefInDigest()">Use latest brief</button>' : ""}
            </div>
            <div class="panel-pad">
              \${digestState.status ? '<div class="notice ' + esc(digestState.statusType) + '">' + esc(digestState.status) + "</div>" : ""}
              <div class="form-row" style="margin-bottom:12px;">
                <div class="field" style="margin-bottom:0;">
                  <label for="digest-channel">Channel</label>
                  <select id="digest-channel">
                    <option value="slack"\${digestState.channel === "slack" ? " selected" : ""}>Slack webhook</option>
                    <option value="teams"\${digestState.channel === "teams" ? " selected" : ""}>Microsoft Teams webhook</option>
                    <option value="email"\${digestState.channel === "email" ? " selected" : ""}>Email webhook</option>
                  </select>
                </div>
                <div class="field field-span-2" style="margin-bottom:0;">
                  <label for="digest-webhook">Webhook URL</label>
                  <input id="digest-webhook" value="\${esc(digestState.webhookUrl)}" placeholder="https://hooks.slack.com/services/..." />
                </div>
                <div class="field" style="margin-bottom:0;">
                  <label for="digest-title">Digest title</label>
                  <input id="digest-title" value="\${esc(digestState.title)}" placeholder="Executive Morning Brief" />
                </div>
              </div>
              <div class="field">
                <label for="digest-markdown">Digest content (Markdown)</label>
                <textarea id="digest-markdown" placeholder="Generate a morning brief or enter a Markdown summary...">\${esc(digestMd)}</textarea>
              </div>
              <button type="button" class="btn btn-primary" onclick="sendDigestNow()">\${SVG_ICONS.send}<span>Send digest</span></button>
            </div>
          </div>\`;
      } else if (currentTab === "knowledge") {
        const q = document.getElementById("k-search")?.value || "";
        const [{ data }, autoRes] = await Promise.all([
          api("/api/knowledge" + (q ? "?q=" + encodeURIComponent(q) : "")),
          api("/api/automations/status").catch(() => ({ ok: false, data: {} })),
        ]);
        const records = data.records || [];

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Company brain</h1>
              <p class="page-subtitle">Search verified decisions, explore cross-tool relationships, and correct stale knowledge in one click.</p>
            </div>
            <div class="page-actions" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-primary" onclick="autoIngestContext()">\${SVG_ICONS.refresh}<span>Index company context</span></button>
              <span class="badge">\${records.length} record(s)</span>
            </div>
          </div>

          <div class="panel panel-pad">
            <div class="toolbar">
              <input id="k-search" type="text" placeholder="Search people, projects, companies, or decisions..." value="\${esc(q)}" onkeydown="if(event.key==='Enter')render()" />
              <button type="button" class="btn btn-primary" onclick="render()">Search</button>
            </div>
          </div>

          \${renderAutomationsGraphPanel(autoRes?.data || {}, true)}

          <div class="panel">
            <div class="panel-header">
              <h2 class="panel-title">Decisions &amp; verified records</h2>
            </div>
            <div class="row-list">
              \${records.map(r => \`
                <div class="row-item">
                  <div class="row-head">
                    <div class="row-title-wrap">
                      <span class="badge">\${esc(formatStatusLabel(r.type))}</span>
                      <span class="badge \${esc(r.status)}">\${esc(formatStatusLabel(r.status))}</span>
                      <span class="badge muted">\${esc(formatStatusLabel(r.authority))}</span>
                      \${r.visibility && r.visibility !== "org" ? '<span class="badge ' + esc(r.visibility) + '">' + esc(formatStatusLabel(r.visibility)) + "</span>" : ""}
                      <span class="row-title">\${esc(r.title)}</span>
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn btn-sm btn-warn" onclick="flagWrong('\${esc(r.id)}')">Flag wrong</button>
                      <button type="button" class="btn btn-sm" onclick="confirmFix('\${esc(r.id)}')">Confirm correction</button>
                    </div>
                  </div>
                  <p class="row-body">\${esc(r.compiledTruth)}</p>
                  <div class="row-meta">
                    <span>Source: \${esc(r.source)}</span>
                    <span>Updated \${esc(formatTimestamp(r.updatedAt))}</span>
                  </div>
                </div>\`).join("") || '<div class="empty-state"><div class="empty-state-title">No matching records</div>Save meeting notes in Chief of staff or sync a tool under Connections to populate your company brain.</div>'}
            </div>
          </div>\`;
      } else if (currentTab === "connectors") {
        const [{ data }, { data: syncData }] = await Promise.all([
          api("/api/connectors"),
          api("/api/sync/status"),
        ]);
        const oauthProviders = syncData.providers || [];
        const syncAdapters = syncData.adapters || [];
        const allConnectors = data.connectors || [];
        const hubConnectors = allConnectors.filter(c => c.supportsDynamicOAuth);
        const directConnectors = allConnectors.filter(c => !c.supportsDynamicOAuth);
        const customServers = data.customServers || [];

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Connections</h1>
              <p class="page-subtitle">Connect workspace tools, universal OAuth hubs, or custom MCP servers with scoped permissions and automatic sync.</p>
            </div>
            <div class="page-actions">
              <button type="button" class="btn btn-primary" onclick="runSyncNow()">\${SVG_ICONS.refresh}<span>Sync now</span></button>
            </div>
          </div>

          <div class="section-heading" style="margin-top:0;">
            <span>Universal connector hubs (1,500+ apps via 1-click OAuth)</span>
            <span style="font-size:12px;font-weight:400;color:var(--muted-text);">\${hubConnectors.filter(c => c.configured).length} of \${hubConnectors.length} connected</span>
          </div>
          <div class="grid" style="margin-bottom:18px;">
            \${hubConnectors.map(c => \`
              <div class="panel panel-pad" style="margin-bottom:0;display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                    <span class="badge info">Universal Hub</span>
                    <span class="badge \${c.configured ? "ok" : "muted"}">\${c.configured ? "Connected" : "Ready to connect"}</span>
                  </div>
                  <div style="font-size:13.5px;font-weight:600;margin-bottom:4px;">\${esc(c.name)}</div>
                  <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 8px;">\${esc(c.description)}</p>
                  <div style="font-size:11.5px;color:var(--muted-text);">\${esc(c.setupHint)}</div>
                </div>
                <div>
                  <button type="button" class="btn btn-sm btn-primary" onclick="configureConnector('\${esc(c.id)}')">\${c.configured ? "Update hub key" : "Connect hub"}</button>
                </div>
              </div>\`).join("")}
          </div>

          <div class="section-heading">
            <span>1-click OAuth &amp; background sync</span>
            <span style="font-size:12px;font-weight:400;color:var(--muted-text);">\${oauthProviders.filter(p => p.connected).length} of \${oauthProviders.length} connected</span>
          </div>
          <div class="grid">
            \${oauthProviders.map(p => {
              const matching = syncAdapters.filter(a => a.providerId === p.providerId);
              const latestWatermark = matching
                .map(a => a.watermark)
                .filter(Boolean)
                .sort((a, b) => String(b.lastSyncedAt || b.lastAttemptAt || "").localeCompare(String(a.lastSyncedAt || a.lastAttemptAt || "")))[0];
              const totalSynced = matching.reduce((sum, a) => sum + Number(a.watermark?.itemsSynced || 0), 0);
              const statusClass = p.connected ? (p.expired ? "warn" : "ok") : "muted";
              const statusText = p.connected ? (p.expired ? "Token expired" : "Connected") : (p.configured ? "Ready to connect" : "Needs credentials");
              const syncText = latestWatermark?.lastError
                ? "Sync error"
                : latestWatermark?.lastSyncedAt
                  ? "Last synced " + formatTimestamp(latestWatermark.lastSyncedAt) + " (" + totalSynced + ")"
                  : "Never synced";
              return \`
              <div class="panel panel-pad" style="margin-bottom:0;display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                    <strong style="font-size:13.5px;">\${esc(p.name)}</strong>
                    <span class="badge \${statusClass}">\${esc(statusText)}</span>
                  </div>
                  <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 10px;">\${esc(p.description)}</p>
                  <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:11.5px;color:var(--muted-text);">
                    <span class="badge \${latestWatermark?.lastError ? "err" : latestWatermark?.lastSyncedAt ? "ok" : "muted"}">\${esc(syncText)}</span>
                    \${p.accountLabel ? '<span class="badge">' + esc(p.accountLabel) + "</span>" : ""}
                  </div>
                  \${p.missingEnvVars && p.missingEnvVars.length > 0 ? '<div style="margin-top:8px;font-size:11.5px;color:var(--muted-text);">Set ' + esc(p.missingEnvVars.join(", ")) + "</div>" : ""}
                  \${latestWatermark?.lastError ? '<div style="margin-top:8px;font-size:11.5px;color:var(--error-text);">' + esc(latestWatermark.lastError) + "</div>" : ""}
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  \${p.kind === "oauth2" ? '<button type="button" class="btn btn-sm btn-primary" onclick="startOAuthConnect(\\'' + esc(p.providerId) + '\\')">' + (p.connected ? "Reconnect" : "Connect") + "</button>" : ""}
                  \${p.connected ? '<button type="button" class="btn btn-sm" onclick="runSyncNow(\\'' + esc(p.providerId) + '\\')">Sync now</button>' : ""}
                </div>
              </div>\`;
            }).join("")}
          </div>

          <div class="section-heading">
            <span>Direct business tool connectors (MCP)</span>
          </div>
          <div class="grid">
            \${directConnectors.map(c => \`
              <div class="panel panel-pad" style="margin-bottom:0;display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                    <span class="badge">\${esc(formatStatusLabel(c.category))}</span>
                    <span class="badge \${c.configured ? "ok" : "muted"}">\${c.configured ? "Connected" : "Needs setup"}</span>
                  </div>
                  <div style="font-size:13.5px;font-weight:600;margin-bottom:4px;">\${esc(c.name)}</div>
                  <p style="font-size:12.5px;color:var(--muted-text);margin:0 0 8px;">\${esc(c.description)}</p>
                  <div style="font-size:11.5px;color:var(--muted-text);">\${esc(c.setupHint)}</div>
                </div>
                \${c.fields.length > 0 ? '<div><button type="button" class="btn btn-sm btn-primary" onclick="configureConnector(\\'' + esc(c.id) + '\\')">Configure</button></div>' : ""}
              </div>\`).join("")}
          </div>

          <div class="section-heading">
            <span>Custom remote MCP server</span>
          </div>
          <div class="panel panel-pad">
            <p class="panel-desc" style="margin-top:0;margin-bottom:12px;">Plug in any external remote MCP endpoint (streamable HTTP) without touching config files or a terminal.</p>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;">
              <div class="field" style="margin-bottom:0;">
                <label for="custom-mcp-name">Server slug</label>
                <input id="custom-mcp-name" placeholder="acme-crm" />
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="custom-mcp-url">Remote MCP URL</label>
                <input id="custom-mcp-url" placeholder="https://mcp.example.com/mcp" />
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="custom-mcp-key">API key / bearer token (optional)</label>
                <input id="custom-mcp-key" type="password" placeholder="Optional secret" />
              </div>
              <div class="field" style="margin-bottom:0;">
                <label for="custom-mcp-header">Auth header (optional)</label>
                <input id="custom-mcp-header" placeholder="authorization" value="authorization" />
              </div>
            </div>
            <div style="margin-top:12px;display:flex;align-items:center;gap:8px;">
              <button type="button" class="btn btn-sm btn-primary" onclick="saveCustomMcp()">\${SVG_ICONS.plus}<span>Connect MCP server</span></button>
            </div>
            \${customServers.length > 0 ? \`
              <div class="row-list" style="margin-top:14px;border-top:1px solid var(--border);padding-top:10px;">
                \${customServers.map(s => \`
                  <div class="row-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                    <div>
                      <div style="display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px;">
                        <span>\${esc(s.name)}</span>
                        <span class="badge ok">\${esc(s.type)}</span>
                        \${s.hasAuthHeaders ? '<span class="badge muted">Authenticated</span>' : ""}
                      </div>
                      <div style="font-size:12px;color:var(--muted-text);margin-top:2px;">\${esc(s.url || s.command || "")}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-warn" onclick="removeCustomMcp('\${esc(s.name)}')">Remove</button>
                  </div>\`).join("")}
              </div>\` : ""}
          </div>\`;
      } else if (currentTab === "workflows") {
        const [{ data: wfData }, { data: artData }] = await Promise.all([
          api("/api/workflows"),
          api("/api/artifacts"),
        ]);
        const workflows = wfData.workflows || [];
        const artifacts = artData.artifacts || [];
        const draft = architectState.draft;

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Playbooks</h1>
              <p class="page-subtitle">Build automations from plain English, run repeatable workflows, and review durable reports.</p>
            </div>
          </div>

          <div class="panel panel-pad">
            <div class="panel-header" style="padding:0 0 10px;border-bottom:none;">
              <div>
                <h2 class="panel-title">Build a playbook from plain English</h2>
                <p class="panel-desc">Describe any workflow across finance, ops, support, HR, engineering, or growth — Hooman checks required connectors, adds approval gates before external writes, and generates a dry-run preview.</p>
              </div>
            </div>
            <div class="field">
              <label for="wf-arch-name">Playbook name (optional)</label>
              <input id="wf-arch-name" value="\${esc(architectState.name)}" placeholder="Monday overdue invoice chase" oninput="architectState.name=this.value" />
            </div>
            <div class="field">
              <label for="wf-arch-desc">What should this automation do?</label>
              <textarea id="wf-arch-desc" rows="3" placeholder="Example: Every Monday at 8am, pull overdue invoices from Xero, enrich contacts via Composio, and draft chase emails in Gmail for my approval." oninput="architectState.description=this.value">\${esc(architectState.description)}</textarea>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-primary" onclick="draftPlaybook()" \${architectState.loading ? "disabled" : ""}>\${architectState.loading ? "Generating preview..." : "Preview & dry-run"}</button>
              \${draft ? '<button type="button" class="btn btn-sm" onclick="saveDraftPlaybook()">Save &amp; enable playbook</button>' : ""}
            </div>
            \${architectState.error ? '<div class="notice error" style="margin-top:10px;">' + esc(architectState.error) + "</div>" : ""}
            \${draft ? \`
              <div style="margin-top:14px;border-top:1px solid var(--border);padding-top:12px;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
                  <strong style="font-size:13px;">\${esc(draft.name)}</strong>
                  <span class="badge muted">id: \${esc(draft.id)}</span>
                  \${draft.scheduleLabel ? '<span class="badge info">' + esc(draft.scheduleLabel) + "</span>" : ""}
                  <span class="badge \${draft.requiresApproval ? "warn" : "ok"}">\${draft.requiresApproval ? "Human approval gate included" : "Read-only safe"}</span>
                </div>
                \${draft.connectors && draft.connectors.length > 0 ? \`
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
                    <span style="font-size:12px;color:var(--muted-text);">Connectors:</span>
                    \${draft.connectors.map(c => \`<span class="badge \${c.configured ? "ok" : "err"}">\${esc(c.appLabel)}: \${c.configured ? "Connected (" + esc(c.configuredVia) + ")" : "Missing"}</span>\`).join("")}
                    \${draft.missingConnectors && draft.missingConnectors.length > 0 ? '<button type="button" class="btn btn-sm" onclick="switchTab(\\'connectors\\')">Connect missing tools</button>' : ""}
                  </div>\` : ""}
                <div class="row-list" style="border:1px solid var(--border);border-radius:6px;">
                  \${(draft.dryRunPreview || []).map((st, idx) => \`
                    <div class="row-item" style="padding:8px 10px;">
                      <div style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;">
                        <span>\${idx + 1}. \${esc(st.title)}</span>
                        <span class="badge \${st.risk === "external-write" ? "err" : st.risk === "approval-gate" ? "warn" : "muted"}">\${esc(formatStatusLabel(st.risk))}</span>
                      </div>
                      <div style="font-size:12px;color:var(--muted-text);margin-top:2px;">\${esc(st.summary)}</div>
                    </div>\`).join("")}
                </div>
              </div>\` : ""}
          </div>

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Saved playbooks</h2>
                <p class="panel-desc">Declarative workflows defined in .hooman/workflows/</p>
              </div>
              <span class="badge">\${workflows.length} playbook(s)</span>
            </div>
            <div class="row-list">
              \${workflows.map(w => \`
                <div class="row-item">
                  <div class="row-head">
                    <div>
                      <div class="row-title">\${esc(w.definition.name)}</div>
                      \${w.definition.description ? '<div class="panel-desc" style="margin-top:3px;">' + esc(w.definition.description) + "</div>" : ""}
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" onclick="runWf('\${esc(w.id)}')">Run playbook</button>
                  </div>
                </div>\`).join("") || '<div class="empty-state">No playbooks configured yet. Add YAML or JSON workflows under <code>.hooman/workflows/</code>.</div>'}
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Durable artifacts</h2>
                <p class="panel-desc">Briefings, writebacks, and reports saved to your workspace</p>
              </div>
              <span class="badge">\${artifacts.length} artifact(s)</span>
            </div>
            <div class="row-list">
              \${artifacts.map(a => \`
                <div class="row-item">
                  <div class="row-head" style="margin-bottom:8px;">
                    <div class="row-title-wrap">
                      <span class="badge">\${esc(formatStatusLabel(a.type))}</span>
                      <span class="row-title">\${esc(a.title)}</span>
                    </div>
                    <span style="font-size:11.5px;color:var(--muted-text);font-variant-numeric:tabular-nums;">\${esc(formatTimestamp(a.createdAt))}</span>
                  </div>
                  <div class="prose">\${renderMarkdown(a.preview || "")}</div>
                  <div class="row-meta"><span>\${esc(a.filePath)}</span></div>
                </div>\`).join("") || '<div class="empty-state">No durable artifacts saved yet. Generate a morning brief or save meeting notes to create one.</div>'}
            </div>
          </div>\`;
      } else if (currentTab === "governance") {
        const [{ data: gov }, { data: ov }, autoRes] = await Promise.all([
          api("/api/governance"),
          api("/api/overview"),
          api("/api/automations/status").catch(() => ({ ok: false, data: {} })),
        ]);
        const spendUsd = Number(ov.todaySpend?.costUsd || 0);
        const dailyCap = Number(setupState.dailyBudgetUsd || 10);
        const spendPct = dailyCap > 0 ? Math.min(100, Math.round((spendUsd / dailyCap) * 100)) : 0;
        const spendBarCls = spendPct >= 100 ? "err" : spendPct >= 75 ? "warn" : "";
        const events = ov.recentEvents || [];

        root.innerHTML = \`
          <div class="page-header">
            <div>
              <h1 class="page-title">Safety &amp; spend</h1>
              <p class="page-subtitle">Monitor daily AI spend caps, automation health, policy guardrails, and the audit ledger.</p>
            </div>
          </div>

          <div class="panel panel-pad">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:8px;">
              <div>
                <div style="font-size:13.5px;font-weight:600;">Daily AI spend guardrail</div>
                <div style="font-size:12px;color:var(--muted-text);">Hard budget threshold enforced across autonomous jobs and chat</div>
              </div>
              <div style="font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;">
                \${formatUsd(spendUsd)} <span style="color:var(--muted-text);font-weight:400;">/ \${formatUsd(dailyCap)} (\${spendPct}%)</span>
              </div>
            </div>
            <div class="progress-track">
              <div class="progress-fill \${spendBarCls}" style="width:\${spendPct}%;"></div>
            </div>
          </div>

          <div class="kpi-strip">
            <div class="kpi-tile">
              <div class="kpi-label"><span>Secret scan</span></div>
              <div class="kpi-value">\${gov.policy.secretScan.enabled ? "Enabled" : "Disabled"}</div>
              <div class="kpi-meta">Pre-execution redaction</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label"><span>Deny rules</span></div>
              <div class="kpi-value">\${gov.policy.deny.length}</div>
              <div class="kpi-meta">Hard-blocked actions</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label"><span>Installed packs</span></div>
              <div class="kpi-value">\${gov.packs.length}</div>
              <div class="kpi-meta">Role &amp; policy bundles</div>
            </div>
            <div class="kpi-tile">
              <div class="kpi-label"><span>Loaded profiles</span></div>
              <div class="kpi-value">\${gov.profiles.length}</div>
              <div class="kpi-meta">Active daemon profiles</div>
            </div>
          </div>

          \${renderAutomationsGraphPanel(autoRes?.data || {}, false)}

          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Audit ledger</h2>
                <p class="panel-desc">Recent tool calls, policy checks, and approval decisions</p>
              </div>
              <span class="badge">\${events.length} recent</span>
            </div>
            \${events.length === 0
              ? '<div class="empty-state">No ledger events recorded yet.</div>'
              : \`<div class="table-wrap"><table class="data-table">
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Profile</th>
                      <th>Tool / decision</th>
                      <th class="num">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    \${events.map(e => \`
                      <tr>
                        <td><span class="badge \${e.eventType === "policy_deny" ? "err" : ""}">\${esc(formatStatusLabel(e.eventType))}</span></td>
                        <td><strong>\${esc(e.profileId || "default")}</strong></td>
                        <td style="color:var(--fg-secondary);">\${esc(e.toolName || e.decision || "—")}</td>
                        <td class="num" style="color:var(--muted-text);">\${esc(formatTimestamp(e.timestamp))}</td>
                      </tr>\`).join("")}
                  </tbody>
                </table></div>\`}
            <details class="tech-disclosure">
              <summary>View effective policy configuration (JSON)</summary>
              <pre class="code-dump">\${esc(JSON.stringify(gov.policy, null, 2))}</pre>
            </details>
          </div>\`;
      }
    }

    function switchTab(tab) {
      currentTab = tab;
      showNotice("");
      toggleMobileSidebar(false);
      document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
      render(true);
    }

    function clearChat() {
      chatHistory = [];
      render(false);
    }

    function sendSuggestedPrompt(text) {
      const input = document.getElementById("chat-input");
      if (input) input.value = text;
      sendChat();
    }

    async function sendChat() {
      const input = document.getElementById("chat-input");
      const mode = document.getElementById("chat-mode")?.value || chatMode || "report-only";
      chatMode = mode;
      const message = (input?.value || "").trim();
      if (!message || chatSending) return;
      chatSending = true;
      chatHistory.push({ role: "user", mode, text: message });
      if (input) input.value = "";
      await render(false);
      try {
        const { data: res } = await api("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message, mode }),
        });
        chatHistory.push({ role: "assistant", mode, text: res.reply || res.error || "Done." });
      } finally {
        chatSending = false;
      }
      await render(false);
      const log = document.getElementById("chat-log");
      if (log) log.scrollTop = log.scrollHeight;
    }

    async function runBriefNow() {
      const { ok, data: res } = await api("/api/chief-of-staff/morning-brief", { method: "POST" });
      if (!ok) return;
      latestBrief = res.brief || "";
      if (!digestState.markdown) digestState.markdown = latestBrief;
      if (currentTab === "chat") {
        chatHistory.push({ role: "assistant", mode: "report-only", text: latestBrief });
      }
      showNotice("Morning brief generated.", "success");
      render(false);
    }

    function useLatestBriefInDigest() {
      digestState.markdown = latestBrief;
      digestState.status = null;
      render(false);
    }

    async function sendDigestNow() {
      const channel = document.getElementById("digest-channel")?.value || "slack";
      const webhookUrl = document.getElementById("digest-webhook")?.value?.trim() || "";
      const title = document.getElementById("digest-title")?.value?.trim() || "Executive Morning Brief";
      const markdown = document.getElementById("digest-markdown")?.value?.trim() || "";
      digestState = { ...digestState, channel, webhookUrl, title, markdown, status: null };
      if (!webhookUrl || !markdown) {
        digestState.status = "Webhook URL and digest content are required.";
        digestState.statusType = "error";
        render(false);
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
      render(false);
    }

    async function submitMeeting() {
      const title = document.getElementById("mtg-title")?.value?.trim() || "Meeting Notes";
      const notes = document.getElementById("mtg-notes")?.value?.trim() || "";
      if (!notes) {
        showNotice("Paste meeting notes or a transcript first.", "error");
        return;
      }
      const { ok, data: res } = await api("/api/chief-of-staff/meeting-writeback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, notes, enqueueFollowUps: true }),
      });
      if (ok) {
        showNotice("Saved meeting artifact and extracted " + (res.recordsCreated?.length || 0) + " record(s).", "success");
      }
      render(false);
    }

    async function decideApproval(id, decision) {
      const { ok, data } = await api("/api/approvals/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      if (ok && data.job) {
        showNotice(
          "Approval recorded. Job '" + data.job.title + "' is now " + formatStatusLabel(data.job.status).toLowerCase() + ".",
          data.job.status === "cancelled" || data.job.status === "failed" ? "error" : "success",
        );
      } else if (ok) {
        showNotice(decision === "allow" ? "Approved." : "Denied.", decision === "allow" ? "success" : "info");
      }
      render(false);
    }

    function toggleNewJobPanel(force) {
      newJobPanelOpen = typeof force === "boolean" ? force : !newJobPanelOpen;
      render(false);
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
      newJobPanelOpen = false;
      showNotice(
        "Created job '" + (data.job?.title || title) + "' (" + formatStatusLabel(data.job?.status || "queued") + ").",
        "success",
      );
      render(false);
    }

    async function tickDueJobs() {
      const { ok, data } = await api("/api/jobs/tick", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!ok) {
        showNotice(data.error || "Could not check due job steps.", "error");
        return;
      }
      showNotice("Checked progress across " + Number(data.processed || 0) + " due job(s).", "success");
      render(false);
    }

    async function loadStarterBaseline() {
      const { ok, data } = await api("/api/kpi/record", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ metrics: SAAS_STARTER_BASELINE }),
      });
      if (!ok) {
        showNotice(data.error || "Could not load SaaS starter baseline.", "error");
        return;
      }
      showNotice("Loaded SaaS starter baseline across all five value-creation levers.", "success");
      render(false);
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
      showNotice("Recorded " + (isBaseline ? "baseline " : "") + "KPI measurement (" + value + ").", "success");
      render(false);
    }

    async function exportTurnaroundReport() {
      const { ok, data } = await api("/api/kpi/report");
      if (!ok || !data.markdown) {
        showNotice(data.error || "Could not generate turnaround report.", "error");
        return;
      }
      latestTurnaroundReport = data.markdown;
      downloadMarkdownFile("turnaround-report.md", data.markdown);
      showNotice("Exported Board / LP turnaround report (turnaround-report.md).", "success");
      render(false);
    }

    function downloadTurnaroundReport() {
      if (!latestTurnaroundReport) return;
      downloadMarkdownFile("turnaround-report.md", latestTurnaroundReport);
    }

    async function copyTurnaroundReport() {
      await copyText(latestTurnaroundReport, "Copied Board / LP report to clipboard.");
    }

    async function runWf(name) {
      const { ok, data: res } = await api("/api/workflows/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (ok) {
        showNotice("Playbook " + name + ": " + (res.ok ? "completed" : "needs attention"), res.ok ? "success" : "error");
      }
      render(false);
    }

    async function configureConnector(id, inWizard) {
      const { data } = await api("/api/connectors");
      const conn = (data.connectors || []).find(c => c.id === id);
      if (!conn) return;
      const env = {};
      for (const field of conn.fields) {
        const suffix = field.optional ? " — optional, leave blank for default" : "";
        const val = prompt("Enter " + field.label + " (" + field.key + suffix + "):");
        if (val === null) return;
        if (val.trim()) env[field.key] = val.trim();
      }
      const { ok, data: res } = await api("/api/connectors/configure", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, env }),
      });
      if (!ok) {
        showNotice(res?.error || "Could not save connector.", "error");
        return;
      }
      showNotice("Saved connector " + conn.name + ".", "success");
      if (inWizard) {
        await refreshWizardConnectors();
      } else {
        render(false);
      }
    }

    async function saveCustomMcp() {
      const name = (document.getElementById("custom-mcp-name")?.value || "").trim();
      const url = (document.getElementById("custom-mcp-url")?.value || "").trim();
      const apiKey = (document.getElementById("custom-mcp-key")?.value || "").trim();
      const headerName = (document.getElementById("custom-mcp-header")?.value || "").trim();
      const { ok, data } = await api("/api/connectors/custom", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          url,
          ...(apiKey ? { apiKey } : {}),
          ...(headerName ? { headerName } : {}),
        }),
      });
      if (!ok || !data.ok) {
        showNotice(data?.error || "Could not connect custom MCP server.", "error");
        return;
      }
      showNotice("Connected custom MCP server " + data.server.name + ".", "success");
      render(false);
    }

    async function removeCustomMcp(name) {
      const { ok, data } = await api("/api/connectors/remove", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!ok || !data.ok) {
        showNotice(data?.error || "Could not remove MCP server.", "error");
        return;
      }
      showNotice("Removed MCP server " + name + ".", "info");
      render(false);
    }

    async function autoIngestContext() {
      showNotice("Indexing workspace docs and config into company brain...", "info");
      const { ok, data } = await api("/api/knowledge/auto-ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ includeSync: true }),
      });
      if (!ok || !data.ok) {
        showNotice(data?.error || "Context indexing failed.", "error");
        return;
      }
      const ws = data.workspace || {};
      showNotice(
        "Indexed " + Number(ws.filesScanned || 0) + " workspace file(s) (" + Number(ws.recordsUpserted || 0) + " records).",
        "success",
      );
      render(false);
    }

    async function draftPlaybook() {
      const nameInput = document.getElementById("wf-arch-name");
      const descInput = document.getElementById("wf-arch-desc");
      if (nameInput) architectState.name = nameInput.value;
      if (descInput) architectState.description = descInput.value;
      architectState.loading = true;
      architectState.error = null;
      render(false);
      try {
        const { ok, data } = await api("/api/workflows/draft", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: architectState.name,
            description: architectState.description,
          }),
        });
        if (!ok || !data.ok) {
          architectState.error = data?.error || "Could not generate playbook draft.";
          architectState.draft = null;
        } else {
          architectState.draft = data.draft;
          architectState.error = null;
        }
      } catch (err) {
        architectState.error = err?.message || "Could not generate playbook draft.";
        architectState.draft = null;
      } finally {
        architectState.loading = false;
        render(false);
      }
    }

    async function saveDraftPlaybook() {
      if (!architectState.draft) return;
      const { ok, data } = await api("/api/workflows/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: architectState.draft.id,
          definition: architectState.draft.definition,
        }),
      });
      if (!ok || !data.ok) {
        showNotice(data?.error || "Could not save playbook.", "error");
        return;
      }
      showNotice("Saved playbook " + architectState.draft.name + " to .hooman/workflows/.", "success");
      architectState.draft = null;
      architectState.name = "";
      architectState.description = "";
      render(false);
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
      showNotice("Opened authorization in a new tab. Complete sign-in and refresh.", "info");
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
      render(false);
    }

    async function flagWrong(id) {
      const reason = prompt("What is wrong with this entry?");
      if (!reason) return;
      await api("/api/knowledge/flag", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recordId: id, reason }),
      });
      showNotice("Flagged entry for review.", "info");
      render(false);
    }

    async function confirmFix(id) {
      const correctedTruth = prompt("Enter the verified replacement truth:");
      if (!correctedTruth) return;
      await api("/api/knowledge/correct", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recordId: id, correctedTruth }),
      });
      showNotice("Saved verified correction.", "success");
      render(false);
    }

    async function inspectEntityGraph() {
      const input = document.getElementById("graph-quick-query");
      const q = (input?.value || "").trim();
      graphPreviewState = { query: q, loading: true, result: null, error: null };
      if (!q) {
        graphPreviewState = { query: "", loading: false, result: null, error: "Enter a query or record ID to inspect its graph." };
        render(false);
        return;
      }
      render(false);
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
      render(false);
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
          ? "Queued " + queuedCount + " improvement proposal(s) into Approvals."
          : "All current proposals are already queued or none met the threshold.",
        queuedCount > 0 ? "success" : "info",
      );
      render(false);
    }

    async function bootstrap() {
      applyTheme(getSavedTheme());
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
      await render(false);
    }

    function initCockpit() {
      document.querySelectorAll(".tab").forEach(btn => {
        btn.addEventListener("click", () => switchTab(btn.dataset.tab));
      });
      document.addEventListener("keydown", function (ev) {
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
          ev.preventDefault();
          if (cmdPaletteOpen) closeCommandPalette();
          else openCommandPalette();
        } else if (ev.key === "Escape") {
          if (cmdPaletteOpen) closeCommandPalette();
          else if (wizardOpen) closeSetupWizard(true);
          else toggleMobileSidebar(false);
        }
      });
      bootstrap();
    }

    if (typeof document !== "undefined") {
      initCockpit();
    }
  </script>
</body>
</html>`;
}
