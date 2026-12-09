import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { knowledgeDbPath } from "../utils/paths.js";
import {
  KNOWLEDGE_AUTHORITIES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_SCOPES,
  KnowledgeViewerContextSchema,
  RECORD_VISIBILITIES,
  type KnowledgeViewerContext,
} from "./schema.js";
import { KnowledgeStore } from "./store.js";

/**
 * Runs a stdio MCP server exposing Hooman's local hybrid knowledge & decision
 * brain so Cursor, Claude Code, Codex, and Antigravity can share it directly.
 */
export async function startKnowledgeMcpServer(options?: {
  dbPath?: string;
  viewer?: KnowledgeViewerContext;
}): Promise<void> {
  const dbPath = options?.dbPath ?? knowledgeDbPath("project");
  const server = new McpServer({
    name: "hooman-knowledge",
    version: "1.0.0",
  });

  server.registerTool(
    "knowledge_search",
    {
      description:
        "Search the local grounded Hooman knowledge & decision store (people, companies, projects, decisions, follow-ups).",
      inputSchema: {
        query: z.string().min(1),
        types: z.array(z.enum(KNOWLEDGE_ENTITY_TYPES)).optional(),
        entityScope: z.string().optional(),
        limit: z.number().int().min(1).max(25).optional(),
        viewer: KnowledgeViewerContextSchema.optional(),
      },
    },
    async ({ query, types, entityScope, limit, viewer }) => {
      const store = new KnowledgeStore(dbPath);
      try {
        const res = store.search(query, {
          types,
          entityScope,
          limit,
          viewer: options?.viewer ?? viewer,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        };
      } finally {
        store.close();
      }
    },
  );

  server.registerTool(
    "knowledge_get",
    {
      description:
        "Fetch a knowledge entity with its full audit timeline by ID or slug.",
      inputSchema: {
        idOrSlug: z.string().min(1),
        viewer: KnowledgeViewerContextSchema.optional(),
      },
    },
    async ({ idOrSlug, viewer }) => {
      const store = new KnowledgeStore(dbPath);
      try {
        const res = store.getEntityWithTimeline(
          idOrSlug,
          options?.viewer ?? viewer,
        );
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
      } finally {
        store.close();
      }
    },
  );

  server.registerTool(
    "knowledge_upsert",
    {
      description:
        "Create or update a knowledge entity or superseding decision in the Hooman store.",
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
      const store = new KnowledgeStore(dbPath);
      try {
        const saved = store.upsertRecord({ ...input, actor: "mcp" });
        return {
          content: [{ type: "text", text: JSON.stringify(saved, null, 2) }],
        };
      } finally {
        store.close();
      }
    },
  );

  server.registerTool(
    "knowledge_graph",
    {
      description:
        "Traverse the cross-tool knowledge graph around an entity ID, slug, title, or search query up to 3 hops with per-record ACL enforcement.",
      inputSchema: {
        idOrQuery: z.string().min(1),
        depth: z.number().int().min(0).max(3).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        viewer: KnowledgeViewerContextSchema.optional(),
      },
    },
    async ({ idOrQuery, depth, limit, viewer }) => {
      const store = new KnowledgeStore(dbPath);
      try {
        const res = store.getEntityGraph(idOrQuery, {
          depth,
          limit,
          viewer: options?.viewer ?? viewer,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        };
      } finally {
        store.close();
      }
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
