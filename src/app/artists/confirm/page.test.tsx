// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/artistAlerts", () => ({ getPendingConfirmation: vi.fn() }));
vi.mock("@/lib/artistAlerts/tokens", () => ({ isWellFormedToken: () => true }));

const { getPendingConfirmation } = await import("@/db/artistAlerts");
const { default: ConfirmArtistAlertsPage } = await import("./page");

const renderPage = async () => render(await ConfirmArtistAlertsPage({ searchParams: Promise.resolve({ token: "t" }) }));

afterEach(cleanup);

describe("/artists/confirm", () => {
  it("lists each artist on its own line under the label, without commas, and still confirms exactly those", async () => {
    vi.mocked(getPendingConfirmation).mockResolvedValue([
      { id: "art_1", displayName: "Ben Klock" },
      { id: "art_2", displayName: "Kaj" },
    ]);
    const { container } = await renderPage();
    expect(screen.getByText("Artists:")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Ben Klock", "Kaj"]);
    expect(container.querySelector<HTMLInputElement>('input[name="artists"]')?.value).toBe("art_1,art_2");
  });

  it("shows no artist list when nothing is waiting", async () => {
    vi.mocked(getPendingConfirmation).mockResolvedValue([]);
    await renderPage();
    expect(screen.queryByText("Artists:")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });
});
