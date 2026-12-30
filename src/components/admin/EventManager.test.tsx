// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import EventManager from "./EventManager";
import type { EventWithVenue } from "@/lib/queries";
import type { Venue } from "@/lib/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

// The edit view's YouTube panel loads its own state with fetch; it has its
// own tests (EventYoutubePanel.test.tsx) and is stubbed here so the fetch
// assertions below only see the event form's own requests.
vi.mock("./EventYoutubePanel", () => ({ default: ({ eventId }: { eventId: string }) => <div data-testid="youtube-panel">{eventId}</div> }));
vi.mock("./EventSoundcloudPanel", () => ({ default: ({ eventId }: { eventId: string }) => <div data-testid="soundcloud-panel">{eventId}</div> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CULTURE_BOX: Venue = {
  id: "v-culture-box",
  slug: "culture-box",
  name: "Culture Box",
  aliases: [],
  address: "Kronprinsessegade 54A, 1306 København K",
  city: "Copenhagen",
  postalCode: "1306",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

const VENUES = [CULTURE_BOX];

function makeEvent(overrides: Partial<EventWithVenue> = {}): EventWithVenue {
  return {
    id: "e-1",
    title: "Kaj - Din ven i solen",
    slug: "kaj-din-ven-i-solen-e-1",
    description: null,
    artists: ["Kaj"],
    startDatetime: "2026-09-20T20:00:00.000Z",
    endDatetime: null,
    timezone: "Europe/Copenhagen",
    venueId: "v-culture-box",
    subVenue: null,
    primaryGenre: "techno",
    subgenres: ["techno"],
    genreConfidence: "high",
    officialEventUrl: null,
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    otherSourceUrls: [],
    imageUrl: null,
    priceFrom: null,
    currency: null,
    soldOut: false,
    cancelled: false,
    postponed: false,
    dateChanged: false,
    timeChanged: false,
    published: true,
    adminUnpublishReason: null,
    adminUnpublishNote: null,
    adminUnpublishedAt: null,
    sourceCancelledAt: null,
    sourceCancelledBySourceId: null,
    sourceCancellationEvidence: null,
    manualOverride: false,
    overriddenFields: [],
    confidence: "high",
    canonicalSourceId: null,
    createdAt: "2026-08-20T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    lastSourceCheck: null,
    lastChanged: null,
    venue: CULTURE_BOX,
    ...overrides,
  };
}

describe("EventManager — post-save button state (admin/manual-event work package, 2026-08-24)", () => {
  afterEach(cleanup);

  it("re-enables Edit/Hide after a successful save, without a page reload (regression: busy never reset on the success path)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (corrected)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const editButton = await screen.findByRole("button", { name: "Edit" });
    expect((editButton as HTMLButtonElement).disabled).toBe(false);
    // Genuinely clickable again, not just non-disabled in the DOM.
    fireEvent.click(editButton);
    expect(screen.getByRole("button", { name: /Save/ })).toBeTruthy();
  });

  it("re-enables Unpublish/confirm after use, and it works a second time in the same session", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "duplicate" } });
    const confirmButton = screen.getByRole("button", { name: "Confirm unpublish" }) as HTMLButtonElement;
    fireEvent.click(confirmButton);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Confirmation panel closes and the Unpublish button reappears once the
    // request settles — proves busy/confirmingUnpublish were both reset.
    const reopenButton = await screen.findByRole("button", { name: "Unpublish" });

    // Re-open the confirmation panel and confirm a second time — would be
    // permanently disabled/stuck before this fix.
    fireEvent.click(reopenButton);
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "duplicate" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm unpublish" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe("EventManager — admin unpublish + Publish Again (admin unpublish/cancellation safety, 2026-09-06)", () => {
  afterEach(cleanup);

  it("clicking Unpublish opens a reason-selection confirmation before anything is sent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    expect(screen.getByRole("combobox", { name: "Reason" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Cancel dismisses the confirmation without calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("combobox", { name: "Reason" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("has no preselected reason: the dialog opens on a placeholder and Confirm unpublish is disabled until a reason is chosen", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    const select = screen.getByRole("combobox", { name: "Reason" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.getByRole("option", { name: "Choose a reason…" })).toBeTruthy();
    const confirmButton = screen.getByRole("button", { name: "Confirm unpublish" }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    fireEvent.click(confirmButton);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps every existing reason selectable, and enables Confirm unpublish once one is chosen", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    for (const label of ["Cancelled", "Irrelevant", "Duplicate", "Incorrect data", "Other"]) {
      expect(screen.getByRole("option", { name: label })).toBeTruthy();
    }
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "irrelevant" } });
    expect((screen.getByRole("button", { name: "Confirm unpublish" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("posts the reason the admin actually chose (not a default)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "duplicate" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm unpublish" }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1/unpublish",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ reason: "duplicate", note: null }) }),
      ),
    );
  });

  it("Cancel clears the chosen reason, so reopening the dialog requires choosing again", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    expect((screen.getByRole("combobox", { name: "Reason" }) as HTMLSelectElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Confirm unpublish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a completed unpublish clears the reason, so the next unpublish requires choosing again", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "cancelled" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm unpublish" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: "Unpublish" }));
    expect((screen.getByRole("combobox", { name: "Reason" }) as HTMLSelectElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Confirm unpublish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Confirm unpublish posts the selected reason (and null note by default) to /unpublish", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "cancelled" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm unpublish" }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1/unpublish",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ reason: "cancelled", note: null }) }),
      ),
    );
  });

  it("Confirm unpublish trims and posts an optional note", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Reason" }), { target: { value: "cancelled" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "  promoter confirmed by email  " } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm unpublish" }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1/unpublish",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ reason: "cancelled", note: "promoter confirmed by email" }),
        }),
      ),
    );
  });

  it("shows UNPUBLISHED BY ADMIN with the reason for an admin-unpublished event, and offers Publish again instead of Unpublish", () => {
    render(
      <EventManager
        events={[makeEvent({ published: false, adminUnpublishReason: "cancelled", adminUnpublishedAt: "2026-09-06T00:00:00.000Z" })]}
        venues={VENUES}
      />,
    );

    expect(screen.getByText(/Unpublished by admin.*cancelled/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Unpublish" })).toBeNull();
  });

  it("Publish again clears the admin override via /publish", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <EventManager
        events={[makeEvent({ published: false, adminUnpublishReason: "cancelled", adminUnpublishedAt: "2026-09-06T00:00:00.000Z" })]}
        venues={VENUES}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish again" }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/events/e-1/publish", expect.objectContaining({ method: "POST" })),
    );
  });

  it("an ordinary (non-admin) unpublished event still shows [hidden] and offers Publish again, with no admin-unpublished label", () => {
    render(<EventManager events={[makeEvent({ published: false })]} venues={VENUES} />);

    expect(screen.getByText("[hidden]")).toBeTruthy();
    expect(screen.queryByText(/Unpublished by admin/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Publish again" })).toBeTruthy();
  });
});

