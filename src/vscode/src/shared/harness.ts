/**
 * Shared read-only data model for the VS Code Harness Inspector (`/harness`).
 * Kept JSX-free under `src/shared/` so both the extension host and SolidJS
 * webview import the exact same contract.
 */

export interface HarnessArtifactInfo {
  id: string;
  title: string;
  kind: string;
  date?: string;
  path: string;
  fileName: string;
  preview?: string;
  tags: string[];
}

export interface HarnessKnowledgeFileInfo {
  id: string;
  title: string;
  fileName: string;
  relativePath: string;
  path: string;
  kind: "markdown" | "jsonl" | "note";
  updatedAt?: string;
  preview?: string;
  entryCount?: number;
}

export interface HarnessPolicyRuleInfo {
  tool: string;
  pattern?: string;
  reason?: string;
}

export interface HarnessPolicyInfo {
  exists: boolean;
  path: string;
  parseError?: string;
  deny: HarnessPolicyRuleInfo[];
  requireApproval: HarnessPolicyRuleInfo[];
  secretScan: {
    enabled: boolean;
    blockOnMatch: boolean;
    customPatternCount: number;
  };
}

export interface HarnessHookEntryInfo {
  id?: string;
  matcher?: string;
  command: string;
  timeoutMs?: number;
  maxRetries?: number;
  failClosed?: boolean;
}

export interface HarnessHooksInfo {
  exists: boolean;
  path: string;
  parseError?: string;
  PreToolUse: HarnessHookEntryInfo[];
  PostToolUse: HarnessHookEntryInfo[];
  Stop: HarnessHookEntryInfo[];
  SessionStart: HarnessHookEntryInfo[];
  PreCompact: HarnessHookEntryInfo[];
}

export interface HarnessWorkflowInfo {
  name: string;
  fileName: string;
  path: string;
  description?: string;
  stepCount: number;
  stepTypes: string[];
  parseError?: string;
}

export interface HarnessPackInfo {
  name: string;
  version: string;
  source: string;
  digest?: string;
  installedAt?: string;
  installedFileCount: number;
}

export interface HarnessPacksInfo {
  exists: boolean;
  path: string;
  parseError?: string;
  packs: HarnessPackInfo[];
}

export interface HarnessInspectorStateInfo {
  workspaceRoot: string;
  hoomanDir: string;
  hoomanDirExists: boolean;
  loadedAt: string;
  artifacts: HarnessArtifactInfo[];
  knowledgeFiles: HarnessKnowledgeFileInfo[];
  knowledgeDbExists: boolean;
  policy: HarnessPolicyInfo;
  hooks: HarnessHooksInfo;
  workflows: HarnessWorkflowInfo[];
  packs: HarnessPacksInfo;
}

export type HarnessInspectorAction =
  | { type: "refresh" }
  | { type: "openFile"; path: string }
  | { type: "runInChat"; text: string }
  | { type: "backToChat" };
