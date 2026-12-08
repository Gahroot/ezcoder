import type {
  ContentPart,
  Message,
  StreamEvent,
  StreamOptions,
  StreamResponse,
  Tool,
  ToolCall,
  ToolChoice,
  ToolResultContent,
} from "../types.js";
import { ProviderError, isUsageLimitError } from "../errors.js";
import {
  ANTIGRAVITY_BASE_URL,
  antigravityThinkingInModelId,
  antigravityUserAgent,
  antigravityWireModel,
} from "./antigravity.js";
import { StreamResult } from "../utils/event-stream.js";
import { downgradeUnsupportedImages, downgradeUnsupportedVideos } from "./transform.js";
import { resolveToolSchema } from "../utils/zod-to-json-schema.js";
import { isJsonObject } from "../utils/json.js";
import { readSseStream } from "../utils/sse.js";
import { providerFetch } from "../utils/provider-fetch.js";
import { getEnvironment } from "../utils/env.js";
import { mergeProviderOptions } from "../utils/provider-options.js";

const DEFAULT_CODE_ASSIST_BASE_URL = "https://cloudcode-pa.googleapis.com";
const CODE_ASSIST_API_VERSION = "v1internal";
const GEMINI_CLI_USER_AGENT = "google-gemini-cli";
const GEMINI_CLI_API_CLIENT = "gemini-cli/0.0.0";
const CODE_ASSIST_NON_STREAMING_RETRIES = 3;
const CODE_ASSIST_NON_STREAMING_RETRY_DELAY_MS = 1_000;
const SYNTHETIC_THOUGHT_SIGNATURE = "skip_thought_signature_validator";
// Mirrors VALID_GEMINI_MODELS in the official gemini-cli
// (packages/core/src/config/models.ts). Preview flash-lite went GA and was
// renamed to `gemini-3.1-flash-lite`; `gemini-3.5-flash` (and its backend alias
// `gemini-3-flash`) are now served over Code Assist. `gemini-3.7-flash` stays
// accepted for old sessions only: Google deprecated it on 2026-10-08 and
// routes it to 3.8 Flash, so it is no longer in the model registry.
const CODE_ASSIST_SUPPORTED_MODELS = new Set([
  "gemini-3-pro-preview",
  "gemini-3.1-pro-preview",
  "gemini-3.1-pro-preview-customtools",
  "gemini-3-flash-preview",
  "gemini-3.5-flash",
  "gemini-3-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemma-4-31b-it",
  "gemma-4-26b-a4b-it",
]);

interface GeminiTextPart {
  text: string;
  thought?: boolean;
  thoughtSignature?: string;
}