describe("EventManager — source-driven cancellation (2026-09-07)", () => {
  afterEach(cleanup);

  it("shows a 'Cancelled by source' label with evidence and timestamp, and offers 'Override & publish' instead of 'Publish again'", () => {
    render(
      <EventManager
        events={[
          makeEvent({
            published: false,
            sourceCancelledAt: "2026-09-06T09:00:00.000Z",
            sourceCancelledBySourceId: "src-poolen",
            sourceCancellationEvidence: 'Poolen status badge "Aflyst"',
          }),
        ]}
        venues={VENUES}
      />,
    );

    expect(screen.getByText(/Cancelled by source.*Aflyst/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Override & publish" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish again" })).toBeNull();
  });

  it("Override & publish calls the dedicated override-cancellation route, not /publish", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <EventManager
        events={[
          makeEvent({
            published: false,
            sourceCancelledAt: "2026-09-06T09:00:00.000Z",
            sourceCancelledBySourceId: "src-poolen",
            sourceCancellationEvidence: "aflyst",
          }),
        ]}
        venues={VENUES}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Override & publish" }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1/override-cancellation",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("admin-unpublished always takes precedence over a stale source-cancellation trace — shows the admin panel and Publish again, not the source-cancelled one", () => {
    render(
      <EventManager
        events={[
          makeEvent({
            published: false,
            adminUnpublishReason: "cancelled",
            adminUnpublishedAt: "2026-09-06T00:00:00.000Z",
            sourceCancelledAt: "2026-09-05T09:00:00.000Z",
            sourceCancelledBySourceId: "src-poolen",
            sourceCancellationEvidence: "aflyst",
          }),
        ]}
        venues={VENUES}
      />,
    );

    expect(screen.getByText(/Unpublished by admin/i)).toBeTruthy();
    expect(screen.queryByText(/Cancelled by source/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Publish again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Override & publish" })).toBeNull();
  });

  it("a published event with no source-cancellation trace shows neither label", () => {
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);
    expect(screen.queryByText(/Cancelled by source/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Override & publish" })).toBeNull();
  });
});

describe("EventManager — end time (admin/manual-event work package, 2026-08-24)", () => {
  afterEach(cleanup);

  it("persists a newly-set end time through the existing admin edit PATCH, supporting an overnight end (later calendar date)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ startDatetime: "2026-09-20T22:00:00.000Z" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/End time/), { target: { value: "2026-09-21T06:00" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1",
        expect.objectContaining({ method: "PATCH", body: expect.stringContaining('"endDatetime"') }),
      ),
    );
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.endDatetime).toBe("2026-09-21T04:00:00.000Z"); // 06:00 Copenhagen (CEST)
  });

  it("never invents an end time when the field is left untouched", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (v2)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("endDatetime");
  });

  it("blocks save with a clear error when a touched end time ends up incomplete/invalid, mirroring the discovery-queue date fix", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ endDatetime: "2026-09-21T04:00:00.000Z" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const endInput = screen.getByLabelText(/End time/);
    fireEvent.change(endInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    expect(await screen.findByText(/isn't a complete, valid date/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("EventManager — explicit end-time clear", () => {
  afterEach(cleanup);

  it("lets an existing end time be removed with the Clear end time button, sending endDatetime: null", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ endDatetime: "2026-09-21T04:00:00.000Z" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear end time" }));
    expect((screen.getByLabelText(/End time/) as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.patch.endDatetime).toBeNull();
  });
});

describe("EventManager — FREE (admin/manual-event work package, 2026-08-24)", () => {
  afterEach(cleanup);

  it("sets the existing canonical priceFrom=0 representation when Free is checked, using the existing public FREE convention", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ priceFrom: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Free entry/ }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.priceFrom).toBe(0);
  });

  it("never infers FREE merely because ticketUrl is absent — unchecked and no prior free flag means no priceFrom patch at all", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ ticketUrl: null, priceFrom: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (v3)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("priceFrom");
  });

  it("preserves an existing real price when Free is left unchecked (never invents a new price architecture)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ priceFrom: 150, currency: "DKK" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (v4)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("priceFrom");
  });

  it("clears priceFrom back to null (not a new default) when Free is unchecked after previously being free", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ priceFrom: 0 })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Free entry/ })); // was checked (priceFrom 0), now unchecking
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.priceFrom).toBeNull();
  });

  it("adds an Official Event URL where none existed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ officialEventUrl: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Official event URL"), { target: { value: "https://venue.example.com/events/night" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.officialEventUrl).toBe("https://venue.example.com/events/night");
  });

  it("edits an existing Official Event URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ officialEventUrl: "https://venue.example.com/old" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Official event URL"), { target: { value: "https://venue.example.com/corrected" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.officialEventUrl).toBe("https://venue.example.com/corrected");
  });

  it("clears an Official Event URL back to null", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ officialEventUrl: "https://venue.example.com/old" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Official event URL"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.officialEventUrl).toBeNull();
  });

  it("edits an existing Ticket URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ ticketUrl: "https://tickets.example.com/old" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Ticket URL"), { target: { value: "https://tickets.example.com/updated" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.ticketUrl).toBe("https://tickets.example.com/updated");
  });

  it("clears a Ticket URL back to null", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ ticketUrl: "https://tickets.example.com/old" })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Ticket URL"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.ticketUrl).toBeNull();
  });

  it("blocks save with an inline error on a malformed Official Event URL, never calling fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ officialEventUrl: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Official event URL"), { target: { value: "not a url" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    expect(await screen.findByText(/Official event URL isn't a valid/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks save with an inline error on a malformed Ticket URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ ticketUrl: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Ticket URL"), { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    expect(await screen.findByText(/Ticket URL isn't a valid/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("editing event A's Official Event URL never touches event B", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <EventManager
        events={[
          makeEvent({ id: "e-A", slug: "a", officialEventUrl: null }),
          makeEvent({ id: "e-B", slug: "b", title: "Other Night", officialEventUrl: null }),
        ]}
        venues={VENUES}
      />,
    );

    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[0]);
    fireEvent.change(screen.getByLabelText("Official event URL"), { target: { value: "https://a.example.com" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save/ })[0]);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/admin/events/e-A");
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.officialEventUrl).toBe("https://a.example.com");
  });

  it("Ticket URL still works and can coexist with Free in the data model (Tickets link takes rendering precedence — see src/lib/links.ts's showFreeCta)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ ticketUrl: null, priceFrom: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Ticket URL"), { target: { value: "https://billet.example.com/e/1" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Free entry/ })); // also mark Free — both fields set at once
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.ticketUrl).toBe("https://billet.example.com/e/1");
    expect(body.patch.priceFrom).toBe(0);
  });
});

