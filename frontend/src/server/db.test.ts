import { describe, expect, it } from "vitest";

import { localToday, normalizeDatabaseUrl } from "./db";

describe("localToday", () => {
  it("follows the lifter's calendar, not UTC's", () => {
    const lateEvening = new Date("2026-10-22T02:00:00Z"); // 22:00 on Oct 21 in New York
    expect(localToday(lateEvening, "America/New_York")).toBe("2026-10-21");
    expect(localToday(lateEvening, "UTC")).toBe("2026-10-22");
  });
});

describe("normalizeDatabaseUrl", () => {
  it("spells out the SSL mode pg already uses", () => {
    expect(normalizeDatabaseUrl("postgresql://u:p@h/db?sslmode=require&channel_binding=require")).toBe(
      "postgresql://u:p@h/db?sslmode=verify-full&channel_binding=require",
    );
    expect(normalizeDatabaseUrl("postgresql://u:p@h/db?x=1&sslmode=prefer")).toBe(
      "postgresql://u:p@h/db?x=1&sslmode=verify-full",
    );
    expect(normalizeDatabaseUrl("postgresql://u@h/db?sslmode=disable")).toBe("postgresql://u@h/db?sslmode=disable");
    expect(normalizeDatabaseUrl("postgresql://u@h/db")).toBe("postgresql://u@h/db");
  });

  it("accepts a pasted psql command", () => {
    expect(normalizeDatabaseUrl("psql 'postgresql://u:p@h/db?sslmode=require'")).toBe(
      "postgresql://u:p@h/db?sslmode=verify-full",
    );
  });
});