interface GeminiInlineDataPart {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

interface GeminiFunctionCallPart {
  functionCall: {
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  };
  thoughtSignature?: string;
}

interface GeminiFunctionResponsePart {
  functionResponse: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
}

type GeminiPart =
  GeminiTextPart | GeminiInlineDataPart | GeminiFunctionCallPart | GeminiFunctionResponsePart;

interface GeminiContent {
  role?: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiTool {
  functionDeclarations: Array<{
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  }>;
}

interface GeminiGenerationConfig {
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  thinkingConfig?: {
    includeThoughts?: boolean;
    thinkingBudget?: number;
    thinkingLevel?: "LOW" | "MEDIUM" | "HIGH";
  };
}

interface GeminiGenerateContentRequest {
  contents: GeminiContent[];
  systemInstruction?: GeminiContent;
  tools?: GeminiTool[];
  toolConfig?: {
    functionCallingConfig: {
      mode: "AUTO" | "NONE" | "ANY";
      allowedFunctionNames?: string[];
    };
  };
  generationConfig?: GeminiGenerationConfig;
  session_id?: string;
}

interface GeminiCodeAssistRequest {
  model: string;
  project?: string;
  user_prompt_id: string;
  request: GeminiGenerateContentRequest;
}

interface GeminiRequestPlan {
  url: URL;
  headers: Record<string, string>;
  /** Code Assist wraps the request in an envelope; the public API takes it bare. */
  body: GeminiCodeAssistRequest | GeminiAntigravityRequest | GeminiGenerateContentRequest;
  /** Which backend this plan targets — error wording differs between them. */
  route: "code-assist" | "api-key" | "antigravity";
}

/** Antigravity's envelope (the IDE's own shape), around the same generateContent body. */
interface GeminiAntigravityRequest {
  model: string;
  userAgent: "antigravity";
  requestType: "agent";
  project: string;
  requestId: string;
  request: GeminiGenerateContentRequest;
}

/**
 * A Gemini API key (Google AI Studio) is stored with the public Gemini API as
 * its base URL; the Code Assist OAuth login has none. Route on that, so the
 * credential decides the backend, not a flag threaded through every caller.
 */
const PUBLIC_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

interface GeminiCandidate {
  content?: GeminiContent;
  finishReason?: string;
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  totalTokenCount?: number;
  cachedContentTokenCount?: number;
  thoughtsTokenCount?: number;
}

interface GeminiGenerateResponse {
  traceId?: string;
  response?: {
    candidates?: GeminiCandidate[];
    usageMetadata?: GeminiUsageMetadata;
  };
  candidates?: GeminiCandidate[];
  usageMetadata?: GeminiUsageMetadata;
}

function getGoogleProject(options: StreamOptions): string | undefined {
  const env = getEnvironment();
  return options.projectId ?? env?.GOOGLE_CLOUD_PROJECT ?? env?.GOOGLE_CLOUD_PROJECT_ID;
}

function getCodeAssistEndpoint(method: string): URL {
  const env = getEnvironment();
  const endpoint = env?.CODE_ASSIST_ENDPOINT ?? DEFAULT_CODE_ASSIST_BASE_URL;
  const version = env?.CODE_ASSIST_API_VERSION || CODE_ASSIST_API_VERSION;
  return new URL(`${endpoint}/${version}:${method}`);
}

function formatUnsupportedModelMessage(model: string): string {
  return `Gemini OAuth is configured to use the Gemini Code Assist subscription endpoint only. That endpoint does not currently expose model "${model}".`;
}

// Models that exist in the Code Assist catalog but are gated per-account by
// Google (Code Assist Standard/Enterprise + admin/preview enablement). A 404 on
// these is an entitlement problem, not a wrong model string — free/personal
// OAuth accounts routinely can't call them. Explain that instead of echoing the
// bare "Requested entity was not found" body, which reads like an app bug.
// New public GA ids are opt-in; their Code Assist availability is unverified.
const ACCOUNT_GATED_MODELS = new Set([
  "gemini-3-flash",
  "gemini-3.5-flash",
  "gemini-3.1-pro-preview",
  "gemini-3.1-pro-preview-customtools",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
]);

// The user-facing account-gated message is split so the error UI (ezcoder-app + TUI)
// can render it as `message` (what happened — an entitlement gap, not a bug)
// plus `hint` (the actionable next step, shown on the dedicated guidance line).
function accountGatedMessage(model: string): string {
  if (model === "gemini-3.8-flash" || model === "gemini-3.5-flash-lite") {
    return (
      `${model} is not available through Code Assist for this account. ` +
      "Public Gemini API availability does not guarantee Code Assist OAuth access."
    );
  }
  return (
    `Your Google account isn't entitled to "${model}" over Gemini Code Assist OAuth, ` +
    `so the API reports it as not found. This is an account-access limit, not a ezcoder bug.`
  );
}

function accountGatedHint(model: string): string {
  if (model === "gemini-3.8-flash" || model === "gemini-3.5-flash-lite") {
    return "Use /model to select Gemini 3.1 Flash Lite, or retry once Google enables this model through Code Assist for your account.";
  }
  return (
    `Newer Gemini models (3.5 Flash, 3.1 Pro Preview) are available only to Code Assist ` +
    `Standard/Enterprise accounts with preview/GA access enabled by a cloud admin. Try Gemini 3.1 ` +
    `Flash Lite with /model, or sign in with a Code Assist Standard/Enterprise account that has ` +
    `preview access.`
  );
}

/**
 * Google stopped serving Code Assist to personal accounts (Google AI Pro/Ultra,
 * the free "Code Assist for individuals" tier) on 2026-06-18. Those accounts now
 * get 403 PERMISSION_DENIED with reason SUBSCRIPTION_REQUIRED on EVERY model,
 * so no model switch helps — only a Code Assist Standard/Enterprise licence
 * does. Detected by the structured reason, not the message wording.
 */
export function isCodeAssistLicenseRequired(status: number, body: string): boolean {
  if (status !== 403) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const details =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? (parsed as { error?: { details?: unknown } }).error?.details
        : undefined;
    return (
      Array.isArray(details) &&
      details.some(
        (detail: unknown) =>
          typeof detail === "object" &&
          detail !== null &&
          (detail as { reason?: unknown }).reason === "SUBSCRIPTION_REQUIRED",
      )
    );
  } catch {
    return false;
  }
}

/**
 * Google rejects a bad AI Studio key with 400 INVALID_ARGUMENT and reason
 * API_KEY_INVALID (verified live, 2026-10-16). Detected by the structured reason.
 */
function isInvalidGeminiApiKey(status: number, body: string): boolean {
  if (status !== 400 && status !== 401 && status !== 403) return false;
  return /"reason"\s*:\s*"API_KEY_INVALID"/.test(body) || /API key not valid/i.test(body);
}

const INVALID_API_KEY_MESSAGE = "Google rejected the Gemini API key: it is not valid.";
const INVALID_API_KEY_HINT =
  "Create a key at aistudio.google.com/apikey and add it again under Gemini in Providers (or `ezcoder login`).";

const LICENSE_REQUIRED_MESSAGE =
  "This Google account has no Gemini Code Assist licence. Google stopped serving Gemini through Code Assist to personal accounts (Google AI Pro/Ultra and the free individual tier) on June 18, 2026, so every Gemini model is refused, not just this one.";
const LICENSE_REQUIRED_HINT =
  "Sign in to Gemini with a Google account that has a Gemini Code Assist Standard or Enterprise licence, or pick a model from another provider with /model.";

function formatErrorMessage(status: number, body: string, model: string): string {
  if (status === 404 && !CODE_ASSIST_SUPPORTED_MODELS.has(model)) {
    return `Gemini API error (404): ${body}\n\n${formatUnsupportedModelMessage(model)}`;
  }
  return `Gemini API error (${status}): ${body}`;
}

/**
 * Gemini answers HTTP 429 with status `RESOURCE_EXHAUSTED` for two distinct
 * conditions that must be handled differently:
 *
 *  - **Transient per-minute throttle** — the body carries a `RetryInfo` detail
 *    with a short `retryDelay` (e.g. "18s"). Retrying after that delay clears it.
 *  - **Hard quota exhaustion** — daily cap, disabled billing, or an
 *    unprovisioned preview model. No `retryDelay`, and the message says the
 *    capacity/quota is exhausted. Retrying just burns the backoff budget and
 *    misleads the user with "Rate limited — retrying", so the agent loop must
 *    surface it immediately.
 *
 * This returns the parsed signal so the caller can stamp `resetsAt` (transient)
 * onto the ProviderError, or mark it a hard quota error (non-retriable).
 */
interface GeminiQuotaSignal {
  /** Hard exhaustion — the loop should surface immediately, not retry. */
  exhausted: boolean;
  /** Seconds until the throttle clears, parsed from RetryInfo.retryDelay. */
  retryDelaySeconds?: number;
}

function parseRetryDelaySeconds(body: string): number | undefined {
  // RetryInfo.retryDelay is a protobuf Duration string like "18s" or "1.5s".
  const match = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (!match) return undefined;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

function parseGeminiQuota(status: number, body: string): GeminiQuotaSignal | null {
  if (status !== 429) return null;
  const lower = body.toLowerCase();
  if (!lower.includes("resource_exhausted") && !lower.includes("quota")) return null;
  // The presence of a `RetryInfo.retryDelay` is Gemini's authoritative signal
  // that the 429 is a recoverable throttle: it tells us exactly how long to
  // wait. Its absence means a hard stop (daily cap, disabled billing, or an
  // unprovisioned preview model) that won't clear with a quick retry. We rely
  // on this delay rather than sniffing message wording, since per-minute and
  // per-day quota IDs both appear in the body regardless of which limit fired.
  const retryDelaySeconds = parseRetryDelaySeconds(body);
  const exhausted = retryDelaySeconds === undefined;
  return { exhausted, retryDelaySeconds };
}

function toSystemAndContents(messages: Message[]): {
  systemInstruction?: GeminiContent;
  contents: GeminiContent[];
} {
  let systemText = "";
  const contents: GeminiContent[] = [];
  const toolNamesById = new Map<string, string>();

  for (const msg of messages) {
    if (msg.role === "system") {
      systemText = systemText ? `${systemText}\n\n${msg.content}` : msg.content;
      continue;
    }

    if (msg.role === "user") {
      contents.push({
        role: "user",
        parts:
          typeof msg.content === "string"
            ? [{ text: msg.content }]
            : msg.content.map((part): GeminiPart => {
                if (part.type === "text") return { text: part.text };
                // Both image and video ride Gemini's inlineData part shape.
                return { inlineData: { mimeType: part.mediaType, data: part.data } };
              }),
      });
      continue;
    }

    if (msg.role === "assistant") {
      const parts: GeminiPart[] = [];
      const source = msg.content;
      if (typeof source === "string") {
        if (source) parts.push({ text: source });
      } else {
        for (const part of source) {
          // Thought summaries are not replayed: sent as text, the model reads them
          // as things it said. Its reasoning carries over in the call signatures.
          if (part.type === "text" && part.text) {
            parts.push({ text: part.text });
          } else if (part.type === "tool_call") {
            toolNamesById.set(part.id, part.name);
            parts.push({
              functionCall: { id: part.id, name: part.name, args: part.args },
              // The bypass value only covers calls with no real signature (another provider's history).
              thoughtSignature: part.thoughtSignature || SYNTHETIC_THOUGHT_SIGNATURE,
            });
          }
        }
      }
      if (parts.length > 0) contents.push({ role: "model", parts });
      continue;
    }

    if (msg.role === "tool") {
      const parts: GeminiPart[] = [];
      for (const result of msg.content) {
        const name = toolNamesById.get(result.toolCallId) ?? result.toolCallId;
        const content =
          typeof result.content === "string"
            ? result.content
            : stringifyToolContent(result.content);
        parts.push({
          functionResponse: {
            id: result.toolCallId,
            name,
            response: {
              content,
              ...(result.isError ? { isError: true } : {}),
            },
          },
        });
        // functionResponse can't carry media, so a tool that returned video
        // (e.g. read on a .mp4) gets its clips appended as inlineData parts the
        // model actually watches. stringifyToolContent left a text marker above.
        if (typeof result.content !== "string") {
          for (const block of result.content) {
            if (block.type === "video") {
              parts.push({ inlineData: { mimeType: block.mediaType, data: block.data } });
            }
          }
        }
      }
      if (parts.length > 0) contents.push({ role: "user", parts });
    }
  }

  return {
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents,
  };
}

function stringifyToolContent(content: Exclude<ToolResultContent, string>): string {
  return content
    .map((part) => (part.type === "text" ? part.text : `[image ${part.mediaType}]`))
    .join("\n");
}

function toGeminiTools(tools: Tool[] | undefined): GeminiTool[] | undefined {
  if (!tools?.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: sanitizeSchema(resolveToolSchema(tool)),
      })),
    },
  ];
}

function sanitizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  stripUnsupportedSchemaFields(clone);
  return clone;
}

function stripUnsupportedSchemaFields(value: unknown): void {
  if (!isJsonObject(value)) {
    if (Array.isArray(value)) {
      for (const item of value) stripUnsupportedSchemaFields(item);
    }
    return;
  }

  delete value.$schema;
  delete value.additionalProperties;
  // Gemini's schema subset has inclusive minimum/maximum only; an exclusive
  // bound (zod .positive()/.lt()) 400s the whole request. Integers keep the
  // exact bound (n+1 / n-1); numbers widen to inclusive, and the tool's own
  // zod schema still rejects the boundary value at execution.
  for (const [key, target, step] of [
    ["exclusiveMinimum", "minimum", 1],
    ["exclusiveMaximum", "maximum", -1],
  ] as const) {
    const bound = value[key];
    if (bound === undefined) continue;
    delete value[key];
    if (typeof bound === "number" && value[target] === undefined) {
      value[target] = value.type === "integer" ? bound + step : bound;
    }
  }

  for (const item of Object.values(value)) {
    if (isJsonObject(item) || Array.isArray(item)) {
      stripUnsupportedSchemaFields(item);
    }
  }
}

function toGeminiToolConfig(
  choice: ToolChoice | undefined,
  tools: Tool[] | undefined,
): GeminiGenerateContentRequest["toolConfig"] | undefined {
  if (!choice || !tools?.length) return undefined;
  if (choice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
  if (choice === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (choice === "required") return { functionCallingConfig: { mode: "ANY" } };
  return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [choice.name] } };
}

