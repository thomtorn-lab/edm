// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import DiscoveryQueue from "./DiscoveryQueue";
import type { DiscoveryQueueItem, Venue } from "@/lib/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

// The manual YouTube panel has its own tests (EventYoutubePanel.test.tsx);
// stubbed here to check only where and for which event it is shown.
vi.mock("./EventYoutubePanel", () => ({
  default: ({ eventId }: { eventId: string }) => <div data-testid="youtube-panel">{eventId}</div>,
}));
vi.mock("./EventSoundcloudPanel", () => ({
  default: ({ eventId }: { eventId: string }) => <div data-testid="soundcloud-panel">{eventId}</div>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PUMPEHUSET: Venue = {
  id: "v-pumpehuset",
  slug: "pumpehuset",
  name: "Pumpehuset",
  aliases: ["Pumpehuset Copenhagen", "The Pumpehuset"],
  address: "Studiestræde 52, 1554 København V",
  city: "Copenhagen",
  postalCode: "1554",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

const CULTURE_BOX: Venue = {
  id: "v-culture-box",
  slug: "culture-box",
  name: "Culture Box",
  aliases: ["Culturebox"],
  address: "Kronprinsessegade 54A, 1306 København K",
  city: "Copenhagen",
  postalCode: "1306",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

const VENUES = [PUMPEHUSET, CULTURE_BOX];

function makeItem(overrides: Partial<DiscoveryQueueItem> = {}): DiscoveryQueueItem {
  return {
    id: "dq-1",
    probableTitle: "Unknown Venue Night",
    probableStart: "2026-09-20T20:00:00.000Z",
    probableEnd: null,
    probableTicketUrl: null,
    probableOfficialEventUrl: null,
    probableResidentAdvisorUrl: null,
    description: null,
    probableFree: false,
    probableVenueName: "Suporama",
    probableSubVenue: null,
    sourceName: "src-ra-copenhagen",
    sourceUrl: "https://ra.co/events/1",
    sourceId: null,
    detectedLineup: ["DJ X"],
    predictedGenre: "techno",
    predictedSecondaryGenre: null,
    genreConfidence: "medium",
    suspectedDuplicateOfEventId: null,
    missingFields: ["venue (unresolved against registry)"],
    overallConfidence: "medium",
    status: "pending",
    holdReason: null,
    lastSeenAt: null,
    venueResolvedDecision: null,
    venueResolvedHoldReason: null,
    ...overrides,
  };
}

function openCreatePanel() {
  fireEvent.click(screen.getByRole("button", { name: "+ Create new venue" }));
}

describe("DiscoveryQueue — admin venue creation (held item, unknown venue)", () => {
  afterEach(cleanup);

  it("creates a genuinely new venue and selects it for publication without a page reload", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        created: true,
        venue: { ...PUMPEHUSET, id: "v-suporama", slug: "suporama", name: "Suporama", aliases: [] },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DiscoveryQueue items={[makeItem()]} venues={VENUES} />);
    openCreatePanel();

    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "Nørrebrogade 1" } });
    fireEvent.change(screen.getByLabelText("Postal code"), { target: { value: "2200" } });
    fireEvent.click(screen.getByRole("button", { name: "Create venue" }));

    await screen.findByRole("option", { name: "Suporama" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/venues",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "Suporama",
          address: "Nørrebrogade 1",
          city: "Copenhagen",
          postalCode: "2200",
          websiteUrl: undefined,
          confirmed: false,
        }),
      }),
    );
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("v-suporama");
    // The create panel closes and no full-page navigation/reload occurred —
    // only the local venue list and selection changed.
    expect(screen.queryByRole("button", { name: "Create venue" })).toBeNull();
  });

  it("shows a live hint and blocks creation when the typed name exactly matches an existing venue", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "culture box" })]} venues={VENUES} />);
    openCreatePanel();

    expect(screen.getByText(/Matches existing venue.*Culture Box/)).toBeTruthy();
    const createButton = screen.getByRole("button", { name: "Create venue" }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
  });

  it("shows a live hint when the typed name matches an existing alias", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: null })]} venues={VENUES} />);
    openCreatePanel();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Culturebox" } });
    expect(screen.getByText(/Matches existing venue.*Culture Box/)).toBeTruthy();
  });
});

