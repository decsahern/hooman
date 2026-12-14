import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { loadPeopleDirectory, resolveCallerContext } from "../org/directory.js";
import {
  PeopleDirectorySchema,
  type OrgPerson,
  type PeopleDirectory,
} from "../org/schema.js";
import { localOrgPath } from "../utils/paths.js";

export const ORG_ROLES = ["viewer", "operator", "approver", "admin"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const RBAC_ACTIONS = [
  "view_ledger",
  "read_knowledge",
  "invoke_profile",
  "run_workflow",
  "approve_tool",
  "manage_connectors",
  "manage_policy",
  "manage_setup",
] as const;
export type RbacAction = (typeof RBAC_ACTIONS)[number];

export const ROLE_PERMISSIONS: Readonly<
  Record<OrgRole, readonly RbacAction[]>
> = {
  viewer: ["view_ledger", "read_knowledge"],
  operator: ["view_ledger", "read_knowledge", "invoke_profile", "run_workflow"],
  approver: [
    "view_ledger",
    "read_knowledge",
    "invoke_profile",
    "run_workflow",
    "approve_tool",
  ],
  admin: [...RBAC_ACTIONS],
};

const ROLE_PERMISSION_SETS: Readonly<Record<OrgRole, ReadonlySet<RbacAction>>> =
  {
    viewer: new Set(ROLE_PERMISSIONS.viewer),
    operator: new Set(ROLE_PERMISSIONS.operator),
    approver: new Set(ROLE_PERMISSIONS.approver),
    admin: new Set(ROLE_PERMISSIONS.admin),
  };

export function hasPermission(role: OrgRole, action: RbacAction): boolean {
  return ROLE_PERMISSION_SETS[role].has(action);
}

function mapPersonToRole(person: OrgPerson): OrgRole {
  const normalizedRole = person.role.trim().toLowerCase();
  const normalizedScopes = new Set(
    person.scopes.map((scope) => scope.trim().toLowerCase()),
  );

  if (
    normalizedRole === "admin" ||
    normalizedRole === "owner" ||
    normalizedScopes.has("admin")
  ) {
    return "admin";
  }

  if (
    normalizedRole === "approver" ||
    person.canApprove ||
    normalizedScopes.has("approver")
  ) {
    return "approver";
  }

  if (normalizedRole === "operator" || normalizedScopes.has("operator")) {
    return "operator";
  }

  return "viewer";
}

function loadPeopleFromPath(options: { cwd?: string; peoplePath?: string }): {
  exists: boolean;
  directory: PeopleDirectory;
} {
  const explicitPath = options.peoplePath?.trim();
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      return { exists: false, directory: { members: [] } };
    }
    const isDir = statSync(explicitPath).isDirectory();
    if (isDir) {
      const filePath = join(explicitPath, "people.json");
      if (!existsSync(filePath)) {
        return { exists: false, directory: { members: [] } };
      }
      return { exists: true, directory: loadPeopleDirectory(explicitPath) };
    }
    if (basename(explicitPath).toLowerCase() === "people.json") {
      return {
        exists: true,
        directory: loadPeopleDirectory(dirname(explicitPath)),
      };
    }
    try {
      const parsed = PeopleDirectorySchema.safeParse(
        JSON.parse(readFileSync(explicitPath, "utf8")),
      );
      return {
        exists: true,
        directory: parsed.success ? parsed.data : { members: [] },
      };
    } catch {
      return { exists: true, directory: { members: [] } };
    }
  }

  const orgDir = localOrgPath(options.cwd);
  const filePath = join(orgDir, "people.json");
  if (!existsSync(filePath)) {
    return { exists: false, directory: { members: [] } };
  }
  return { exists: true, directory: loadPeopleDirectory(orgDir) };
}

export type ResolveActorRoleOptions = {
  actor?: string;
  cwd?: string;
  peoplePath?: string;
  defaultRole?: OrgRole;
};

/**
 * Resolves an actor's RBAC role from `.hooman/org/people.json`.
 *
 * When a people directory exists, unknown actors default conservatively to
 * `"viewer"`. When no directory exists yet (single-user local workspace),
 * falls back to `defaultRole` (defaulting to `"admin"`).
 */
export function resolveActorRole(options: ResolveActorRoleOptions): OrgRole {
  const { exists, directory } = loadPeopleFromPath(options);
  if (exists) {
    const actor = options.actor?.trim();
    if (actor) {
      const caller = resolveCallerContext(actor, directory);
      if (caller) {
        return mapPersonToRole(caller);
      }
    }
    return "viewer";
  }

  return options.defaultRole ?? "admin";
}

export type AuthorizeActionOptions = {
  actor?: string;
  action: RbacAction;
  cwd?: string;
  peoplePath?: string;
  defaultRole?: OrgRole;
};

export type RbacAuthorizationResult = {
  allowed: boolean;
  actor?: string;
  role: OrgRole;
  action: RbacAction;
  reason?: string;
};

export function authorizeAction(
  options: AuthorizeActionOptions,
): RbacAuthorizationResult {
  const actor = options.actor?.trim() || undefined;
  const role = resolveActorRole({
    actor,
    cwd: options.cwd,
    peoplePath: options.peoplePath,
    defaultRole: options.defaultRole,
  });
  const allowed = hasPermission(role, options.action);

  if (allowed) {
    return {
      allowed: true,
      ...(actor ? { actor } : {}),
      role,
      action: options.action,
    };
  }

  return {
    allowed: false,
    ...(actor ? { actor } : {}),
    role,
    action: options.action,
    reason: `Actor "${actor ?? "anonymous"}" with role "${role}" is not permitted to perform "${options.action}".`,
  };
}