// Gemini 3 and later take a thinking level; 2.5 and earlier a token budget (a level 400s there).
function usesThinkingLevel(model: string): boolean {
  return /^gemini-(?:[3-9]|[1-9]\d)(?:\.|-|$)/.test(model);
}

function toGemini3ThinkingLevel(
  level: NonNullable<StreamOptions["thinking"]>,
): "LOW" | "MEDIUM" | "HIGH" {
  switch (level) {
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "high":
    case "xhigh":
    case "max":
    case "ultra":
      return "HIGH";
  }
}

function toThinkingBudget(level: NonNullable<StreamOptions["thinking"]>): number {
  switch (level) {
    case "low":
      return 1_024;
    case "medium":
      return 8_192;
    case "high":
    case "xhigh":
    case "max":
    case "ultra":
      return 8_192;
  }
}

function toThinkingConfig(
  model: string,
  level: StreamOptions["thinking"],
): GeminiGenerationConfig["thinkingConfig"] | undefined {
  if (!level) return undefined;
  if (usesThinkingLevel(model)) {
    return {
      includeThoughts: true,
      thinkingLevel: toGemini3ThinkingLevel(level),
    };
  }
  return {
    includeThoughts: true,
    thinkingBudget: toThinkingBudget(level),
  };
}

function buildGenerateRequest(options: StreamOptions): GeminiGenerateContentRequest {
  const downgradedImages = downgradeUnsupportedImages(options.messages, options.supportsImages);
  const downgradedMessages = downgradeUnsupportedVideos(downgradedImages, options.supportsVideo);
  const { systemInstruction, contents } = toSystemAndContents(downgradedMessages);
  const tools = toGeminiTools(options.tools);
  const toolConfig = toGeminiToolConfig(options.toolChoice, options.tools);
  const thinkingConfig = toThinkingConfig(options.model, options.thinking);
  const generationConfig: GeminiGenerationConfig = {
    ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {}),
    ...(options.temperature != null && !options.thinking
      ? { temperature: options.temperature }
      : {}),
    ...(options.topP != null ? { topP: options.topP } : {}),
    ...(options.stop ? { stopSequences: options.stop } : {}),
    ...(thinkingConfig ? { thinkingConfig } : {}),
  };

  return {
    contents,
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(tools ? { tools } : {}),
    ...(toolConfig ? { toolConfig } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    ...(options.promptCacheKey ? { session_id: options.promptCacheKey } : {}),
  };
}

