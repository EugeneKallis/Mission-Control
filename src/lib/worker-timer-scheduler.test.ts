import { describe, expect, test } from "bun:test";
import { WORKER_REGISTRY } from "./worker-timer-scheduler";

describe("default scraper image health timer", () => {
  test("registers its independent daily 03:15 worker", () => {
    expect(WORKER_REGISTRY["scraper-image-health"]).toEqual({
      path: "src/workers/scraper-image-health.ts",
      description: "Checks saved scraper previews and removes confirmed broken-image rows",
      defaultCron: "15 3 * * *",
    });
  });
});
