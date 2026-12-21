import { useCallback, useRef, type RefObject } from "react";
import { answerAskItem, isAskConflict, mergeAskAnswers, type AskAnswers } from "./ask-user";
import type { Item } from "./transcript-item";
import type { Item as StudioItem } from "./studio/transcript-item";

export function useAskAnswer<T extends Item | StudioItem>(
  windowRef: RefObject<{ items: readonly T[] }>,
  setItems: (update: (current: T[]) => T[]) => void,
  stickToBottomRef: RefObject<boolean>,
  nextId: () => number,
  send: (id: string, action: "answer", answers: AskAnswers) => Promise<void>,
) {
  const pending = useRef(new Set<number>());
  return useCallback(
    (itemId: number, promptId: string, delta: AskAnswers) => {
      const item = windowRef.current.items.find((row) => row.id === itemId);
      if (
        item?.kind !== "ask" ||
        item.prompt.id !== promptId ||
        item.sent ||
        item.cancelled ||
        pending.current.has(itemId)
      )
        return;
      const { answers, complete } = mergeAskAnswers(item.answers, delta, item.prompt.questions);
      // A sidecar event can settle the question or replace the session before the POST returns.
      const open = (row: T) =>
        row.kind === "ask" &&
        row.id === itemId &&
        row.prompt.id === promptId &&
        !row.sent &&
        !row.cancelled;
      setItems((rows) =>
        rows.map((row) =>
          open(row) ? { ...row, answers, delivery: complete ? "sending" : undefined } : row,
        ),
      );
      if (!complete) return;
      pending.current.add(itemId);
      stickToBottomRef.current = true;
      void send(promptId, "answer", answers).then(
        () => {
          pending.current.delete(itemId);
          const id = nextId();
          setItems((rows) =>
            rows.some(open)
              ? answerAskItem(
                  rows,
                  itemId,
                  answers,
                  () => item.prompt.questions,
                  () => id,
                ).items
              : rows,
          );
        },
        (error: unknown) => {
          pending.current.delete(itemId);
          // The native bridge forwards the /ask endpoint's 409 error string.
          const closed = isAskConflict(error);
          setItems((rows) =>
            rows.map((row) =>
              open(row)
                ? closed
                  ? { ...row, cancelled: true, conflict: true, delivery: undefined }
                  : { ...row, delivery: "failed" }
                : row,
            ),
          );
        },
      );
    },
    [windowRef, setItems, stickToBottomRef, nextId, send],
  );
}