function buildCodeAssistRequest(
  options: StreamOptions,
  request: GeminiGenerateContentRequest,
  projectId?: string,
): GeminiCodeAssistRequest {
  return {
    model: options.model,
    ...(projectId ? { project: projectId } : {}),
    user_prompt_id: crypto.randomUUID(),
    request,
  };
}

/**
 * `gemini-3-flash` is Code Assist's wire name for Gemini 3.5 Flash; the public
 * API calls it `gemini-3.5-flash` (gemini-cli getBackendModelMappings only
 * applies the 3-flash alias on the Code Assist backend).
 */
const API_KEY_MODEL_IDS: Readonly<Record<string, string>> = {
  "gemini-3-flash": "gemini-3.5-flash",
};

function buildApiKeyRequestPlan(options: StreamOptions, method: string): GeminiRequestPlan {
  // The public API rejects fields it does not know; `session_id` is a Code
  // Assist field (its cache affinity), so drop it here.
  const { session_id: _sessionId, ...request } = mergeProviderOptions(
    buildGenerateRequest(options),
    options.providerOptions,
  );
  return {
    url: new URL(
      `${PUBLIC_GEMINI_BASE_URL}/models/${encodeURIComponent(API_KEY_MODEL_IDS[options.model] ?? options.model)}:${method}`,
    ),
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": options.apiKey ?? "",
    },
    body: request,
    route: "api-key",
  };
}

const ANTIGRAVITY_THROTTLE_MESSAGE =
  "Google is throttling this model right now: its shared capacity is busy. This isn't your quota; try again in a moment.";
const THROTTLE_PATTERN = /throttl|hotspot|resource_exhausted|capacity/i;
// Waits before each retry of a capacity throttle; they usually clear within seconds.
const ANTIGRAVITY_THROTTLE_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

const ANTIGRAVITY_SETUP_MESSAGE =
  "Couldn't finish Google account setup. Sign in again under Gemini.";
const ANTIGRAVITY_FORBIDDEN_MESSAGE =
  "Google refused the Antigravity sign-in for this request (HTTP 403).";
const ANTIGRAVITY_FORBIDDEN_HINT = "Sign in again under Gemini, or add a Google AI Studio API key.";

function buildAntigravityRequestPlan(options: StreamOptions, method: string): GeminiRequestPlan {
  // Never guess: a registry id without a confirmed wire id is not sent.
  const wireModel = antigravityWireModel(options.model, options.thinking);
  if (!wireModel) {
    throw new ProviderError("gemini", `${options.model} has no Antigravity model id`);
  }
  if (!options.projectId) {
    throw new ProviderError("gemini", ANTIGRAVITY_SETUP_MESSAGE, { source: "auth" });
  }
  // `session_id` is gemini-cli's Code Assist field; the IDE's envelope doesn't send it.
  const { session_id: _sessionId, ...request } = mergeProviderOptions(
    antigravityThinkingInModelId(options.model)
      ? buildGenerateRequest({ ...options, thinking: undefined })
      : buildGenerateRequest(options),
    options.providerOptions,
  );
  return {
    url: new URL(`${ANTIGRAVITY_BASE_URL}/${CODE_ASSIST_API_VERSION}:${method}`),
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": antigravityUserAgent(),
      ...(method === "streamGenerateContent" ? { Accept: "text/event-stream" } : {}),
    },
    body: {
      model: wireModel,
      userAgent: "antigravity",
      requestType: "agent",
      project: options.projectId,
      requestId: `agent-${crypto.randomUUID()}`,
      request,
    },
    route: "antigravity",
  };
}