describe("EventManager — Sold out / Cancelled / Postponed (event lifecycle/status handling, 2026-08-28)", () => {
  afterEach(cleanup);

  it("sends soldOut in the patch only when toggled on", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Sold out" }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.soldOut).toBe(true);
    expect(body.patch).not.toHaveProperty("cancelled");
    expect(body.patch).not.toHaveProperty("postponed");
  });

  it("sends cancelled in the patch only when toggled on", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Cancelled" }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.cancelled).toBe(true);
  });

  it("sends postponed in the patch only when toggled on", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Postponed/ }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.postponed).toBe(true);
  });

  it("unchecking an already-true status sends false, not omission", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ cancelled: true })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Cancelled" }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.cancelled).toBe(false);
  });

  it("leaves the patch untouched (and doesn't submit) when no status checkbox is changed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    // No fields touched at all -> saveEdit's own empty-patch short-circuit,
    // matching every other no-op-edit path already tested in this file.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("EventManager — unified event create/edit model (2026-09-08): start date, artists/lineup and sub-venue now editable, same fields/labels a pre-publish edit already uses", () => {
  afterEach(cleanup);

  it("lets an admin correct the start date, and only sends it when actually touched (a round-trip through the local input must never send an unwanted no-op patch)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Date &amp; time|Date & time/), { target: { value: "2026-10-05T21:00" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.startDatetime).toBe("2026-10-05T19:00:00.000Z"); // 21:00 Copenhagen (CEST)
  });

  // Regression (MODULE / Den Anden Side time-shift, 2026-11-06): editing
  // genre or title on a published event must never send a start/end change.
  it.each([
    ["winter time (CET)", "2026-11-06T22:59:00.000Z", "2026-11-07T07:00:00.000Z", "2026-11-06T23:59"],
    ["summer time (CEST)", "2026-09-12T21:59:00.000Z", "2026-09-13T06:00:00.000Z", "2026-09-12T23:59"],
  ])("shows Copenhagen time and sends no start/end change when only genre and title are edited — %s", async (_label, start, end, shown) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ startDatetime: start, endDatetime: end })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText(/Date &amp; time|Date & time/) as HTMLInputElement).value).toBe(shown);
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "house" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Renamed night" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.title).toBe("Renamed night");
    expect(body.patch).not.toHaveProperty("startDatetime");
    expect(body.patch).not.toHaveProperty("endDatetime");
  });

  it("pre-fills the start date field from the event's own startDatetime", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent({ startDatetime: "2026-09-20T20:00:00.000Z" })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const input = screen.getByLabelText(/Date &amp; time|Date & time/) as HTMLInputElement;
    expect(input.value).not.toBe("");
  });

  it("lets an admin correct artists/lineup and sends the parsed, trimmed list", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ artists: ["Kaj"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Artists \/ lineup/), { target: { value: "Kaj, DJ Two" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.artists).toEqual(["Kaj", "DJ Two"]);
  });

  it("never sends an artists patch when the lineup is unchanged", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ artists: ["Kaj"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (v5)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("artists");
  });

  it("lets an admin correct the sub-venue/room, same field DiscoveryQueue already exposes pre-publish", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ subVenue: null })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Room \/ sub-venue/), { target: { value: "Store VEGA" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.subVenue).toBe("Store VEGA");
  });

  it("Facebook decision: the Facebook field is now labeled as legacy/internal, not a public link role", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent({ facebookUrl: "https://facebook.com/events/123" })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText(/Legacy Facebook URL/)).toBeTruthy();
  });
});

