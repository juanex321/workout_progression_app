import { afterEach, describe, expect, it } from "vitest";
import { getRest, startRest, stopRest } from "./restTimer";

describe("rest timer", () => {
  afterEach(() => stopRest());

  it("restarts on each log and only stops for its own muscle", () => {
    startRest("Chest", 1000);
    startRest("Chest", 5000);
    expect(getRest()).toEqual({ label: "Chest", startedAt: 5000 });
    stopRest("Back");
    expect(getRest()).not.toBeNull();
    stopRest("Chest");
    expect(getRest()).toBeNull();
  });
});
