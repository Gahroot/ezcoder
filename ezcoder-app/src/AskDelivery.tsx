import type { AskAnswers, AskUserPrompt } from "./ask-user";

export function AskDelivery({
  prompt,
  answers,
  delivery,
  onRetry,
  onClose,
}: {
  prompt: AskUserPrompt;
  answers: AskAnswers;
  delivery: "sending" | "failed";
  onRetry: () => void;
  onClose?: () => void;
}): React.ReactElement {
  const failed = delivery === "failed";
  return (
    <div data-ask-prompt={prompt.id} style={{ overflowWrap: "anywhere" }}>
      <p role={failed ? "alert" : "status"}>
        {failed ? "Couldn’t confirm delivery. Your answer is saved here." : "Sending answer…"}
      </p>
      {prompt.questions.map((q) => {
        const value = answers[q.id];
        const values = Array.isArray(value) ? value : [value];
        return (
          <p key={q.id}>
            {q.question}{" "}
            {values.map((v) => q.options?.find((o) => o.value === v)?.label ?? v).join(", ")}
          </p>
        );
      })}
      {failed && (
        <button type="button" className="btn btn-sm btn-primary" onClick={onRetry}>
          Retry answer
        </button>
      )}
      {failed && onClose && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          Close without answering
        </button>
      )}
    </div>
  );
}