function buildRequestPlan(options: StreamOptions, method: string): GeminiRequestPlan {
  if (options.baseUrl?.replace(/\/+$/, "") === ANTIGRAVITY_BASE_URL) {
    return buildAntigravityRequestPlan(options, method);
  }
  if (options.baseUrl) {
    if (options.baseUrl.replace(/\/+$/, "") !== PUBLIC_GEMINI_BASE_URL) {
      throw new ProviderError("gemini", "Gemini API keys require Google's public API endpoint.");
    }
    return buildApiKeyRequestPlan(options, method);
  }
  if (!CODE_ASSIST_SUPPORTED_MODELS.has(options.model)) {
    throw new ProviderError("gemini", formatUnsupportedModelMessage(options.model));
  }

  const projectId = getGoogleProject(options);
  // Provider-specific fields go on the generateContent request (inside the
  // Code Assist envelope) and only fill fields @prestyj/ai left unset.
  const request = mergeProviderOptions(buildGenerateRequest(options), options.providerOptions);

  return {
    url: getCodeAssistEndpoint(method),
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": GEMINI_CLI_USER_AGENT,
      "X-Goog-Api-Client": GEMINI_CLI_API_CLIENT,
    },
    body: buildCodeAssistRequest(options, request, projectId),
    route: "code-assist",
  };
}

function normalizeGeminiStopReason(reason: string | undefined): StreamResponse["stopReason"] {
  switch (reason) {
    case "MAX_TOKENS":
      return "max_tokens";
    case "STOP":
      // Gemini reports "STOP" for any natural finish, stop-sequence hits
      // included and not distinguishable; treat it as a natural end of turn.
      return "end_turn";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "refusal";
    default:
      return "end_turn";
  }
}

async function* streamSse(response: Response): AsyncGenerator<GeminiGenerateResponse> {
  if (!response.body) return;
  for await (const event of readSseStream(response.body)) {
    if (event.data === "[DONE]") continue;
    // Antigravity sometimes joins two `data:` lines into one event; each line is its own JSON.
    for (const line of event.data.split("\n")) {
      if (line.trim() && line !== "[DONE]") yield JSON.parse(line) as GeminiGenerateResponse;
    }
  }
}

function candidatesFromResponse(response: GeminiGenerateResponse): GeminiCandidate[] | undefined {
  return response.response?.candidates ?? response.candidates;
}

function usageFromResponse(response: GeminiGenerateResponse): GeminiUsageMetadata | undefined {
  return response.response?.usageMetadata ?? response.usageMetadata;
}

function partsFromResponse(response: GeminiGenerateResponse): GeminiPart[] {
  return candidatesFromResponse(response)?.[0]?.content?.parts ?? [];
}

function finishReasonFromResponse(response: GeminiGenerateResponse): string | undefined {
  return candidatesFromResponse(response)?.[0]?.finishReason;
}

function readTextPart(part: GeminiPart): { text: string; thought: boolean } | undefined {
  return "text" in part ? { text: part.text, thought: part.thought === true } : undefined;
}

function readFunctionCallPart(
  part: GeminiPart,
):
  | { id?: string; name: string; args: Record<string, unknown>; thoughtSignature?: string }
  | undefined {
  if (!("functionCall" in part)) return undefined;
  return {
    ...(part.functionCall.id ? { id: part.functionCall.id } : {}),
    name: part.functionCall.name,
    args: isJsonObject(part.functionCall.args) ? part.functionCall.args : {},
    ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
  };
}

