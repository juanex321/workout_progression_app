import { describe, expect, it, vi } from "vitest";

import { handle, inRange, requireSetRow } from "./http";

function pgError(code: string): Error {
  return Object.assign(new Error(`pg ${code}`), { code });
}

describe("handle", () => {
  it("gives permanent database errors a 4xx so the outbox stops retrying them", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const status = async (error: unknown) =>
      (
        await handle(async () => {
          throw error;
        })
      ).status;

    expect(await status(pgError("23503"))).toBe(409); // foreign key: session or exercise gone
    expect(await status(pgError("22003"))).toBe(422); // value out of range
    expect(await status(pgError("23505"))).toBe(500); // unique: insert race, retry succeeds
    expect(await status(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))).toBe(500);
    expect(await status(new Error("boom"))).toBe(500);
  });
});

describe("input ranges", () => {
  const status = async (fn: () => unknown) => (await handle(async () => fn())).status;

  it("rejects out-of-range values with a 422", async () => {
    expect(await status(() => inRange(9, ["body", "soreness"], 1, 4))).toBe(422);
    expect(await status(() => inRange(0, ["body", "soreness"], 1, 4))).toBe(422);
    expect(inRange(4, ["body", "soreness"], 1, 4)).toBe(4);
  });

  it("validates set rows", async () => {
    const loc = ["body", "rows", 0];
    expect(requireSetRow({ set_number: 1, weight: "52.5", reps: 10 }, loc)).toEqual({ set_number: 1, weight: 52.5, reps: 10 });
    expect(await status(() => requireSetRow({ set_number: 0, weight: 50, reps: 10 }, loc))).toBe(422);
    expect(await status(() => requireSetRow({ set_number: 1, weight: -5, reps: 10 }, loc))).toBe(422);
    expect(await status(() => requireSetRow({ set_number: 1, reps: 10 }, loc))).toBe(422);
    expect(await status(() => requireSetRow({ set_number: 1, weight: 50, reps: -1 }, loc))).toBe(422);
  });
});
