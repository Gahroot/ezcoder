// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Item } from "./transcript-item";
import { useAskAnswer } from "./useAskAnswer";

afterEach(cleanup);

function setup() {
  const row: Item = {
    kind: "ask",
    id: 1,
    prompt: {
      id: "p",
      questions: [
        { id: "a", question: "Name?", kind: "text" },
        { id: "b", question: "Tags?", kind: "multi" },
      ],
    },
  };
  const current: { items: Item[] } = { items: [row] };
  const send = vi.fn<() => Promise<void>>();
  const hook = renderHook(() =>
    useAskAnswer<Item>(
      { current },
      (update) => {
        current.items = update(current.items);
      },
      { current: false },
      () => 9,
      send,
    ),
  );
  const answer = hook.result.current;
  answer(1, "p", { a: "Ada" });
  expect(send).not.toHaveBeenCalled();
  return { current, send, answer };
}

it("keeps partial, typed and multi answers for one retry, then moves the acknowledged answer below newer events", async () => {
  const { current, send, answer } = setup();
  send.mockRejectedValueOnce(new Error("daemon not ready")).mockResolvedValueOnce(undefined);
  await act(async () => {
    answer(1, "p", { b: ["x", "y"] });
    answer(1, "p", { b: ["second click"] });
    expect(current.items[0]).toMatchObject({ delivery: "sending" });
    expect(current.items[0]).not.toHaveProperty("sent", true);
  });
  const answers = { a: "Ada", b: ["x", "y"] };
  expect(current.items[0]).toMatchObject({ id: 1, answers, delivery: "failed" });
  expect(current.items[0]).not.toHaveProperty("sent", true);
  await act(async () => {
    answer(1, "p", {});
    current.items.push({ kind: "user", id: 2, text: "Meanwhile" });
  });
  expect(send.mock.calls).toEqual([
    ["p", "answer", answers],
    ["p", "answer", answers],
  ]);
  expect(current.items).toMatchObject([{ id: 2 }, { id: 9, answers, sent: true }]);
});

it("closes an expired question without pretending it was sent or retrying it", async () => {
  const { current, send, answer } = setup();
  send.mockRejectedValueOnce("no question is awaiting an answer");
  await act(async () => answer(1, "p", { b: ["x"] }));
  expect(current.items[0]).toMatchObject({ cancelled: true });
  expect(current.items[0]).not.toHaveProperty("sent", true);
  answer(1, "p", {});
  expect(send).toHaveBeenCalledTimes(1);
});

it("ignores a late failure after the session has changed", async () => {
  const { current, send, answer } = setup();
  send.mockRejectedValueOnce("connection closed");
  await act(async () => {
    answer(1, "p", { b: ["x"] });
    current.items = [];
  });
  expect(current.items).toEqual([]);
});
