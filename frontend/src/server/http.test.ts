import { describe, expect, it, vi } from "vitest";

import { handle } from "./http";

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
