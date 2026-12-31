import { describe, expect, mock, test } from "bun:test";
import { render, screen, userEvent } from "@/test-utils/render";

const showToast = mock(() => {});
mock.module("@/components/toast-provider", () => ({ useToast: () => ({ showToast }) }));

describe("Clear All Results action", () => {
  test("requires the confirmation dialog and requests clear then refreshes", async () => {
    const { ClearAllResultsButton } = await import("./clear-all-results-button");
    const blFinderFetch = mock(async () => Response.json({ cleared: 3 }));
    const onFinished = mock(async () => {});
    render(<ClearAllResultsButton disabled={false} blFinderFetch={blFinderFetch} onFinished={onFinished} />);
    const button = screen.getByRole("button", { name: /Clear All Results/ });
    await userEvent.click(button);
    expect(blFinderFetch).not.toHaveBeenCalled();
    expect(screen.getByText(/including ignored and stale results, across all filters and old paths/)).toBeInTheDocument();
    expect(screen.getByText(/Media files and symlinks will not be changed/)).toBeInTheDocument();
    const confirmButtons = screen.getAllByRole("button", { name: /Clear All Results/ });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]!);
    expect(blFinderFetch).toHaveBeenCalledWith("/api/bl-finder/clear-results", expect.objectContaining({ body: JSON.stringify({ confirmed: true }) }));
    expect(onFinished).toHaveBeenCalled();
  });

  test("stays disabled while BL Finder is enabled or busy", async () => {
    const { ClearAllResultsButton } = await import("./clear-all-results-button");
    render(<ClearAllResultsButton disabled blFinderFetch={async () => Response.json({ cleared: 0 })} onFinished={() => {}} />);
    expect(screen.getByRole("button", { name: /Clear All Results/ })).toBeDisabled();
  });
});