describe("EventManager — max two genres per event (2026-10-05): optional secondary genre, manual-admin-only", () => {
  afterEach(cleanup);

  it("renders an optional Secondary genre selector alongside the primary Genre select", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Secondary genre (optional)")).toBeTruthy();
  });

  it("pre-fills the secondary genre select from the event's own existing second subgenre", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno", "disco"] })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const secondarySelect = screen.getByLabelText("Secondary genre (optional)") as HTMLSelectElement;
    expect(secondarySelect.value).toBe("disco");
  });

  it("leaves the secondary genre unset (None) for an ordinary single-genre event", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno"] })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const secondarySelect = screen.getByLabelText("Secondary genre (optional)") as HTMLSelectElement;
    expect(secondarySelect.value).toBe("");
  });

  it("the secondary genre options exclude the currently selected primary genre — a duplicate selection is structurally impossible, not just rejected after the fact", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno"] })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const secondarySelect = screen.getByLabelText("Secondary genre (optional)") as HTMLSelectElement;
    const optionValues = Array.from(secondarySelect.options).map((o) => o.value);
    expect(optionValues).not.toContain("techno");
    expect(optionValues).toContain("disco"); // every other genre remains selectable
  });

  it("adds a secondary genre, sending primaryGenre and subgenres together in PRIMARY, SECONDARY order", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Secondary genre (optional)"), { target: { value: "disco" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("techno");
    expect(body.patch.subgenres).toEqual(["techno", "disco"]);
  });

  it("removing a previously-set secondary genre (selecting None) collapses subgenres back to a single-element array", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno", "disco"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Secondary genre (optional)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("techno");
    expect(body.patch.subgenres).toEqual(["techno"]);
  });

  it("preserves the primary genre unchanged when only the secondary genre is edited", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "house", subgenres: ["house"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Secondary genre (optional)"), { target: { value: "disco" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("house");
  });

  it("never sends a genre patch at all when neither genre field is touched (existing one-genre events keep working unchanged)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kaj - Din ven i solen (genre untouched)" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("primaryGenre");
    expect(body.patch).not.toHaveProperty("subgenres");
  });

  it("changing only the primary genre still mirrors the pre-existing single-genre lockstep behavior when no secondary is set", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "house" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("house");
    expect(body.patch.subgenres).toEqual(["house"]);
  });

  it("changing the primary genre while a secondary genre is set carries the secondary genre forward (both genres sent together)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno", "disco"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "house" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("house");
    expect(body.patch.subgenres).toEqual(["house", "disco"]);
  });

  it("never sends a duplicate genre even if the primary genre is changed to match the already-selected secondary genre", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "techno", subgenres: ["techno", "disco"] })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    // The secondary select's own options already exclude whatever the
    // primary select currently shows, so this scenario can't be driven
    // through the UI directly — this proves the save-time computation
    // itself (not just the option list) never emits a duplicate, in case a
    // future caller ever sets these two state values out of step.
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: "disco" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("disco");
    expect(body.patch.subgenres).toEqual(["disco"]);
  });
});