describe("DiscoveryQueue — Byhaven / Culture Box room safety (no accidental standalone venue)", () => {
  afterEach(cleanup);

  it("requires explicit confirmation before creating a standalone 'Byhaven' venue", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ error: "Byhaven is part of Pumpehuset, not a standalone venue.", needsConfirmation: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, created: true, venue: { ...PUMPEHUSET, id: "v-byhaven-2", slug: "byhaven-2", name: "Byhaven" } }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Byhaven" })]} venues={VENUES} />);
    openCreatePanel();
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "Some other address" } });
    fireEvent.change(screen.getByLabelText("Postal code"), { target: { value: "2200" } });

    // Live warning shown before any submission.
    expect(screen.getByText(/sub-area\/room of an existing venue/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create venue" }));
    await screen.findByText(/Byhaven is part of Pumpehuset/);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/admin/venues",
      expect.objectContaining({ body: expect.stringContaining('"confirmed":false') }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Yes, this is a genuinely different venue/ }));
    await screen.findByRole("option", { name: "Byhaven" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/admin/venues",
      expect.objectContaining({ body: expect.stringContaining('"confirmed":true') }),
    );
  });

  it("requires explicit confirmation before creating a standalone 'Black Box' or 'Red Box' venue", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: null })]} venues={VENUES} />);
    openCreatePanel();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Black Box" } });
    expect(screen.getByText(/sub-area\/room of an existing venue/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Red Box" } });
    expect(screen.getByText(/sub-area\/room of an existing venue/)).toBeTruthy();
  });
});

describe("DiscoveryQueue — failure handling", () => {
  afterEach(cleanup);

  it("shows a clear error and keeps the form open when venue creation fails outright", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: "Postal code is required." }) }),
    );
    render(<DiscoveryQueue items={[makeItem()]} venues={VENUES} />);
    openCreatePanel();
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "Somewhere" } });
    fireEvent.change(screen.getByLabelText("Postal code"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create venue" }));

    const alert = await screen.findByText("Postal code is required.");
    expect(alert).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create venue" })).toBeTruthy();
  });

  it("surfaces a network error without losing the entered form data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    render(<DiscoveryQueue items={[makeItem()]} venues={VENUES} />);
    openCreatePanel();
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "Somewhere" } });
    fireEvent.change(screen.getByLabelText("Postal code"), { target: { value: "2200" } });
    fireEvent.click(screen.getByRole("button", { name: "Create venue" }));

    await screen.findByText("Network error.");
    expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe("Somewhere");
  });
});

describe("DiscoveryQueue — normal existing-venue publication unchanged", () => {
  afterEach(cleanup);

  it("still resolves and publishes against an existing venue without touching the create-venue flow", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, eventId: "e-1" }) });
    vi.stubGlobal("fetch", fetchMock);

    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("v-culture-box");

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/admin/discovery/dq-1/publish", expect.objectContaining({ method: "POST" })));
  });
});

describe("DiscoveryQueue — suspected-duplicate review (admin Discovery Queue cleanup quality audit, 2026-09-06 — a suspected duplicate must never look like an ordinary publish candidate)", () => {
  afterEach(cleanup);

  it("shows a visible duplicate warning linking the suspected canonical event, and offers Merge as the primary action ahead of Publish", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ suspectedDuplicateOfEventId: "e-4c727907" })]} venues={VENUES} />);

    expect(screen.getByText(/Possible duplicate of/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /event e-4c727907/ }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/admin#event-e-4c727907");

    const mergeButton = screen.getByRole("button", { name: "Merge into e-4c727907" });
    const publishButton = screen.getByRole("button", { name: "Publish as new anyway" });
    // Merge appears before Publish in document order — the primary action for a suspected duplicate.
    expect(mergeButton.compareDocumentPosition(publishButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the plain 'Publish' label and no duplicate warning when there is no suspected duplicate", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ suspectedDuplicateOfEventId: null })]} venues={VENUES} />);

    expect(screen.queryByText(/Possible duplicate of/)).toBeNull();
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Merge into/ })).toBeNull();
  });
});

