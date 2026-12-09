export {
  createConsoleServer,
  type ConsoleServerOptions,
  type DeliverDigestFn,
  type DeliverDigestInput,
  type DeliverDigestResult,
} from "./server.js";
export {
  renderConsoleHtml,
  renderConsoleManifest,
  renderConsoleSvgIcon,
} from "./ui.js";
export {
  ApprovalInbox,
  type ApprovalStatus,
  type ConsoleApprovalItem,
} from "./approval-queue.js";
export {
  getCockpitSetupStatus,
  saveCockpitSetup,
  type CockpitSetupStatus,
  type CockpitSetupStatusOptions,
  type SaveCockpitSetupInput,
  type SaveCockpitSetupResult,
} from "./setup.js";
export {
  createConsoleAuth,
  hasRequiredRole,
  requiredRoleForRequest,
  ROLE_RANK,
  SESSION_COOKIE_NAME,
  type AuthMethod,
  type AuthPrincipal,
  type CockpitRole,
  type ConsoleAuthManager,
  type ConsoleAuthOptions,
  type LoginResult,
} from "./auth.js";