describe("EventManager — rescheduled-status correction (2026-10-06)", () => {
  afterEach(cleanup);

  it("shows no Rescheduled note or clear button when dateChanged/timeChanged are both false", () => {
    render(<EventManager events={[makeEvent({ dateChanged: false, timeChanged: false })]} venues={VENUES} />);
    expect(screen.queryByText(/Showing as Rescheduled/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear Rescheduled status" })).toBeNull();
  });

  it("shows a 'Showing as Rescheduled' note and a 'Clear Rescheduled status' button when dateChanged is true", () => {
    render(<EventManager events={[makeEvent({ dateChanged: true })]} venues={VENUES} />);
    expect(screen.getByText(/Showing as Rescheduled/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear Rescheduled status" })).toBeTruthy();
  });

  it("also shows the note/button when only timeChanged is true (internal-only flag, same clear action)", () => {
    render(<EventManager events={[makeEvent({ dateChanged: false, timeChanged: true })]} venues={VENUES} />);
    expect(screen.getByRole("button", { name: "Clear Rescheduled status" })).toBeTruthy();
  });

  it("Clear Rescheduled status calls the dedicated clear-rescheduled route, not the generic PATCH route", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ dateChanged: true })]} venues={VENUES} />);

    fireEvent.click(screen.getByRole("button", { name: "Clear Rescheduled status" }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/events/e-1/clear-rescheduled",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("Postponed status is unaffected by, and independent of, the Rescheduled note/button", () => {
    render(<EventManager events={[makeEvent({ postponed: true, dateChanged: false })]} venues={VENUES} />);
    expect(screen.queryByText(/Showing as Rescheduled/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear Rescheduled status" })).toBeNull();

    cleanup();
    render(<EventManager events={[makeEvent({ postponed: true, dateChanged: true })]} venues={VENUES} />);
    expect(screen.getByText(/Showing as Rescheduled/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear Rescheduled status" })).toBeTruthy();
  });
});

describe("EventManager — genre system revision (2026-10-24): grouped genre options, pair rules, legacy values", () => {
  afterEach(cleanup);

  const openEditor = (overrides: Partial<EventWithVenue>) => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[makeEvent(overrides)]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  };
  const optionValues = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value);

  it("the primary Genre select lists the 27 current genres under the visual group headings — no legacy value", () => {
    openEditor({ primaryGenre: "techno", subgenres: ["techno"] });
    const select = screen.getByLabelText("Genre") as HTMLSelectElement;
    expect(Array.from(select.querySelectorAll("optgroup")).map((g) => g.label)).toEqual([
      "Techno",
      "House & Disco",
      "Trance",
      "Bass & Breaks",
      "Hard Dance",
      "Electro & Experimental",
      "Other",
    ]);
    expect(optionValues("Genre")).toHaveLength(27);
    expect(optionValues("Genre")).not.toContain("ambient-experimental");
  });

  it("the secondary select offers every genre except the primary itself and Electronic / Other", () => {
    openEditor({ primaryGenre: "techno", subgenres: ["techno"] });
    const expected = optionValues("Genre").filter((g) => g !== "techno" && g !== "electronic-other");
    expect(expected).toHaveLength(25);
    expect(optionValues("Secondary genre (optional)")).toEqual(["", ...expected]);
  });

  it.each([
    ["techno", "melodic-techno"],
    ["melodic-techno", "techno"],
  ])("a main genre and its own subgenre can be selected and saved in either order: %s + %s", async (primary, secondary) => {
    openEditor({ primaryGenre: "house", subgenres: ["house"] });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.change(screen.getByLabelText("Genre"), { target: { value: primary } });
    expect(optionValues("Secondary genre (optional)")).toContain(secondary);
    fireEvent.change(screen.getByLabelText("Secondary genre (optional)"), { target: { value: secondary } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const { patch } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(patch).toMatchObject({ primaryGenre: primary, subgenres: [primary, secondary] });
  });

  it("two subgenres of the same main genre can be paired", () => {
    openEditor({ primaryGenre: "hard-techno", subgenres: ["hard-techno"] });
    expect(optionValues("Secondary genre (optional)")).toContain("hypnotic-techno");
  });

  it("Electronic / Other as primary offers no secondary genre at all", () => {
    openEditor({ primaryGenre: "electronic-other", subgenres: ["electronic-other"] });
    expect(optionValues("Secondary genre (optional)")).toEqual([""]);
  });

  it("an existing admin-locked invalid pair is shown as stored, with a warning — never silently changed", () => {
    openEditor({ primaryGenre: "house", subgenres: ["house", "electronic-other"] });
    expect((screen.getByLabelText("Secondary genre (optional)") as HTMLSelectElement).value).toBe("electronic-other");
    expect(screen.getByText(/Electronic \/ Other is a fallback/)).toBeTruthy();
  });

  it("a stored legacy Ambient / Experimental genre is displayed as itself, marked legacy", () => {
    openEditor({ primaryGenre: "ambient-experimental", subgenres: ["ambient-experimental"] });
    const select = screen.getByLabelText("Genre") as HTMLSelectElement;
    expect(select.value).toBe("ambient-experimental");
    expect(select.selectedOptions[0].textContent).toMatch(/Ambient \/ Experimental \(legacy/);
  });

  it("saving an unrelated field on a legacy-genre event does not send any genre field", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[makeEvent({ primaryGenre: "ambient-experimental", subgenres: ["ambient-experimental"] })]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "New title" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.patch).not.toHaveProperty("primaryGenre");
    expect(body.patch).not.toHaveProperty("subgenres");
  });
});

describe("EventManager — withheld source description (2026-10-25)", () => {
  it("shows the source's Danish text read-only while editing, without touching the Description field", () => {
    const DA = "Den amerikanske artist WITCHZ står klar til at forvandle Pumpehuset.";
    render(<EventManager events={[makeEvent()]} venues={VENUES} withheldDescriptions={{ "e-1": DA }} />);
    expect(screen.queryByText(DA)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText("Source description not shown publicly (Danish)")).toBeTruthy();
    expect(screen.getByText(DA)).toBeTruthy();
    expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("");
  });

  it("shows nothing extra for an event without one", () => {
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByText("Source description not shown publicly (Danish)")).toBeNull();
  });
});

describe("EventManager — genre storage (2026-11-02): edits start from the shown genres", () => {
  afterEach(cleanup);

  // Love.Rave. as stored in Production on 2026-11-02: primaryGenre diverged
  // from the shown genres after a secondary-only edit plus a later sync.
  const inconsistent = () => makeEvent({ primaryGenre: "electronic-other", subgenres: ["house", "techno"] });

  it("pre-fills Genre and Secondary genre from subgenres, not from a disagreeing stored primaryGenre", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<EventManager events={[inconsistent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText("Genre") as HTMLSelectElement).value).toBe("house");
    expect((screen.getByLabelText("Secondary genre (optional)") as HTMLSelectElement).value).toBe("techno");
  });

  it("changing only the secondary genre sends the shown main genre first, as one ordered pair", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[inconsistent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Secondary genre (optional)"), { target: { value: "disco" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch.primaryGenre).toBe("house");
    expect(body.patch.subgenres).toEqual(["house", "disco"]);
  });

  it("saving without touching the genre selects sends no genre fields for an inconsistent row", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EventManager events={[inconsistent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/End time/), { target: { value: "2026-12-02T06:00" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.patch).not.toHaveProperty("primaryGenre");
    expect(body.patch).not.toHaveProperty("subgenres");
  });
});

describe("EventManager — search", () => {
  afterEach(cleanup);

  const events = [
    makeEvent({ id: "e-1", title: "Kaj - Din ven i solen", artists: ["Kaj"] }),
    makeEvent({ id: "e-2", title: "Warehouse Night", artists: ["Ben Klock"], slug: "warehouse-night-e-2" }),
  ];

  it("shows a search field and filters by title, artist and venue with the public search logic", () => {
    render(<EventManager events={events} venues={VENUES} />);
    const input = screen.getByPlaceholderText("Search events...");
    expect(screen.getByText("Kaj - Din ven i solen")).toBeTruthy();
    expect(screen.getByText("Warehouse Night")).toBeTruthy();

    fireEvent.change(input, { target: { value: "klock" } });
    expect(screen.queryByText("Kaj - Din ven i solen")).toBeNull();
    expect(screen.getByText("Warehouse Night")).toBeTruthy();

    fireEvent.change(input, { target: { value: "culture box" } });
    expect(screen.getByText("Kaj - Din ven i solen")).toBeTruthy();
    expect(screen.getByText("Warehouse Night")).toBeTruthy();

    fireEvent.change(input, { target: { value: "nothing matches this" } });
    expect(screen.getByText("No events match your search.")).toBeTruthy();

    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByText("Kaj - Din ven i solen")).toBeTruthy();
    expect(screen.getByText("Warehouse Night")).toBeTruthy();
  });

  it("finds an event by its exact ID (admin only; the public search is unchanged)", () => {
    render(<EventManager events={events} venues={VENUES} />);
    const input = screen.getByPlaceholderText("Search events...");
    fireEvent.change(input, { target: { value: " E-2 " } });
    expect(screen.queryByText("Kaj - Din ven i solen")).toBeNull();
    expect(screen.getByText("Warehouse Night")).toBeTruthy();
  });
});

describe("EventManager — video and SoundCloud editing", () => {
  it("offers both panels for the event in its edit view (the only place, 2026-12-30)", () => {
    render(<EventManager events={[makeEvent()]} venues={VENUES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("youtube-panel").textContent).toBe("e-1");
    expect(screen.getByTestId("soundcloud-panel").textContent).toBe("e-1");
  });
});
