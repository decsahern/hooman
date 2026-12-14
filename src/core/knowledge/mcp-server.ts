import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { knowledgeDbPath } from "../utils/paths.js";
import {
  KNOWLEDGE_AUTHORITIES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_SCOPES,
  RECORD_VISIBILITIES,
  type KnowledgeViewerContext,
} from "./schema.js";
import { KnowledgeStore, resolveTrustedViewerContext } from "./store.js";

export type KnowledgeMcpServerOptions = {
  dbPath?: string;
  viewer?: KnowledgeViewerContext;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
};

/**
 * Constructs a configured `McpServer` exposing Hooman's local hybrid knowledge
 * & decision store with fail-closed per-record ACLs and MCP read-only annotations.
 * Viewer identity is resolved strictly from trusted server context (`options.viewer`
 * or trusted host `HOOMAN_VIEWER_*` environment variables), never from tool inputs.
 */
export function createKnowledgeMcpServer(options?: KnowledgeMcpServerOptions): {
  server: McpServer;
  close: () => void;
} {
  const dbPath = options?.dbPath ?? knowledgeDbPath("project", options?.cwd);
  const resolveViewer = () => resolveTrustedViewerContext(options);

  let sharedStore: KnowledgeStore | null = null;
  const getStore = (): KnowledgeStore => {
    if (!sharedStore) {
      sharedStore = new KnowledgeStore(dbPath);
    }
    return sharedStore;
  };
  const close = (): void => {
    if (sharedStore) {
      const active = sharedStore;
      sharedStore = null;
      try {
        active.close();
      } catch {
        // ignore
      }
    }
  };

  const server = new McpServer({
    name: "hooman-knowledge",
    version: "1.0.0",
  });

  server.registerTool(
    "knowledge_search",
    {
      description:
        "Search the local grounded Hooman knowledge & decision store (people, companies, projects, decisions, follow-ups).",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
      inputSchema: {
        query: z.string().min(1),
        types: z.array(z.enum(KNOWLEDGE_ENTITY_TYPES)).optional(),
        entityScope: z.string().optional(),
        limit: z.number().int().min(1).max(25).optional(),
      },
    },
    async ({ query, types, entityScope, limit }) => {
      const res = getStore().search(query, {
        types,
        entityScope,
        limit,
        viewer: resolveViewer(),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  );

  server.registerTool(
    "knowledge_get",
    {
      description:
        "Fetch a knowledge entity with its full audit timeline by ID or slug.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
      inputSchema: {
        idOrSlug: z.string().min(1),
      },
    },
    async ({ idOrSlug }) => {
      const res = getStore().getEntityWithTimeline(idOrSlug, resolveViewer());
      return {
        content: [
          {
            type: "text",
            text: res
              ? JSON.stringify(res, null, 2)
              : `Record '${idOrSlug}' not found.`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "knowledge_graph",
    {
      description:
        "Traverse the cross-tool knowledge graph around an entity ID, slug, title, or search query up to 3 hops with per-record ACL enforcement.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
      inputSchema: {
        idOrQuery: z.string().min(1),
        depth: z.number().int().min(0).max(3).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async ({ idOrQuery, depth, limit }) => {
      const res = getStore().getEntityGraph(idOrQuery, {
        depth,
        limit,
        viewer: resolveViewer(),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  );

  server.registerTool(
    "knowledge_upsert",
    {
      description:
        "Create or update a knowledge entity or superseding decision in the Hooman store.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
      inputSchema: {
        scope: z.enum(KNOWLEDGE_SCOPES).optional(),
        type: z.enum(KNOWLEDGE_ENTITY_TYPES),
        slug: z.string().optional(),
        title: z.string().min(1),
        compiledTruth: z.string().min(1),
        authority: z.enum(KNOWLEDGE_AUTHORITIES).optional(),
        supersedesId: z.string().optional(),
        entityScope: z.string().optional(),
        source: z.string().optional(),
        tags: z.array(z.string()).optional(),
        visibility: z.enum(RECORD_VISIBILITIES).optional(),
        allowedRoles: z.array(z.string().trim().min(1)).optional(),
        allowedActors: z.array(z.string().trim().min(1)).optional(),
        sourceAcl: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async (input) => {
      const viewer = resolveViewer();
      const saved = getStore().upsertRecord(
        { ...input, actor: viewer?.actor ?? "mcp" },
        { viewer, enforceAcl: true },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(saved, null, 2) }],
      };
    },
  );

  server.registerTool(
    "knowledge_correct",
    {
      description:
        "Flag a knowledge record as wrong or confirm an authoritative correction that supersedes the prior record.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
      inputSchema: {
        action: z.enum(["flag_wrong", "confirm_correction"]),
        recordId: z.string().min(1),
        reasonOrTruth: z.string().min(1),
        authority: z.enum(KNOWLEDGE_AUTHORITIES).optional(),
      },
    },
    async ({ action, recordId, reasonOrTruth, authority }) => {
      const viewer = resolveViewer();
      const actor = viewer?.actor ?? "mcp";
      if (action === "flag_wrong") {
        const flagged = getStore().flagWrong(recordId, actor, reasonOrTruth, {
          viewer,
          enforceAcl: true,
        });
        return {
          content: [
            {
              type: "text",
              text: flagged
                ? JSON.stringify(flagged, null, 2)
                : `Record '${recordId}' not found or access denied.`,
            },
          ],
        };
      }
      const corrected = getStore().confirmCorrection({
        recordId,
        correctedTruth: reasonOrTruth,
        actor,
        ...(authority ? { authority } : {}),
        viewer,
        enforceAcl: true,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(corrected, null, 2) }],
      };
    },
  );

  server.server.onclose = () => {
    close();
  };

  return { server, close };
}

/**
 * Runs a stdio MCP server exposing Hooman's local hybrid knowledge & decision
 * brain so Cursor, Claude Code, Codex, and Antigravity can share it directly.
 */
export async function startKnowledgeMcpServer(
  options?: KnowledgeMcpServerOptions,
): Promise<void> {
  const { server, close } = createKnowledgeMcpServer(options);
  process.once("exit", close);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
