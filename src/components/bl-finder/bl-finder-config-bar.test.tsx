import { describe, expect, mock, test } from "bun:test";
import { render, screen, userEvent } from "@/test-utils/render";
import type { BlFinderConfig } from "./bl-finder-types";

mock.module("@/components/toast-provider", () => ({ useToast: () => ({ showToast: () => {} }) }));

const config: BlFinderConfig = {
  enabled: true,
  intervalSec: 60,
  batchSize: 5,
  concurrency: 2,
  timeoutSec: 30,
  recheckAgeDays: 7,
  discoverIntervalSec: 1800,
  mediaDirs: ["special"],
  scanPath: "/fixture/alternate-zurg/special",
};

describe("BL Finder config bar", () => {
  test("saves the editable actual scan path with the existing config", async () => {
    const { BlFinderConfigBar } = await import("./bl-finder-config-bar");
    const saved = mock(() => {});
    let sent: unknown;
    const blFinderFetch = async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({ config: { ...config, scanPath: "/fixture/alternate-zurg/special/test" } });
    };
    render(<BlFinderConfigBar config={config} onSaved={saved} blFinderFetch={blFinderFetch} />);
    const field = screen.getByLabelText("Scan path (Zurg)");
    await userEvent.clear(field);
    await userEvent.type(field, "/fixture/alternate-zurg/special/test");
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    expect((sent as BlFinderConfig).scanPath).toBe("/fixture/alternate-zurg/special/test");
    expect(saved).toHaveBeenCalled();
  });
});