describe("DiscoveryQueue — post-save button state (admin/manual-event work package, 2026-08-24)", () => {
  afterEach(cleanup);

  it("re-enables Edit/Publish/Ignore after a successful action, without a page reload (regression: busy never reset on the success path)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    const ignoreButton = screen.getByRole("button", { name: "Ignore" }) as HTMLButtonElement;
    fireEvent.click(ignoreButton);
    await vi.waitFor(() => expect(ignoreButton.disabled).toBe(false));

    const editButton = screen.getByRole("button", { name: "Edit" }) as HTMLButtonElement;
    expect(editButton.disabled).toBe(false);
    fireEvent.click(editButton); // proves it's genuinely clickable, not just non-disabled in the DOM
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("also re-enables buttons after a failed action (already worked before this fix, still holds)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: "nope" }) }));
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    const ignoreButton = screen.getByRole("button", { name: "Ignore" }) as HTMLButtonElement;
    fireEvent.click(ignoreButton);
    await screen.findByText("nope");
    expect(ignoreButton.disabled).toBe(false);
  });
});

describe("DiscoveryQueue — typed date entry (admin/manual-event work package, 2026-08-24 — the real Kaj manual-add bug)", () => {
  afterEach(cleanup);

  it("does not silently save while leaving the date missing when the date input ends up empty after being touched (an incomplete typed entry, real browser behavior)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableStart: null, probableVenueName: "Culture Box", missingFields: ["date"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dateInput = screen.getByLabelText("Date & time");
    // A native datetime-local input reports value="" for any incomplete
    // typed entry — simulate a real interaction (a value change, so the
    // touched flag genuinely flips) landing back on an incomplete value.
    fireEvent.change(dateInput, { target: { value: "2026-09-20T20:00" } });
    fireEvent.change(dateInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/isn't a complete, valid date/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    // The edit form must stay open so the admin can fix it, not silently close.
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("saves normally when a complete date is entered via the picker (unaffected by the new validation)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableStart: null, probableVenueName: "Culture Box", missingFields: ["date"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Date & time"), { target: { value: "2026-09-20T20:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/discovery/dq-1",
        expect.objectContaining({
          method: "PATCH",
          body: expect.stringContaining('"probableStart"'),
        }),
      ),
    );
  });

  it("does not block saving other fields when the date was never touched at all (still genuinely unset, not a failed attempt)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableStart: null, probableVenueName: "Culture Box", missingFields: ["date"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Updated Title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  });
});

describe("DiscoveryQueue — End time / Ticket URL / FREE fields in the real pre-publish editor (correction item 1, 2026-08-24)", () => {
  afterEach(cleanup);

  it("lets an admin add an end time, ticket URL, and mark an event free on a candidate that had none of these — before it is ever published — and sends all three in the PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/End time/), { target: { value: "2026-09-21T02:00" } });
    fireEvent.change(screen.getByLabelText(/Ticket URL/), { target: { value: "https://tickets.example.com/kaj" } });
    fireEvent.click(screen.getByLabelText(/Free entry/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/discovery/dq-1",
        expect.objectContaining({
          method: "PATCH",
          body: expect.stringContaining('"probableTicketUrl":"https://tickets.example.com/kaj"'),
        }),
      ),
    );
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    // Copenhagen wall-clock time (CEST, UTC+2), whatever the browser timezone.
    expect(patch.probableEnd).toBe("2026-09-21T00:00:00.000Z");
    expect(patch.probableTicketUrl).toBe("https://tickets.example.com/kaj");
    expect(patch.probableFree).toBe(true);
  });

  // Regression (MODULE / Den Anden Side time-shift, 2026-11-06): the editor
  // used to pre-fill the UTC hour and save it back as Copenhagen time, so any
  // save (e.g. only setting a genre) moved the event 1h earlier in winter
  // time and 2h in summer time.
  it.each([
    ["winter time (CET)", "2026-11-06T22:59:00.000Z", "2026-11-07T07:00:00.000Z", "2026-11-06T23:59"],
    ["summer time (CEST)", "2026-09-12T21:59:00.000Z", "2026-09-13T06:00:00.000Z", "2026-09-12T23:59"],
  ])("shows Copenhagen time and leaves start/end unchanged when saving genre, title and other fields — %s", async (_label, start, end, shown) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box", probableStart: start, probableEnd: end })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Date & time/) as HTMLInputElement).value).toBe(shown);
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "house" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Renamed night" } });
    fireEvent.click(screen.getByLabelText(/Free entry/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const { patch } = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(patch.predictedGenre).toBe("house");
    expect(patch.probableTitle).toBe("Renamed night");
    // Sent unchanged, so the server's changed/unchanged split records no time override.
    expect(patch.probableStart).toBe(start);
    expect(patch.probableEnd).toBe(end);
  });

  it("pre-fills End time, Ticket URL, and FREE from the candidate's existing values when opening the editor (e.g. already extracted by the admin 'Add event from URL' tool for 'Kaj - Din ven i solen')", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(
      <DiscoveryQueue
        items={[
          makeItem({
            probableVenueName: "Culture Box",
            probableEnd: "2026-09-21T02:00:00.000Z",
            probableTicketUrl: "https://tickets.example.com/kaj",
            probableFree: true,
          }),
        ]}
        venues={VENUES}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Ticket URL/) as HTMLInputElement).value).toBe("https://tickets.example.com/kaj");
    expect((screen.getByLabelText(/Free entry/) as HTMLInputElement).checked).toBe(true);
    // 02:00 UTC is 04:00 in Copenhagen (CEST) — the field shows Danish local time.
    expect((screen.getByLabelText(/End time/) as HTMLInputElement).value).toBe("2026-09-21T04:00");
  });

  it("leaves end time out of the patch (never sends a corrupted value) when it was never touched and the candidate never had one", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Ticket URL/), { target: { value: "https://tickets.example.com/kaj" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    expect(patch).not.toHaveProperty("probableEnd");
  });
});

