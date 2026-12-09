import {
  createMemo,
  createSignal,
  For,
  Match,
  onMount,
  Show,
  Switch,
} from "solid-js";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  FileCode2,
  FileText,
  Layers,
  Loader2,
  Package,
  Play,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-solid";
import type {
  HarnessArtifactInfo,
  HarnessHookEntryInfo,
  HarnessHooksInfo,
  HarnessInspectorStateInfo,
  HarnessKnowledgeFileInfo,
  HarnessPackInfo,
  HarnessPolicyInfo,
  HarnessPolicyRuleInfo,
  HarnessWorkflowInfo,
} from "../../src/shared/harness";
import { sendHarnessAction, state } from "../store";

type HarnessTab = "artifacts" | "knowledge" | "policy" | "workflows";

const INPUT_CLASS =
  "box-border h-8 min-w-0 flex-1 rounded-md border border-input-border bg-input px-2.5 text-xs leading-none text-input-foreground outline-none focus:border-focus";
const PRIMARY_TOOLBAR_BTN =
  "btn btn-primary box-border h-8 shrink-0 gap-1.5 px-2.5 text-xs";
const COMPACT_ACTION_BTN =
  "btn btn-ghost shrink-0 gap-1 border border-border px-2 py-1 text-[11px]";

function formatShortDate(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const dateOnly = value.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) {
    return dateOnly[1];
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toISOString().slice(0, 10);
}

function artifactKindBadgeClass(kind: string): string {
  switch (kind.toLowerCase()) {
    case "audit":
    case "review":
      return "border-warning/40 bg-warning-bg text-warning";
    case "plan":
    case "design":
      return "border-primary/40 bg-primary/15 text-secondary";
    case "report":
    case "briefing":
    case "meeting":
      return "border-info/40 bg-info/15 text-info";
    default:
      return "border-border bg-panel text-muted";
  }
}

