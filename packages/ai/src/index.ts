// Core entry point
export { stream, localWireModelId } from "./stream.js";
export { LOCAL_NO_API_KEY, localBearerKey } from "./local-api-key.js";
export {
  FAST_MODE_SUFFIX,
  describeFastModeRejection,
  parseFastModeRejection,
  resolveFastModeModel,
} from "./fast-mode.js";
export type { FastModeRejection, FastModeResolution } from "./fast-mode.js";

// Embeddings + reranking (resolved through the same provider registry)
export { embed, rerank } from "./embed.js";
export type {
  EmbedInputType,
  EmbedOptions,
  EmbedResult,
  EmbedUsage,
  RerankOptions,
  RerankResponse,
  RerankResult,
  RerankUsage,
  ProviderEmbedFn,
  ProviderEmbedRequest,
  ProviderEmbedResponse,
  ProviderRerankFn,
  ProviderRerankRequest,
  ProviderRerankResponse,
} from "./embed-types.js";

// Provider registry
export { providerRegistry } from "./provider-registry.js";
export {
  preconnectProvider,
  preconnectOrigin,
  PRECONNECT_INTERVAL_MS,
  type PreconnectOptions,
} from "./utils/preconnect.js";
export type { ProviderStreamFn, ProviderEntry, ProviderCapability } from "./provider-registry.js";

// Types
export type {
  Provider,
  ThinkingLevel,
  CacheRetention,
  TextContent,
  ThinkingContent,
  ImageContent,
  VideoContent,
  ToolCall,
  ToolResult,
  ToolResultContent,
  ServerToolCall,
  ServerToolResult,
  ServerToolDefinition,
  RawContent,
  ContentPart,
  MessageProvenanceSource,
  MessageProvenanceKind,
  MessageProvenanceVisibility,
  MessageProvenance,
  SystemMessage,
  UserMessage,
  AssistantMessage,
  ToolResultMessage,
  Message,
  Tool,
  ToolChoice,
  TextDeltaEvent,
  ThinkingDeltaEvent,
  ToolCallDeltaEvent,
  ToolCallDoneEvent,
  ServerToolCallEvent,
  ServerToolResultEvent,
  DoneEvent,
  ErrorEvent,
  StreamEvent,
  StopReason,
  StreamResponse,
  Usage,
  StreamOptions,
  PreparedContext,
  ProviderOptions,
  OpenRouterProviderPreferences,
} from "./types.js";

// Classes
export { StreamResult, EventStream } from "./utils/event-stream.js";
export {
  EZCoderAIError,
  ProviderError,
  ResponseStalledError,
  formatError,
  formatErrorForDisplay,
  isUsageLimitError,
  isHardBillingMessage,
} from "./errors.js";
export type { ErrorSource, FormattedError } from "./errors.js";
export { formatChatError } from "./chat-error.js";
export type { ChatErrorReason, FormattedChatError } from "./chat-error.js";
export { classifyProviderError } from "./error-classification.js";
export { REDACTION_MARKER, environmentSecrets, redactText, redactValue } from "./redaction.js";
export type { RedactionOptions } from "./redaction.js";

// UTF-16 well-formedness: providers reject request bodies holding lone surrogates.
export {
  hasLoneSurrogate,
  sanitizeMessagesForWire,
  sliceHead,
  sliceTail,
  toWellFormedText,
} from "./utils/well-formed.js";

// Provider-level diagnostics (raw SSE event types, etc.)
export { setProviderDiagnostic } from "./utils/diag.js";
export type { ProviderDiagnosticFn } from "./utils/diag.js";

// Tool schema serialization — the exact encoding every provider request uses
// (rawInputSchema passthrough for MCP tools, zodToJsonSchema otherwise).
export { resolveToolSchema } from "./utils/zod-to-json-schema.js";

// Provider request transforms (exposed for request-building + verification)
export {
  clampProviderContextImages,
  dropInvalidToolCalls,
  isValidToolCallName,
  toolCallNameRuleFor,
  TOOL_CALL_NAME_RULES,
  toAnthropicMessages,
  toOpenAIMessages,
} from "./providers/transform.js";
export type { ToolCallNameRule } from "./providers/transform.js";
export { continuesTurn, opensTurn } from "./utils/turn-continuation.js";

// Google Antigravity route for Gemini (sign-in backed by a Google AI plan)
export {
  ANTIGRAVITY_BASE_URL,
  ANTIGRAVITY_DEFAULT_VERSION,
  ANTIGRAVITY_WIRE_MODELS,
  antigravityCatalogueHas,
  antigravityThinkingInModelId,
  antigravityUserAgent,
  antigravityVersion,
  antigravityWireModel,
} from "./providers/antigravity.js";

// Codex model family served with the Responses-Lite request shape (GPT-6 /
// gpt-5.6: reasoning floor, low verbosity)
export { CODEX_CLIENT_VERSION, usesResponsesLite } from "./providers/openai-codex.js";

// App identity (name + User-Agent) for apps built on @prestyj/ai
export {
  configureAppIdentity,
  EZ_CODER_USER_AGENT,
  getAppIdentity,
  resetAppIdentity,
} from "./app-identity.js";
export type { AppIdentity } from "./app-identity.js";

// Cache pre-warming (Anthropic — fires a max_tokens:1 warm-up to prime the KV cache)
export { prewarmAnthropicCache } from "./providers/anthropic.js";
export {
  CLAUDE_CODE_FALLBACK_VERSION,
  getClaudeCodeVersion,
  getClaudeCliUserAgent,
  pendingClaudeCodeVersionRefresh,
} from "./claude-code-version.js";

// Palsu provider (testing)
export {
  registerPalsuProvider,
  palsuText,
  palsuThinking,
  palsuToolCall,
  palsuAssistantMessage,
  palsuEmbedding,
  palsuRerankScore,
} from "./providers/palsu.js";
export type {
  PalsuProviderHandle,
  PalsuProviderConfig,
  PalsuProviderState,
  PalsuResponse,
  PalsuResponseFactory,
  PalsuModelConfig,
  PalsuModelHandle,
} from "./providers/palsu.js";