describe("DiscoveryQueue — Official Event URL field (admin + public link integrity, 2026-09-08 — this field previously did not exist at all, so an admin could never add it before publish)", () => {
  afterEach(cleanup);

  it("lets an admin add an Official Event URL on a candidate that had none — before it is ever published — and sends it in the PATCH alongside Ticket URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Official event URL/), { target: { value: "https://real-official-venue.dk/event/xyz" } });
    fireEvent.change(screen.getByLabelText(/Ticket URL/), { target: { value: "https://tickets.example.com/kaj" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    expect(patch.probableOfficialEventUrl).toBe("https://real-official-venue.dk/event/xyz");
    expect(patch.probableTicketUrl).toBe("https://tickets.example.com/kaj");
  });

  it("pre-fills Official Event URL from the candidate's existing value when opening the editor", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(
      <DiscoveryQueue
        items={[makeItem({ probableVenueName: "Culture Box", probableOfficialEventUrl: "https://real-official-venue.dk/event/xyz" })]}
        venues={VENUES}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Official event URL/) as HTMLInputElement).value).toBe("https://real-official-venue.dk/event/xyz");
  });

  it("rejects a non-http(s) Official Event URL client-side, same rule as Ticket URL, and does not call fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Official event URL/), { target: { value: "not a url" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/Official event URL isn't a valid/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows an Official event link in the row summary only when one is known, alongside Source and Tickets", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(
      <DiscoveryQueue
        items={[makeItem({ probableOfficialEventUrl: "https://real-official-venue.dk/event/xyz", probableTicketUrl: "https://tickets.example.com/1" })]}
        venues={VENUES}
      />,
    );
    expect((screen.getByRole("link", { name: "Official event" }) as HTMLAnchorElement).href).toBe("https://real-official-venue.dk/event/xyz");
    expect((screen.getByRole("link", { name: "Tickets" }) as HTMLAnchorElement).href).toBe("https://tickets.example.com/1");
  });
});

describe("DiscoveryQueue — row info (admin Discovery Queue cleanup, Section 7)", () => {
  it("shows the candidate's date and time so an admin can decide without opening Edit", () => {
    render(<DiscoveryQueue items={[makeItem({ probableStart: "2026-09-20T20:00:00.000Z" })]} venues={VENUES} />);
    expect(screen.getByText(/2026/)).toBeTruthy();
    // formatTimeLabel renders Copenhagen local time as HH:MM.
    expect(screen.getByText(/\d{2}:\d{2}/)).toBeTruthy();
  });

  it("shows 'Date unresolved' rather than nothing when probableStart is null", () => {
    render(<DiscoveryQueue items={[makeItem({ probableStart: null })]} venues={VENUES} />);
    expect(screen.getByText(/Date unresolved/)).toBeTruthy();
  });

  it("links to the source page, and to the ticket URL only when one is known", () => {
    render(
      <DiscoveryQueue
        items={[makeItem({ sourceUrl: "https://ra.co/events/1", probableTicketUrl: "https://tickets.example.com/1" })]}
        venues={VENUES}
      />,
    );
    expect((screen.getByRole("link", { name: "Source" }) as HTMLAnchorElement).href).toBe("https://ra.co/events/1");
    expect((screen.getByRole("link", { name: "Tickets" }) as HTMLAnchorElement).href).toBe("https://tickets.example.com/1");
  });

  it("omits the Tickets link when no ticket URL is known", () => {
    render(<DiscoveryQueue items={[makeItem({ probableTicketUrl: null })]} venues={VENUES} />);
    expect(screen.queryByRole("link", { name: "Tickets" })).toBeNull();
  });
});

