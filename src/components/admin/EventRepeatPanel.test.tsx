// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const refreshMock = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: refreshMock }) }));

import EventRepeatPanel from "./EventRepeatPanel";

/** Repeat an event every week/month/year from its admin edit view (recurring events, 2026-12-10). */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refreshMock.mockClear();
});

const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body });

function stubFetch(response: unknown) {
  const fetchMock = vi.fn().mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("EventRepeatPanel", () => {
  it("needs an end date before it creates anything", () => {
    render(<EventRepeatPanel eventId="e-1" />);
    expect((screen.getByRole("button", { name: "Create repeats" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends the chosen frequency, end date and link choice, then reports the result", async () => {
    const fetchMock = stubFetch(
      reply({ ok: true, created: ["e-2", "e-3"], skipped: [{ startDatetime: "2027-01-15T21:00:00.000Z", existingEventId: "e-9" }] }),
    );
    render(<EventRepeatPanel eventId="e-1" />);
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "monthly" } });
    fireEvent.change(screen.getByLabelText("Until (last date, included)"), { target: { value: "2027-06-30" } });
    fireEvent.click(screen.getByLabelText(/Also copy official, ticket and RA links/));
    fireEvent.click(screen.getByRole("button", { name: "Create repeats" }));

    expect(await screen.findByText("Created 2 events.")).toBeTruthy();
    expect(screen.getByText(/already listed as/).textContent).toContain("e-9");
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/events/e-1/repeat", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({
      frequency: "monthly",
      until: "2027-06-30",
      copyLinks: true,
    });
    expect(refreshMock).toHaveBeenCalled();
  });

  it("shows the server's error", async () => {
    stubFetch(reply({ error: "That would create more than 52 repeats — choose an earlier end date." }, false));
    render(<EventRepeatPanel eventId="e-1" />);
    fireEvent.change(screen.getByLabelText("Until (last date, included)"), { target: { value: "2030-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Create repeats" }));
    expect(await screen.findByText(/more than 52 repeats/)).toBeTruthy();
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
