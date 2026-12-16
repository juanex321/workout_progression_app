import { describe, expect, it } from "vitest";

import { localToday } from "./db";

describe("localToday", () => {
  it("follows the lifter's calendar, not UTC's", () => {
    const lateEvening = new Date("2026-10-22T02:00:00Z"); // 22:00 on Oct 21 in New York
    expect(localToday(lateEvening, "America/New_York")).toBe("2026-10-21");
    expect(localToday(lateEvening, "UTC")).toBe("2026-10-22");
  });
});