describe("DiscoveryQueue — unified event create/edit model (2026-09-08): description, sub-venue, Resident Advisor URL now editable before publish", () => {
  afterEach(cleanup);

  it("lets an admin add a description, sub-venue and Resident Advisor URL on a candidate that had none, and sends them all in the PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "VEGA" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "A night of raw techno." } });
    fireEvent.change(screen.getByLabelText(/Room \/ sub-venue/), { target: { value: "Store VEGA" } });
    fireEvent.change(screen.getByLabelText(/Resident Advisor URL/), { target: { value: "https://ra.co/events/123" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    expect(patch.description).toBe("A night of raw techno.");
    expect(patch.probableSubVenue).toBe("Store VEGA");
    expect(patch.probableResidentAdvisorUrl).toBe("https://ra.co/events/123");
  });

  it("pre-fills description and Resident Advisor URL from the candidate's existing value when opening the editor", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(
      <DiscoveryQueue
        items={[makeItem({ description: "Existing description.", probableResidentAdvisorUrl: "https://ra.co/events/456" })]}
        venues={VENUES}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Description/) as HTMLTextAreaElement).value).toBe("Existing description.");
    expect((screen.getByLabelText(/Resident Advisor URL/) as HTMLInputElement).value).toBe("https://ra.co/events/456");
  });

  it("rejects a non-http(s) Resident Advisor URL client-side, same rule as Official Event/Ticket URL, and does not call fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "VEGA" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Resident Advisor URL/), { target: { value: "not a url" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/Resident Advisor URL isn't a valid/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a Resident Advisor link in the row summary only when one is known", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ probableResidentAdvisorUrl: "https://ra.co/events/789" })]} venues={VENUES} />);
    expect((screen.getByRole("link", { name: "Resident Advisor" }) as HTMLAnchorElement).href).toBe("https://ra.co/events/789");
  });

  it("shows the description in the row summary when known", () => {
    render(<DiscoveryQueue items={[makeItem({ description: "A night of raw techno." })]} venues={VENUES} />);
    expect(screen.getByText("A night of raw techno.")).toBeTruthy();
  });
});

describe("DiscoveryQueue — two-genre support (2026-10-06)", () => {
  afterEach(cleanup);

  it("shows only one genre in the row summary when no secondary genre is set", () => {
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: null })]} venues={VENUES} />);
    const genreLine = screen.getByText(/Genre:/);
    expect(genreLine.textContent).toBe("Genre: Techno (medium)");
  });

  it("shows both genres in the row summary when a secondary genre is set", () => {
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: "house" })]} venues={VENUES} />);
    expect(screen.getByText(/Genre: Techno \(medium\) \+ House/)).toBeTruthy();
  });

  it("pre-fills the secondary genre select from the candidate's existing value when opening the editor", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: "house" })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Secondary genre/) as HTMLSelectElement).value).toBe("house");
  });

  it("the secondary genre select excludes whatever the primary genre currently shows — duplicate selection is structurally impossible", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: null })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const options = Array.from((screen.getByLabelText(/Secondary genre/) as HTMLSelectElement).options).map((o) => o.value);
    expect(options).not.toContain("techno");
    expect(options).toContain("house");
  });

  it("saving a selected secondary genre sends predictedSecondaryGenre in the PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Secondary genre/), { target: { value: "house" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    expect(patch.predictedSecondaryGenre).toBe("house");
  });

  it.each([
    ["techno", "melodic-techno"],
    ["melodic-techno", "techno"],
  ])("a main genre and its own subgenre can be selected and saved in either order: %s + %s", async (primary, secondary) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "house", predictedSecondaryGenre: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: primary } });
    const select = screen.getByLabelText(/Secondary genre/) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toContain(secondary);
    fireEvent.change(select, { target: { value: secondary } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const { patch } = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(patch).toMatchObject({ predictedGenre: primary, predictedSecondaryGenre: secondary });
  });

  it("removing a previously-set secondary genre ('None') sends predictedSecondaryGenre: null", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: "house" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Secondary genre/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, options] = fetchMock.mock.calls[0];
    const { patch } = JSON.parse((options as { body: string }).body);
    expect(patch.predictedSecondaryGenre).toBeNull();
  });

  it(
    "never sends a duplicate genre even if the primary genre is changed to match the already-selected secondary genre " +
      "— same save-time guard as EventManager's own primary/secondary save path",
    async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
      vi.stubGlobal("fetch", fetchMock);
      render(<DiscoveryQueue items={[makeItem({ predictedGenre: "techno", predictedSecondaryGenre: "house" })]} venues={VENUES} />);

      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      // The secondary select's own options already exclude whatever the
      // primary select currently shows, so this scenario can't be driven
      // through the UI directly — this proves the save-time computation
      // itself never emits a duplicate, in case a future caller ever sets
      // these two state values out of step.
      fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "house" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [, options] = fetchMock.mock.calls[0];
      const { patch } = JSON.parse((options as { body: string }).body);
      expect(patch.predictedGenre).toBe("house");
      expect(patch.predictedSecondaryGenre).toBeNull();
    },
  );
});