export default function HarnessInspectorView() {
  const [activeTab, setActiveTab] = createSignal<HarnessTab>("artifacts");
  const harness = createMemo(() => state.harnessView);

  onMount(() => {
    if (!state.harnessView && !state.harnessLoading) {
      sendHarnessAction({ type: "refresh" });
    }
  });

  const policyHookCount = createMemo(() => {
    const h = harness();
    if (!h) return 0;
    return (
      h.policy.deny.length +
      h.policy.requireApproval.length +
      h.hooks.PreToolUse.length +
      h.hooks.PostToolUse.length +
      h.hooks.Stop.length +
      h.hooks.SessionStart.length +
      h.hooks.PreCompact.length
    );
  });

  const workflowPackCount = createMemo(() => {
    const h = harness();
    if (!h) return 0;
    return h.workflows.length + h.packs.packs.length;
  });

  const tabs = createMemo<
    Array<{ id: HarnessTab; label: string; count: number }>
  >(() => [
    {
      id: "artifacts",
      label: "Artifacts",
      count: harness()?.artifacts.length ?? 0,
    },
    {
      id: "knowledge",
      label: "Knowledge & decisions",
      count: harness()?.knowledgeFiles.length ?? 0,
    },
    {
      id: "policy",
      label: "Policy & hooks",
      count: policyHookCount(),
    },
    {
      id: "workflows",
      label: "Workflows & packs",
      count: workflowPackCount(),
    },
  ]);

  return (
    <div class="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header class="shrink-0 border-b border-border bg-[var(--vscode-sideBar-background)] px-3 py-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <button
              type="button"
              class="btn btn-ghost h-7 shrink-0 gap-1 border border-border px-2 text-[11px]"
              onClick={() => sendHarnessAction({ type: "backToChat" })}
              title="Return to chat"
            >
              <ArrowLeft size={12} />
              <span>Chat</span>
            </button>
            <div class="flex min-w-0 items-center gap-1.5">
              <Shield size={14} class="shrink-0 text-accent" />
              <span class="truncate text-xs font-semibold text-foreground">
                Harness inspector
              </span>
            </div>
          </div>
          <button
            type="button"
            class="btn btn-ghost h-7 shrink-0 gap-1 border border-border px-2 text-[11px]"
            disabled={state.harnessLoading}
            onClick={() => sendHarnessAction({ type: "refresh" })}
            title="Reload workspace .hooman/ state"
          >
            <RefreshCw
              size={12}
              class={state.harnessLoading ? "animate-spin-slow" : ""}
            />
            <span>Refresh</span>
          </button>
        </div>

        <Show when={harness()}>
          {(data) => (
            <div
              class="mt-1.5 truncate font-mono text-[11px] text-muted"
              title={data().hoomanDir}
            >
              {data().hoomanDir}
            </div>
          )}
        </Show>

        <nav
          class="mt-2 flex flex-wrap gap-1"
          aria-label="Harness inspector sections"
        >
          <For each={tabs()}>
            {(tab) => {
              const selected = () => activeTab() === tab.id;
              return (
                <button
                  type="button"
                  class={`btn gap-1.5 px-2 py-1 text-[11px] ${
                    selected()
                      ? "btn-primary"
                      : "btn-secondary border-border/80"
                  }`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  <span
                    class={`rounded-md px-1 py-0.5 text-[10px] leading-none ${
                      selected()
                        ? "bg-white/20 text-button-foreground"
                        : "bg-panel text-muted"
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            }}
          </For>
        </nav>
      </header>

      <div class="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <Show
          when={harness()}
          fallback={
            <div class="flex items-center justify-center gap-2 py-10 text-xs text-muted">
              <Loader2 size={14} class="animate-spin-slow text-accent" />
              <span>Loading workspace harness…</span>
            </div>
          }
        >
          {(data) => (
            <div class="flex flex-col gap-3">
              <Show when={!data().hoomanDirExists}>
                <div class="rounded-md border border-info/40 bg-info/10 px-3 py-2 text-xs text-muted">
                  No <code class="font-mono text-foreground">.hooman/</code>{" "}
                  directory found in this workspace yet. Artifacts, memory
                  notes, policy rules, hooks, and workflows will appear here
                  once created.
                </div>
              </Show>

              <Switch>
                <Match when={activeTab() === "artifacts"}>
                  <ArtifactsTab artifacts={data().artifacts} />
                </Match>
                <Match when={activeTab() === "knowledge"}>
                  <KnowledgeTab data={data()} />
                </Match>
                <Match when={activeTab() === "policy"}>
                  <PolicyAndHooksTab
                    policy={data().policy}
                    hooks={data().hooks}
                  />
                </Match>
                <Match when={activeTab() === "workflows"}>
                  <WorkflowsAndPacksTab
                    workflows={data().workflows}
                    packs={data().packs}
                  />
                </Match>
              </Switch>
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}

function ArtifactsTab(props: { artifacts: HarnessArtifactInfo[] }) {
  return (
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <FileText size={13} class="text-accent" />
          <span>Workspace artifacts</span>
        </div>
        <span class="text-[11px] text-muted">.hooman/artifacts/</span>
      </div>

      <Show
        when={props.artifacts.length > 0}
        fallback={
          <EmptyCard
            title="No artifacts yet"
            detail="Markdown (.md) and JSON (.json) files saved under .hooman/artifacts/ appear here for 1-click access."
          />
        }
      >
        <div class="flex flex-col gap-2">
          <For each={props.artifacts}>
            {(artifact) => (
              <div class="rounded-md border border-border bg-panel/45 p-2.5">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate text-xs font-medium text-foreground">
                        {artifact.title}
                      </span>
                      <span
                        class={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none ${artifactKindBadgeClass(artifact.kind)}`}
                      >
                        {artifact.kind}
                      </span>
                    </div>
                    <div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                      <span class="truncate font-mono">
                        {artifact.fileName}
                      </span>
                      <Show when={formatShortDate(artifact.date)}>
                        {(date) => <span class="shrink-0">{date()}</span>}
                      </Show>
                    </div>
                  </div>
                  <button
                    type="button"
                    class={COMPACT_ACTION_BTN}
                    onClick={() =>
                      sendHarnessAction({
                        type: "openFile",
                        path: artifact.path,
                      })
                    }
                    title={`Open ${artifact.fileName} in editor`}
                  >
                    <ArrowUpRight size={12} />
                    <span>Open</span>
                  </button>
                </div>

                <Show when={artifact.preview}>
                  <p class="mt-1.5 line-clamp-2 text-[11px] leading-4 text-muted">
                    {artifact.preview}
                  </p>
                </Show>

                <Show when={artifact.tags.length > 0}>
                  <div class="mt-2 flex flex-wrap gap-1">
                    <For each={artifact.tags}>
                      {(tag) => (
                        <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[10px] text-muted">
                          #{tag}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function KnowledgeTab(props: { data: HarnessInspectorStateInfo }) {
  const [query, setQuery] = createSignal("");

  const runKnowledgeSearch = () => {
    const trimmed = query().trim();
    const command = trimmed ? `/knowledge ${trimmed}` : "/knowledge";
    sendHarnessAction({ type: "runInChat", text: command });
  };

  return (
    <div class="flex flex-col gap-3">
      <section class="rounded-md border border-border bg-panel/45 p-2.5">
        <div class="mb-2 flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Search size={13} class="text-accent" />
            <span>Query knowledge in chat</span>
          </div>
          <Show when={props.data.knowledgeDbExists}>
            <span class="rounded-md border border-success/40 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-success">
              Index active
            </span>
          </Show>
        </div>

        <form
          class="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            runKnowledgeSearch();
          }}
        >
          <input
            type="text"
            class={INPUT_CLASS}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            placeholder="Search decisions, people, notes…"
            aria-label="Knowledge search query"
          />
          <button
            type="submit"
            class={PRIMARY_TOOLBAR_BTN}
            title="Send /knowledge search to chat"
          >
            <Search size={12} />
            <span>Search</span>
          </button>
        </form>
      </section>

      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <BookOpen size={13} class="text-accent" />
            <span>Memory & workspace notes</span>
          </div>
          <span class="text-[11px] text-muted">.hooman/memory/</span>
        </div>

        <Show
          when={props.data.knowledgeFiles.length > 0}
          fallback={
            <EmptyCard
              title="No memory notes found"
              detail="Markdown notes and memory logs in .hooman/memory/ appear here. You can still run /knowledge in chat above."
            />
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.data.knowledgeFiles}>
              {(file: HarnessKnowledgeFileInfo) => (
                <div class="rounded-md border border-border bg-panel/45 p-2.5">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="truncate text-xs font-medium text-foreground">
                          {file.title}
                        </span>
                        <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[10px] leading-none text-muted">
                          {file.kind === "jsonl"
                            ? `${file.entryCount ?? 0} entries`
                            : file.kind === "markdown"
                              ? "Markdown"
                              : "Note"}
                        </span>
                      </div>
                      <div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        <span class="truncate font-mono">
                          {file.relativePath}
                        </span>
                        <Show when={formatShortDate(file.updatedAt)}>
                          {(date) => <span class="shrink-0">{date()}</span>}
                        </Show>
                      </div>
                    </div>
                    <button
                      type="button"
                      class={COMPACT_ACTION_BTN}
                      onClick={() =>
                        sendHarnessAction({
                          type: "openFile",
                          path: file.path,
                        })
                      }
                      title={`Open ${file.relativePath} in editor`}
                    >
                      <ArrowUpRight size={12} />
                      <span>Open</span>
                    </button>
                  </div>
                  <Show when={file.preview}>
                    <p class="mt-1.5 line-clamp-2 text-[11px] leading-4 text-muted">
                      {file.preview}
                    </p>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}

function PolicyAndHooksTab(props: {
  policy: HarnessPolicyInfo;
  hooks: HarnessHooksInfo;
}) {
  const hookGroups = createMemo<
    Array<{
      event: string;
      entries: HarnessHookEntryInfo[];
      alwaysShow: boolean;
    }>
  >(() => [
    { event: "PreToolUse", entries: props.hooks.PreToolUse, alwaysShow: true },
    {
      event: "PostToolUse",
      entries: props.hooks.PostToolUse,
      alwaysShow: true,
    },
    { event: "Stop", entries: props.hooks.Stop, alwaysShow: true },
    {
      event: "SessionStart",
      entries: props.hooks.SessionStart,
      alwaysShow: false,
    },
    {
      event: "PreCompact",
      entries: props.hooks.PreCompact,
      alwaysShow: false,
    },
  ]);

  return (
    <div class="flex flex-col gap-3">
      {/* Policy section */}
      <section class="rounded-md border border-border bg-panel/45 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-1.5">
            <ShieldCheck size={14} class="shrink-0 text-accent" />
            <span class="truncate text-xs font-semibold text-foreground">
              Policy rules
            </span>
            <span
              class={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                props.policy.parseError
                  ? "border-error/40 bg-error/10 text-error"
                  : props.policy.exists
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border bg-panel text-muted"
              }`}
            >
              {props.policy.parseError
                ? "Parse error"
                : props.policy.exists
                  ? "Configured"
                  : "Default"}
            </span>
          </div>
          <button
            type="button"
            class={COMPACT_ACTION_BTN}
            disabled={!props.policy.exists}
            onClick={() =>
              sendHarnessAction({ type: "openFile", path: props.policy.path })
            }
            title={
              props.policy.exists
                ? "Open .hooman/policy.json in editor"
                : ".hooman/policy.json not found"
            }
          >
            <FileCode2 size={12} />
            <span>Open file</span>
          </button>
        </div>

        <Show when={props.policy.parseError}>
          {(err) => (
            <div class="mt-2 rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              {err()}
            </div>
          )}
        </Show>

        {/* Secret scan status */}
        <div class="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-md border border-border/80 bg-background/50 px-2.5 py-1.5 text-[11px]">
          <span class="font-medium text-foreground">Secret scan</span>
          <span
            class={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
              props.policy.secretScan.enabled
                ? "border-success/40 bg-success/10 text-success"
                : "border-border bg-panel text-muted"
            }`}
          >
            {props.policy.secretScan.enabled ? "Enabled" : "Disabled"}
          </span>
          <Show when={props.policy.secretScan.enabled}>
            <span
              class={`rounded-md border px-1.5 py-0.5 text-[10px] leading-none ${
                props.policy.secretScan.blockOnMatch
                  ? "border-warning/40 bg-warning-bg text-warning"
                  : "border-info/40 bg-info/15 text-info"
              }`}
            >
              {props.policy.secretScan.blockOnMatch
                ? "Block on match"
                : "Warn only"}
            </span>
          </Show>
          <Show when={props.policy.secretScan.customPatternCount > 0}>
            <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[10px] leading-none text-muted">
              {props.policy.secretScan.customPatternCount} custom{" "}
              {props.policy.secretScan.customPatternCount === 1
                ? "pattern"
                : "patterns"}
            </span>
          </Show>
        </div>

        {/* Deny rules */}
        <div class="mt-3">
          <div class="mb-1.5 flex items-center justify-between text-[11px]">
            <span class="font-medium text-error">Deny rules</span>
            <span class="text-muted">{props.policy.deny.length}</span>
          </div>
          <Show
            when={props.policy.deny.length > 0}
            fallback={
              <div class="text-[11px] text-muted">
                No deny rules configured.
              </div>
            }
          >
            <div class="flex flex-col gap-1.5">
              <For each={props.policy.deny}>
                {(rule) => <PolicyRulePill rule={rule} tone="error" />}
              </For>
            </div>
          </Show>
        </div>

        {/* Require approval rules */}
        <div class="mt-3">
          <div class="mb-1.5 flex items-center justify-between text-[11px]">
            <span class="font-medium text-warning">Require approval</span>
            <span class="text-muted">
              {props.policy.requireApproval.length}
            </span>
          </div>
          <Show
            when={props.policy.requireApproval.length > 0}
            fallback={
              <div class="text-[11px] text-muted">
                No explicit approval rules configured.
              </div>
            }
          >
            <div class="flex flex-col gap-1.5">
              <For each={props.policy.requireApproval}>
                {(rule) => <PolicyRulePill rule={rule} tone="warning" />}
              </For>
            </div>
          </Show>
        </div>
      </section>

      {/* Hooks section */}
      <section class="rounded-md border border-border bg-panel/45 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-1.5">
            <Terminal size={14} class="shrink-0 text-accent" />
            <span class="truncate text-xs font-semibold text-foreground">
              Lifecycle hooks
            </span>
            <span
              class={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                props.hooks.parseError
                  ? "border-error/40 bg-error/10 text-error"
                  : props.hooks.exists
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border bg-panel text-muted"
              }`}
            >
              {props.hooks.parseError
                ? "Parse error"
                : props.hooks.exists
                  ? "Configured"
                  : "None"}
            </span>
          </div>
          <button
            type="button"
            class={COMPACT_ACTION_BTN}
            disabled={!props.hooks.exists}
            onClick={() =>
              sendHarnessAction({ type: "openFile", path: props.hooks.path })
            }
            title={
              props.hooks.exists
                ? "Open .hooman/hooks.json in editor"
                : ".hooman/hooks.json not found"
            }
          >
            <FileCode2 size={12} />
            <span>Open file</span>
          </button>
        </div>

        <Show when={props.hooks.parseError}>
          {(err) => (
            <div class="mt-2 rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              {err()}
            </div>
          )}
        </Show>

        <div class="mt-2.5 flex flex-col gap-2.5">
          <For
            each={hookGroups().filter(
              (group) => group.alwaysShow || group.entries.length > 0,
            )}
          >
            {(group) => (
              <div>
                <div class="mb-1 flex items-center justify-between text-[11px]">
                  <span class="font-mono font-medium text-foreground">
                    {group.event}
                  </span>
                  <span class="text-muted">{group.entries.length}</span>
                </div>
                <Show
                  when={group.entries.length > 0}
                  fallback={
                    <div class="text-[11px] text-muted">
                      No hooks registered.
                    </div>
                  }
                >
                  <div class="flex flex-col gap-1.5">
                    <For each={group.entries}>
                      {(entry) => (
                        <div class="rounded-md border border-border/80 bg-background/50 p-2">
                          <div class="flex flex-wrap items-center gap-1.5">
                            <Show when={entry.id}>
                              {(id) => (
                                <span class="text-[11px] font-medium text-foreground">
                                  {id()}
                                </span>
                              )}
                            </Show>
                            <Show
                              when={
                                group.event === "PreToolUse" ||
                                group.event === "PostToolUse" ||
                                entry.matcher
                              }
                            >
                              <span class="rounded-md border border-secondary/40 bg-secondary/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-secondary">
                                matcher: {entry.matcher ?? "*"}
                              </span>
                            </Show>
                            <Show when={entry.failClosed}>
                              <span class="rounded-md border border-error/40 bg-error/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-error">
                                Fail closed
                              </span>
                            </Show>
                            <Show when={entry.timeoutMs !== undefined}>
                              <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[10px] leading-none text-muted">
                                {Math.round((entry.timeoutMs ?? 0) / 1000)}s
                                timeout
                              </span>
                            </Show>
                            <Show when={entry.maxRetries !== undefined}>
                              <span class="rounded-md border border-info/40 bg-info/15 px-1.5 py-0.5 text-[10px] leading-none text-info">
                                {entry.maxRetries} retries
                              </span>
                            </Show>
                          </div>
                          <div class="mt-1 break-all font-mono text-[11px] text-muted">
                            {entry.command}
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}

function PolicyRulePill(props: {
  rule: HarnessPolicyRuleInfo;
  tone: "error" | "warning";
}) {
  const pillClass = () =>
    props.tone === "error"
      ? "border-error/35 bg-error/10 text-error"
      : "border-warning/35 bg-warning-bg text-warning";

  return (
    <div class="rounded-md border border-border/80 bg-background/50 px-2 py-1.5">
      <div class="flex flex-wrap items-center gap-1.5">
        <span
          class={`rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-none ${pillClass()}`}
        >
          {props.rule.tool}
        </span>
        <Show when={props.rule.pattern}>
          {(pattern) => (
            <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-foreground">
              {pattern()}
            </span>
          )}
        </Show>
      </div>
      <Show when={props.rule.reason}>
        {(reason) => <div class="mt-1 text-[11px] text-muted">{reason()}</div>}
      </Show>
    </div>
  );
}

function WorkflowsAndPacksTab(props: {
  workflows: HarnessWorkflowInfo[];
  packs: HarnessInspectorStateInfo["packs"];
}) {
  return (
    <div class="flex flex-col gap-3">
      {/* Workflows */}
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Layers size={13} class="text-accent" />
            <span>Workflows</span>
          </div>
          <span class="text-[11px] text-muted">.hooman/workflows/</span>
        </div>

        <Show
          when={props.workflows.length > 0}
          fallback={
            <EmptyCard
              title="No workflows found"
              detail="Add YAML workflow definitions under .hooman/workflows/*.yaml to run them in 1 click."
            />
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.workflows}>
              {(workflow) => (
                <div class="rounded-md border border-border bg-panel/45 p-2.5">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="truncate text-xs font-medium text-foreground">
                          {workflow.name}
                        </span>
                        <span class="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[10px] leading-none text-muted">
                          {workflow.stepCount}{" "}
                          {workflow.stepCount === 1 ? "step" : "steps"}
                        </span>
                      </div>
                      <div class="mt-0.5 truncate font-mono text-[11px] text-muted">
                        {workflow.fileName}
                      </div>
                    </div>
                    <div class="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        class="btn btn-primary gap-1 px-2 py-1 text-[11px]"
                        disabled={Boolean(workflow.parseError)}
                        onClick={() =>
                          sendHarnessAction({
                            type: "runInChat",
                            text: `/workflow ${workflow.name}`,
                          })
                        }
                        title={`Run /workflow ${workflow.name} in chat`}
                      >
                        <Play size={11} />
                        <span>Run in chat</span>
                      </button>
                      <button
                        type="button"
                        class={COMPACT_ACTION_BTN}
                        onClick={() =>
                          sendHarnessAction({
                            type: "openFile",
                            path: workflow.path,
                          })
                        }
                        title={`Open ${workflow.fileName} in editor`}
                      >
                        <ArrowUpRight size={12} />
                      </button>
                    </div>
                  </div>

                  <Show when={workflow.description}>
                    {(desc) => (
                      <p class="mt-1.5 text-[11px] leading-4 text-muted">
                        {desc()}
                      </p>
                    )}
                  </Show>

                  <Show when={workflow.parseError}>
                    {(err) => (
                      <div class="mt-1.5 flex items-center gap-1.5 rounded-md border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">
                        <ShieldAlert size={12} class="shrink-0" />
                        <span class="min-w-0 break-words">{err()}</span>
                      </div>
                    )}
                  </Show>

                  <Show when={workflow.stepTypes.length > 0}>
                    <div class="mt-2 flex flex-wrap gap-1">
                      <For each={workflow.stepTypes}>
                        {(stepType) => (
                          <span class="rounded-md border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-[10px] leading-none text-info">
                            {stepType}
                          </span>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      {/* Installed packs */}
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Package size={13} class="text-accent" />
            <span>Installed packs</span>
          </div>
          <button
            type="button"
            class={COMPACT_ACTION_BTN}
            disabled={!props.packs.exists}
            onClick={() =>
              sendHarnessAction({ type: "openFile", path: props.packs.path })
            }
            title={
              props.packs.exists
                ? "Open .hooman/packs.lock.json in editor"
                : ".hooman/packs.lock.json not found"
            }
          >
            <FileCode2 size={11} />
            <span>packs.lock.json</span>
          </button>
        </div>

        <Show when={props.packs.parseError}>
          {(err) => (
            <div class="rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              {err()}
            </div>
          )}
        </Show>

        <Show
          when={props.packs.packs.length > 0}
          fallback={
            <EmptyCard
              title="No packs installed"
              detail="Domain packs recorded in .hooman/packs.lock.json appear here."
            />
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.packs.packs}>
              {(pack: HarnessPackInfo) => (
                <div class="rounded-md border border-border bg-panel/45 p-2.5">
                  <div class="flex flex-wrap items-center justify-between gap-1.5">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span class="truncate text-xs font-medium text-foreground">
                        {pack.name}
                      </span>
                      <span class="rounded-md border border-secondary/40 bg-secondary/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-secondary">
                        v{pack.version}
                      </span>
                    </div>
                    <span class="text-[11px] text-muted">
                      {pack.installedFileCount}{" "}
                      {pack.installedFileCount === 1 ? "file" : "files"}
                    </span>
                  </div>
                  <Show when={pack.source}>
                    <div class="mt-1 truncate font-mono text-[11px] text-muted">
                      {pack.source}
                    </div>
                  </Show>
                  <Show when={formatShortDate(pack.installedAt)}>
                    {(date) => (
                      <div class="mt-0.5 text-[10.5px] text-muted">
                        Installed {date()}
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  );
}

function EmptyCard(props: { title: string; detail: string }) {
  return (
    <div class="rounded-md border border-border/80 bg-panel/30 px-3 py-4 text-center">
      <div class="text-xs font-medium text-foreground">{props.title}</div>
      <p class="mt-1 text-[11px] leading-4 text-muted">{props.detail}</p>
    </div>
  );
}