function makeToolCallId(index: number, providerId?: string): string {
  return providerId ?? `gemini_call_${index}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function shouldRetryCodeAssistStatus(status: number): boolean {
  return status === 429 || status === 499 || (status >= 500 && status <= 599);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function fetchCodeAssist(plan: GeminiRequestPlan, options: StreamOptions): Promise<Response> {
  try {
    const response = await providerFetch(plan.url, {
      method: "POST",
      headers: plan.headers,
      ...(plan.route !== "code-assist" ? { redirect: "error" as const } : {}),
      body: JSON.stringify(plan.body),
      signal: options.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      if (plan.route === "antigravity") throw antigravityError(response.status, text, options);
      const quota = parseGeminiQuota(response.status, text);
      // Licence and account-gating are Code Assist conditions; on the public
      // API a 403/404 means a bad key or an unknown model, said by Google itself.
      const codeAssist = plan.route === "code-assist";
      const accountGated =
        codeAssist && response.status === 404 && ACCOUNT_GATED_MODELS.has(options.model);
      const licenseRequired = codeAssist && isCodeAssistLicenseRequired(response.status, text);
      const invalidKey = plan.route === "api-key" && isInvalidGeminiApiKey(response.status, text);
      let message = invalidKey
        ? INVALID_API_KEY_MESSAGE
        : licenseRequired
          ? LICENSE_REQUIRED_MESSAGE
          : accountGated
            ? accountGatedMessage(options.model)
            : formatErrorMessage(response.status, text, options.model);
      let resetsAt: number | undefined;
      if (quota?.exhausted) {
        // Stamp the canonical phrase the agent loop matches on so this hard
        // 429 is surfaced immediately instead of retried for minutes.
        message = `Gemini quota exhausted — usage limit reached. ${message}`;
      } else if (quota?.retryDelaySeconds !== undefined) {
        resetsAt = Math.floor(Date.now() / 1000) + Math.ceil(quota.retryDelaySeconds);
      }
      throw new ProviderError("gemini", message, {
        statusCode: response.status,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(invalidKey
          ? { hint: INVALID_API_KEY_HINT, source: "auth" as const }
          : licenseRequired
            ? { hint: LICENSE_REQUIRED_HINT, source: "auth" as const }
            : accountGated
              ? { hint: accountGatedHint(options.model) }
              : {}),
      });
    }

    return response;
  } catch (err) {
    throw toError(err);
  }
}

/** Antigravity's errors in the sign-in's terms, so the session can fall back to the key. */
function antigravityError(status: number, body: string, options: StreamOptions): ProviderError {
  if (status === 403) {
    return new ProviderError("gemini", ANTIGRAVITY_FORBIDDEN_MESSAGE, {
      statusCode: 403,
      hint: ANTIGRAVITY_FORBIDDEN_HINT,
      source: "auth",
    });
  }
  const quota = parseGeminiQuota(status, body);
  const resetsAt = parseQuotaResetSeconds(body);
  // Only Google naming a reset time is a spent quota; "usage limit reached" is the phrase
  // isUsageLimitError matches.
  if (quota?.exhausted && resetsAt !== undefined) {
    const when = new Date(resetsAt * 1000).toLocaleString();
    return new ProviderError(
      "gemini",
      `Gemini usage limit reached. Your Google plan's Gemini quota is used up. It resets ${when}; or add a Google AI Studio API key.`,
      { statusCode: 429, resetsAt },
    );
  }
  // Shared-capacity throttles ("HARD_THROTTLE ... hotspot", 429 or 500) say nothing about the
  // account's quota and clear within seconds.
  if (quota?.exhausted || (status >= 500 && THROTTLE_PATTERN.test(body))) {
    return new ProviderError("gemini", ANTIGRAVITY_THROTTLE_MESSAGE, { statusCode: 429 });
  }
  return new ProviderError("gemini", formatErrorMessage(status, body, options.model), {
    statusCode: status,
    ...(quota?.retryDelaySeconds !== undefined
      ? { resetsAt: Math.floor(Date.now() / 1000) + Math.ceil(quota.retryDelaySeconds) }
      : {}),
    ...(status === 401 ? { source: "auth" as const } : {}),
  });
}

/**
 * When a spent quota comes back, if Google says: an ErrorInfo
 * `quotaResetTimeStamp`, or "reset after 3h2m1s" in the message. Unix seconds.
 */
function parseQuotaResetSeconds(body: string): number | undefined {
  const stamp = body.match(/"quotaResetTimeStamp"\s*:\s*"([^"]+)"/)?.[1];
  if (stamp) {
    const ms = Date.parse(stamp);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  const after = body.match(/reset after\s+((?:\d+(?:\.\d+)?[hms])+)/i)?.[1];
  if (!after) return undefined;
  let seconds = 0;
  for (const [, n, unit] of after.matchAll(/(\d+(?:\.\d+)?)([hms])/g)) {
    seconds += Number(n) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
  }
  return Math.floor(Date.now() / 1000) + Math.ceil(seconds);
}

async function fetchCodeAssistWithRetry(
  plan: GeminiRequestPlan,
  options: StreamOptions,
): Promise<Response> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= CODE_ASSIST_NON_STREAMING_RETRIES; attempt++) {
    try {
      return await fetchCodeAssist(plan, options);
    } catch (err) {
      const error = toError(err);
      const statusCode = error instanceof ProviderError ? error.statusCode : undefined;
      if (
        options.signal?.aborted ||
        isAbortError(error) ||
        isUsageLimitError(error) ||
        attempt === CODE_ASSIST_NON_STREAMING_RETRIES ||
        (statusCode != null && !shouldRetryCodeAssistStatus(statusCode))
      ) {
        throw error;
      }
      lastError = error;
    }

    try {
      await sleep(CODE_ASSIST_NON_STREAMING_RETRY_DELAY_MS, options.signal);
    } catch (err) {
      throw toError(err);
    }
  }

  throw lastError ?? new ProviderError("gemini", "Gemini Code Assist request failed.");
}

export function streamGemini(options: StreamOptions): StreamResult {
  return new StreamResult(runStream(options), options.signal);
}