describe("DiscoveryQueue — editor re-opens with the saved data after a failed publish (no page reload)", () => {
  afterEach(cleanup);

  // Real flow: Analyze creates the row (it mounts with Analyze's values),
  // the admin corrects fields in the Analyze panel and saves (PATCH +
  // router.refresh() hands this row a NEW item prop with the saved values),
  // Publish then fails, and Edit is clicked without reloading /admin.
  const analyzed = makeItem({ probableTitle: "Analyzed title", description: null, detectedLineup: [], probableTicketUrl: null, probableVenueName: "Culture Box" });
  const saved = makeItem({
    probableTitle: "Saved title",
    description: "Saved description.",
    detectedLineup: ["DJ A", "DJ B"],
    probableTicketUrl: "https://tickets.example/1",
    probableVenueName: "Culture Box",
  });

  it("shows the refreshed (saved) values in the editor, not the values the row first mounted with", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: "Publish blocked" }) }));
    const { rerender } = render(<DiscoveryQueue items={[analyzed]} venues={VENUES} />);
    rerender(<DiscoveryQueue items={[saved]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await screen.findByText("Publish blocked");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Saved title");
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Saved description.");
    expect((screen.getByLabelText(/Artists \/ lineup/) as HTMLInputElement).value).toBe("DJ A, DJ B");
    expect((screen.getByLabelText("Ticket URL") as HTMLInputElement).value).toBe("https://tickets.example/1");
  });

  it("keeps the admin's in-progress typing when a refresh arrives while the editor is open", () => {
    vi.stubGlobal("fetch", vi.fn());
    const { rerender } = render(<DiscoveryQueue items={[analyzed]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Typing…" } });
    rerender(<DiscoveryQueue items={[saved]} venues={VENUES} />);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Typing…");
  });
});

describe("DiscoveryQueue — manual YouTube choice right after publishing", () => {
  afterEach(cleanup);

  it("shows the existing YouTube panel for the event the publish created", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, eventId: "e-new" }) }));
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);
    expect(screen.queryByTestId("youtube-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect((await screen.findByTestId("youtube-panel")).textContent).toBe("e-new");
    expect(screen.getByTestId("soundcloud-panel").textContent).toBe("e-new");
  });

  it("keeps the panel when the published item was the last one in the queue", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, eventId: "e-new" }) }));
    const { rerender } = render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await screen.findByTestId("youtube-panel");
    rerender(<DiscoveryQueue items={[]} venues={VENUES} />); // the refresh removes the published row
    expect(screen.getByTestId("youtube-panel").textContent).toBe("e-new");
    expect(screen.getByText(/Queue is empty/)).toBeTruthy();
  });

  it("shows no panel when publishing fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Publish failed" }) }));
    render(<DiscoveryQueue items={[makeItem({ probableVenueName: "Culture Box" })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await screen.findByText("Publish failed");
    expect(screen.queryByTestId("youtube-panel")).toBeNull();
    expect(screen.queryByTestId("soundcloud-panel")).toBeNull();
  });
});
