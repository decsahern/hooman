import { createMemo, For, Show } from "solid-js";
import { MessageCircleQuestion, ShieldAlert, ShieldCheck } from "lucide-solid";
import type { TranscriptItem } from "../store";
import { respondToPermission } from "../store";

type RiskTier = "standard" | "elevated" | "high";

interface RiskPresentation {
  tier: RiskTier;
  label: string;
  reason: string;
  cardClass: string;
  badgeClass: string;
  iconClass: string;
}

const HIGH_RISK_TITLE_PATTERN =
  /\b(?:delete|destroy|drop|purge|wipe|revoke|force[_-]?push|remove|unlink|reset|format|kill|pkill|sudo)\b/i;

const HIGH_RISK_COMMAND_PATTERN =
  /(?:\b(?:rm|rmdir|sudo|mkfs|chmod|chown|kill|killall|pkill|shutdown|reboot)\b|\bdd\s+if=|\bgit\s+(?:push\b[^\n]*(?:--force|-f\b)|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)\b|\b(?:drop\s+(?:table|database|schema|index)|truncate\s+table|delete\s+from)\b|\b(?:curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh)\b)/i;

const ELEVATED_TOOL_PATTERN =
  /(?:\bmcp[:_/]|\bmcp\b|\b(?:shell|bash|sh|zsh|powershell|pwsh|cmd|terminal|exec|execute|run_command|write|edit|patch|create|modify|move|rename|install|uninstall|publish|deploy|push|commit|send|browser|fetch)\b)/i;

function classifyPermissionRisk(
  title: string,
  detail?: string,
  toolKind?: string,
): RiskPresentation {
  const normalizedKind = toolKind?.toLowerCase();
  const combined = `${title}\n${detail ?? ""}`;

  if (
    normalizedKind === "delete" ||
    HIGH_RISK_TITLE_PATTERN.test(title) ||
    HIGH_RISK_COMMAND_PATTERN.test(combined)
  ) {
    return {
      tier: "high",
      label: "High risk",
      reason: "Destructive command, privileged action, or delete operation",
      cardClass:
        "self-stretch rounded-md border border-error/50 bg-error/10 px-3 py-2.5",
      badgeClass: "border-error/45 bg-error/15 text-error",
      iconClass: "text-error",
    };
  }

  if (
    normalizedKind === "execute" ||
    normalizedKind === "edit" ||
    normalizedKind === "move" ||
    normalizedKind === "fetch" ||
    ELEVATED_TOOL_PATTERN.test(title) ||
    /\bmcp[:_/]/i.test(combined)
  ) {
    return {
      tier: "elevated",
      label: "Elevated",
      reason: "Shell execution, external MCP tool, or mutating action",
      cardClass:
        "self-stretch rounded-md border border-warning/50 bg-warning-bg px-3 py-2.5",
      badgeClass: "border-warning/40 bg-warning-bg text-warning",
      iconClass: "text-warning",
    };
  }

  return {
    tier: "standard",
    label: "Standard",
    reason: "Standard tool approval",
    cardClass:
      "self-stretch rounded-md border border-info/40 bg-info/10 px-3 py-2.5",
    badgeClass: "border-info/40 bg-info/15 text-info",
    iconClass: "text-info",
  };
}

export default function PermissionCard(props: {
  item: Extract<TranscriptItem, { kind: "permission" }>;
}) {
  const isQuestion = () => props.item.question === true;
  const risk = createMemo(() =>
    classifyPermissionRisk(
      props.item.title,
      props.item.detail,
      props.item.toolKind,
    ),
  );

  return (
    <Show
      when={!props.item.resolvedNote}
      fallback={
        <div class="self-center text-[11.5px] text-muted">
          {props.item.resolvedNote}
        </div>
      }
    >
      <div
        class={
          isQuestion()
            ? "self-stretch rounded-md border border-focus/50 bg-focus/10 px-3 py-2.5"
            : risk().cardClass
        }
      >
        <div class="flex items-start justify-between gap-2">
          <div class="flex min-w-0 items-center gap-1.5 font-medium">
            <Show
              when={isQuestion()}
              fallback={
                <Show
                  when={risk().tier === "standard"}
                  fallback={
                    <ShieldAlert
                      size={14}
                      class={`shrink-0 ${risk().iconClass}`}
                    />
                  }
                >
                  <ShieldCheck
                    size={14}
                    class={`shrink-0 ${risk().iconClass}`}
                  />
                </Show>
              }
            >
              <MessageCircleQuestion size={14} class="shrink-0 text-focus" />
            </Show>
            <span class="min-w-0 break-words">{props.item.title}</span>
          </div>
          <Show when={!isQuestion()}>
            <span
              class={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none ${risk().badgeClass}`}
              title={risk().reason}
            >
              {risk().label}
            </span>
          </Show>
        </div>
        <Show when={props.item.detail}>
          <div class="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap text-[12px] text-muted scroll-thin">
            {props.item.detail}
          </div>
        </Show>
        <div
          class={
            isQuestion()
              ? "mt-2 flex flex-col items-stretch gap-1.5"
              : "mt-2 flex flex-wrap gap-1.5"
          }
        >
          <For each={props.item.options}>
            {(option) => (
              <button
                type="button"
                class={`${
                  option.kind?.startsWith("allow")
                    ? "btn btn-primary"
                    : "btn btn-secondary"
                }${isQuestion() ? " justify-start text-left" : ""}`}
                onClick={() =>
                  respondToPermission(
                    props.item.id,
                    option.optionId,
                    option.name,
                  )
                }
              >
                {option.name}
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
