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

export const DEFERRED_WORK_CONTINUATION_PROMPT =
  "[Your last reply reported unfinished work. Take the next concrete step only if it is " +
  "already authorized by the user's request and latest instructions. Finish that work and run " +
  "the applicable checks for it. Do not broaden scope, act on optional suggestions, or bypass " +
  "a decision, approval, or missing prerequisite. If there is no remaining authorized work " +
  "you can do now, give the final status without taking further action.]";

const EXECUTION_REQUEST =
  /(?:^|\n|[.!?][ \t]+)(?:(?:please|also|now|then|just)\s+)*(?:(?:can|could|would|will) you (?:please )?|I (?:want|need) you to )?(?:audit and |review and )?(?:fix|add|build|create|write|update|implement|test|verify|run|edit|render|animate|export|start|finish|continue|proceed|do (?:it|them|the rest|all)|keep going|carry on|go ahead)\b/i;
const ADVICE_ONLY =
  /\b(?:plan|review|audit|explain|outline|discuss|read[- ]only) only\b|^\s*(?:please\s+)?(?:how (?:can|do|should|would)|what (?:if|would|should)|explain|outline|recommend|suggest)\b|\b(?:write|give|draft|make) (?:me )?(?:a|the) (?:plan|proposal|checklist)\b|\b(?:do not|don['’]t) (?:make (?:any )?changes|(?:start|implement|change|edit|run|execute|touch) (?:anything|(?:any )?(?:code|files|commands)|(?:the )?tests))\b|\b(?:ask|confirm|get approval) (?:me )?before\b/i;
const INTERACTION =
  /\b(?:if you (?:want|like|prefer)|would you like|let me know if|need you to|(?:once|after) you (?:approve|confirm|provide|decide|grant)|(?:don['’]t|do not) have access|your (?:approval|decision|input|credentials|permission|confirmation)|(?:blocked|waiting) (?:on|for)|(?:cannot|can['’]t) (?:continue|proceed)|(?:needs?|requires?) (?:your |user )?(?:approval|permission|confirmation)|before I (?:can )?(?:continue|proceed))\b|\?\s*$/im;
const OPTIONAL_OR_DONE =
  /\b(?:you (?:can|could|should|need to)|optional|unrelated|not requested|out of scope|separate (?:task|follow[- ]?up|request)|future (?:work|improvement|enhancement)|nothing (?:else |is )?(?:left|remaining)|(?:all (?:requested )?work|the (?:requested )?task|everything) (?:is |has been )?(?:done|complete|finished))\b/i;
const CHECK_ACTION =
  /^(?:(?:re-?)?run\b[^.!?\n]{0,140}\b(?:tests?|checks?|lint|type[- ]?check|build|suite|verification|validation)\b|(?:verify|validate|test|type[- ]?check|lint|smoke[- ]test)\b)/i;
const PENDING_CHECK =
  /\b(?:I|we) (?:haven['’]t|have not|didn['’]t|did not) (?:(?:run|re[- ]?run)\b(?![ \t]+(?:into|out of)\b)[^.!?\n]{0,140}\b(?:tests?|checks?|lint|build|suite|verification|validation)|verified|verify|tested|test|validated|validate|checked|check)\b|\b(?:tests?|checks?|verification|validation|type[- ]?check|lint|smoke test)\b[^.!?\n]{0,70}\b(?:not (?:yet )?(?:run|verified|tested|checked|performed)|pending|still (?:needs?|to be))\b|\b(?:not (?:yet )?(?:verified|tested|validated)|still unverified)\b/i;

/** Look at closing prose, not a progress block superseded by a later final answer. */
function closingProse(reply: AssistantMessage): string {
  const content = reply.content;
  const commentary = endsOnCommentary(reply);
  const text =
    typeof content === "string"
      ? content
      : content
          .flatMap((part) =>
            part.type === "text" && (part.phase !== "commentary" || commentary) ? [part.text] : [],
          )
          .join("\n");
  let fence: string | undefined;
  return text
    .split("\n")
    .filter((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        return false;
      }
      if (marker) fence = marker;
      return !marker && !/^\s*>/.test(line);
    })
    .join("\n")
    .slice(-8_000)
    .replaceAll(/[*`_]/g, "");
}

export function needsUserInteraction(reply: AssistantMessage): boolean {
  return INTERACTION.test(closingProse(reply));
}

/** Only recover clear signs of unfinished work in an execution request, not advice. */
export function reportsDeferredWork(
  reply: AssistantMessage,
  request: Message | undefined,
): boolean {
  if (request?.role !== "user") return false;
  const humanText = messageText(request.content).trim().slice(0, 4_000);
  if (ADVICE_ONLY.test(humanText) || !EXECUTION_REQUEST.test(humanText)) return false;

  const prose = closingProse(reply);
  if (INTERACTION.test(prose) || OPTIONAL_OR_DONE.test(prose)) return false;
  if (PENDING_CHECK.test(prose)) return true;
  if (
    /\b(?:I|we) still (?:need|have) to\b|\b(?:I|we) (?:haven['’]t|have not) finished\b|\bI(?:'ll|’ll| will) (?:do|run|check|test|verify|finish|fix|build|implement) [^.!?\n]{1,160} next\b/i.test(
      prose,
    )
  ) {
    return true;
  }
  const remaining = prose.match(
    /^[ \t]*(?:#{1,6}[ \t]+)?(still to do|remaining work|what remains|next up|next steps?)(?:[ \t]*:[ \t]*|[ \t]*$)[ \t]*(?:\n[ \t]*)*(?:(?:[-+] |\d+\. )[ \t]*)?([^\n]+)/im,
  );
  const step = remaining?.[2]?.trim();
  if (!remaining || !step) return false;
  if (!/^next/i.test(remaining[1]!)) return true;
  // Generic next-step headings can describe a new task. Only infer pending work
  // from them for a check or when the step is named in the actual request.
  const action = step.replace(/[.!]$/, "").toLowerCase();
  return (
    CHECK_ACTION.test(action) || (action.length >= 5 && humanText.toLowerCase().includes(action))
  );
}

function messageText(
  content: AssistantMessage["content"] | Extract<Message, { role: "user" }>["content"],
): string {
  return typeof content === "string"
    ? content
    : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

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
