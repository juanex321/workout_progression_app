import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, isTransientError } from "@/lib/api";
import { proxy } from "./proxy";

const request = (path: string, key?: string) =>
  new NextRequest(`https://app.test${path}`, { headers: key ? { "x-app-key": key } : {} });

describe("proxy", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("lets everything through when no key is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_KEY", "");
    expect(proxy(request("/api/sets/save")).status).toBe(200);
  });

  it("requires the key on the API, except the health check", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_KEY", "secret");
    expect(proxy(request("/api/sets/save")).status).toBe(401);
    expect(proxy(request("/api/sets/save", "wrong")).status).toBe(401);
    expect(proxy(request("/api/sets/save", "secret")).status).toBe(200);
    expect(proxy(request("/api/health")).status).toBe(200);
  });

  it("makes the offline outbox keep, not drop, writes refused for a missing key", () => {
    expect(isTransientError(new ApiError(401, "Unauthorized"))).toBe(true);
    expect(isTransientError(new ApiError(422, "bad"))).toBe(false);
  });
});
