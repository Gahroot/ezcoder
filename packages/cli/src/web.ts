// Light entry point for apps that only want the web tools: nothing from ui/, ink or React.
export {
  createWebFetchTool,
  MAX_FETCH_LENGTH,
  type GuardUrl,
  type WebFetchToolOptions,
} from "@prestyj/engine/internal/tools/web-fetch.js";
export { createWebSearchTool } from "@prestyj/engine/internal/tools/web-search.js";
export {
  runSideWebSearch,
  runSideWebSearchViaClaudeCode,
  SIDE_SEARCH_MODEL,
  type SideWebSearch,
  type SideSearchRequest,
  type SideSearchResult,
  type SideSearchCredentials,
} from "@prestyj/engine/internal/tools/side-web-search.js";
export type { ClaudeCodeProcess } from "@prestyj/engine/internal/core/claude-code/complete.js";
export type {
  GetNetworkPolicy,
  NetworkPolicy,
} from "@prestyj/engine/internal/core/network-guard.js";
