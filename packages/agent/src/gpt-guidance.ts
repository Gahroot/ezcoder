import type { AssistantMessage, Message, Provider } from "@prestyj/ai";

/** GPT reads every harness prompt literally; this is the persistence rule OpenAI recommends for agents. */
export const GPT_PERSISTENCE_GUIDANCE = `## Persistence

- Keep working until the user's request is fully resolved before ending your turn. A progress note is not a stopping point: after one, continue with the next tool call in the same response.
- End your turn only when the task is done or you are blocked on something only the user can provide. Never stop just to report status or say what you will do next; do it.
- Rules that say to answer and stop apply when the user is only asking or discussing, not partway through work they asked for.`;

export const COMMENTARY_CONTINUATION_PROMPT =
  "[Your last message was a progress update, not a final answer, and it made no tool call, " +
  "so nothing ran. Continue the task now with your next tool call. If the task is actually " +
  "complete, or you need something only the user can provide, give your final answer instead.]";

export function isGptModel(provider: Provider, model: string): boolean {
  if (provider === "openai") return true;
  return /(^|\/)(gpt-|o[134](-|$)|codex)/i.test(model);
}

/** Appends the persistence rule to the request's system prompt; history is left untouched. */
export function withGptGuidance(messages: Message[], provider: Provider, model: string): Message[] {
  if (!isGptModel(provider, model)) return messages;
  const idx = messages.findIndex((m) => m.role === "system");
  if (idx === -1) return messages;
  const system = messages[idx] as Extract<Message, { role: "system" }>;
  if (system.content.includes(GPT_PERSISTENCE_GUIDANCE)) return messages;
  const out = messages.slice();
  out[idx] = { ...system, content: `${system.content}\n\n${GPT_PERSISTENCE_GUIDANCE}` };
  return out;
}

/** True when the reply's closing text is a GPT progress note (Responses `phase: "commentary"`). */
export function endsOnCommentary(message: AssistantMessage): boolean {
  if (typeof message.content === "string") return false;
  for (let i = message.content.length - 1; i >= 0; i--) {
    const part = message.content[i];
    if (part?.type === "text") return part.phase === "commentary";
  }
  return false;
}