async function fetchAntigravityRetryingThrottle(
  plan: GeminiRequestPlan,
  options: StreamOptions,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchCodeAssist(plan, options);
    } catch (err) {
      const delay = ANTIGRAVITY_THROTTLE_RETRY_DELAYS_MS[attempt];
      if (
        delay === undefined ||
        !(err instanceof ProviderError) ||
        err.message !== ANTIGRAVITY_THROTTLE_MESSAGE
      ) {
        throw err;
      }
      await sleep(delay, options.signal);
    }
  }
}

async function* runStream(options: StreamOptions): AsyncGenerator<StreamEvent, StreamResponse> {
  const useStreaming = options.streaming !== false;
  const method = useStreaming ? "streamGenerateContent" : "generateContent";
  const plan = buildRequestPlan(options, method);
  if (useStreaming) plan.url.searchParams.set("alt", "sse");

  const response =
    plan.route === "antigravity"
      ? await fetchAntigravityRetryingThrottle(plan, options)
      : useStreaming
        ? await fetchCodeAssist(plan, options)
        : await fetchCodeAssistWithRetry(plan, options);

  const contentParts: ContentPart[] = [];
  const pendingToolCalls: ToolCall[] = [];
  let textAccum = "";
  let thinkingAccum = "";
  let stopReason: StreamResponse["stopReason"] = "end_turn";
  let inputTokens = 0;
  let candidateTokens = 0;
  let reasoningTokens = 0;
  let cacheRead = 0;
  let toolIndex = 0;

  const handleResponse = function* (chunk: GeminiGenerateResponse): Generator<StreamEvent> {
    const usage = usageFromResponse(chunk);
    if (usage) {
      inputTokens = usage.promptTokenCount ?? inputTokens;
      candidateTokens = usage.candidatesTokenCount ?? candidateTokens;
      reasoningTokens = usage.thoughtsTokenCount ?? reasoningTokens;
      cacheRead = usage.cachedContentTokenCount ?? cacheRead;
    }

    const reason = finishReasonFromResponse(chunk);
    if (reason) stopReason = normalizeGeminiStopReason(reason);

    for (const part of partsFromResponse(chunk)) {
      const textPart = readTextPart(part);
      if (textPart) {
        if (textPart.thought) {
          thinkingAccum += textPart.text;
          yield { type: "thinking_delta", text: textPart.text };
        } else {
          textAccum += textPart.text;
          yield { type: "text_delta", text: textPart.text };
        }
        continue;
      }

      const functionCall = readFunctionCallPart(part);
      if (functionCall) {
        const id = makeToolCallId(toolIndex++, functionCall.id);
        const argsJson = JSON.stringify(functionCall.args);
        pendingToolCalls.push({
          type: "tool_call",
          id,
          name: functionCall.name,
          args: functionCall.args,
          ...(functionCall.thoughtSignature
            ? { thoughtSignature: functionCall.thoughtSignature }
            : {}),
        });
        yield { type: "toolcall_delta", id, name: functionCall.name, argsJson };
      }
    }
  };

  try {
    if (useStreaming) {
      for await (const chunk of streamSse(response)) {
        yield* handleResponse(chunk);
      }
    } else {
      const chunk = (await response.json()) as GeminiGenerateResponse;
      yield* handleResponse(chunk);
    }
  } catch (err) {
    throw toError(err);
  }

  if (thinkingAccum) contentParts.push({ type: "thinking", text: thinkingAccum });
  if (textAccum) contentParts.push({ type: "text", text: textAccum });

  for (const toolCall of pendingToolCalls) {
    contentParts.push(toolCall);
    yield {
      type: "toolcall_done",
      id: toolCall.id,
      name: toolCall.name,
      args: toolCall.args,
    };
  }

  if (pendingToolCalls.length > 0) stopReason = "tool_use";

  const adjustedInputTokens = Math.max(0, inputTokens - cacheRead);
  // Gemini reports thoughts separately from candidate output, but both are billed
  // output. Keep the subset for diagnostics while making outputTokens the cost-safe total.
  const outputTokens = candidateTokens + reasoningTokens;
  const streamResponse: StreamResponse = {
    message: {
      role: "assistant",
      content: contentParts.length > 0 ? contentParts : textAccum,
    },
    stopReason,
    usage: {
      inputTokens: adjustedInputTokens,
      outputTokens,
      ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
      ...(cacheRead > 0 ? { cacheRead } : {}),
    },
  };

  yield { type: "done", stopReason };
  return streamResponse;
}

function toError(err: unknown): Error {
  if (err instanceof ProviderError) return err;
  if (err instanceof Error) return new ProviderError("gemini", err.message, { cause: err });
  return new ProviderError("gemini", String(err));
}
