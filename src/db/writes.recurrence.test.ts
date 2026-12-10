import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * createRecurringEventCopies (recurring events, 2026-12-10) against a mocked
 * database: what each copy carries over from the original, what it never
 * carries over, and that a night the venue already has a matching event is
 * skipped rather than duplicated.
 */

const insertedRows: Record<string, unknown>[] = [];
const insertValuesMock = vi.fn((row: Record<string, unknown>) => {
  insertedRows.push(row);
  return Object.assign(Promise.resolve(undefined), { onConflictDoNothing: () => Promise.resolve(undefined) });
});

// First select: the original (…where().limit()); second: every event at its venue (…where() awaited directly).
let originalRows: unknown[] = [];
let venueRows: unknown[] = [];
vi.mock("./client", () => ({
  db: {
    insert: () => ({ values: insertValuesMock }),
    select: () => ({
      from: () => ({
        where: () => Object.assign(Promise.resolve(venueRows), { limit: () => Promise.resolve(originalRows) }),
      }),
    }),
  },
}));
vi.mock("./youtubePreview", () => ({ enrichArtistYoutubePreviews: async () => {} }));

const { createRecurringEventCopies } = await import("./writes");

const original = {
  id: "e-orig",
  title: "Monday Techno",
  slug: "monday-techno-e-orig",
  description: "Weekly techno night.",
  artists: ["Resident DJ"],
  startDatetime: new Date("2027-01-04T21:00:00Z"), // Mon 22:00 local
  endDatetime: new Date("2027-01-05T03:00:00Z"),
  venueId: "v-club",
  subVenue: null,
  primaryGenre: "techno",
  subgenres: ["techno"],
  genreConfidence: "high",
  officialEventUrl: "https://club.example/events/monday-techno-2027-01-04",
  ticketUrl: "https://tickets.example/123",
  facebookUrl: null,
  residentAdvisorUrl: "https://ra.co/events/123",
  imageUrl: "https://club.example/img.jpg",
  priceFrom: 100,
  currency: "DKK",
  soldOut: true,
  cancelled: false,
  postponed: false,
  published: true,
  confidence: "high",
  canonicalSourceId: "src-club",
};

const eventInserts = () => insertedRows.filter((r) => "slug" in r);
const changeLogInserts = () => insertedRows.filter((r) => "changeType" in r);

beforeEach(() => {
  insertedRows.length = 0;
  insertValuesMock.mockClear();
  originalRows = [original];
  venueRows = [original];
});

describe("createRecurringEventCopies", () => {
  it("creates one independent published copy per repeat", async () => {
    const result = await createRecurringEventCopies("e-orig", { frequency: "weekly", until: "2027-01-18", copyLinks: false });

    expect(result.created).toHaveLength(2);
    expect(result.skipped).toEqual([]);
    const rows = eventInserts();
    expect(rows.map((r) => (r.startDatetime as Date).toISOString())).toEqual(["2027-01-11T21:00:00.000Z", "2027-01-18T21:00:00.000Z"]);
    expect(rows.map((r) => (r.endDatetime as Date).toISOString())).toEqual(["2027-01-12T03:00:00.000Z", "2027-01-19T03:00:00.000Z"]);
    for (const row of rows) {
      expect(row).toMatchObject({
        title: "Monday Techno",
        description: "Weekly techno night.",
        artists: ["Resident DJ"],
        venueId: "v-club",
        primaryGenre: "techno",
        subgenres: ["techno"],
        imageUrl: "https://club.example/img.jpg",
        priceFrom: 100,
        published: true,
        // Never copied: status flags and the tie to the original's source.
        soldOut: false,
        cancelled: false,
        canonicalSourceId: null,
        // Links are left out unless asked for.
        officialEventUrl: null,
        ticketUrl: null,
        residentAdvisorUrl: null,
      });
      expect(row.id).not.toBe("e-orig");
      expect(row.slug).toBe(`monday-techno-${row.id}`);
    }
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    // No source link is recorded for a copy; the change log says what it is a copy of.
    expect(insertedRows.some((r) => "sourceId" in r && "eventId" in r)).toBe(false);
    expect(changeLogInserts().map((r) => r.note)).toEqual(["weekly repeat of e-orig", "weekly repeat of e-orig"]);
  });

  it("copies the links when asked to", async () => {
    await createRecurringEventCopies("e-orig", { frequency: "monthly", until: "2027-02-04", copyLinks: true });
    expect(eventInserts()[0]).toMatchObject({
      officialEventUrl: original.officialEventUrl,
      ticketUrl: original.ticketUrl,
      residentAdvisorUrl: original.residentAdvisorUrl,
    });
  });

  it("skips a night the venue already has a matching event on, published or not", async () => {
    venueRows = [
      original,
      { ...original, id: "e-existing", published: false, startDatetime: new Date("2027-01-11T21:00:00Z"), canonicalSourceId: null },
      // Same night, unrelated event: not a duplicate, so the repeat is still created.
      { ...original, id: "e-other", title: "Jazz Brunch", artists: ["Someone Else"], startDatetime: new Date("2027-01-18T21:00:00Z") },
    ];
    const result = await createRecurringEventCopies("e-orig", { frequency: "weekly", until: "2027-01-18", copyLinks: false });
    expect(result.skipped).toEqual([{ startDatetime: "2027-01-11T21:00:00.000Z", existingEventId: "e-existing" }]);
    expect(result.created).toHaveLength(1);
    expect((eventInserts()[0].startDatetime as Date).toISOString()).toBe("2027-01-18T21:00:00.000Z");
  });

  it("writes nothing when the end date gives no repeats", async () => {
    await expect(createRecurringEventCopies("e-orig", { frequency: "yearly", until: "2027-06-01", copyLinks: false })).rejects.toThrow(
      /No repeats/,
    );
    expect(insertValuesMock).not.toHaveBeenCalled();
  });

  it("fails for an unknown event", async () => {
    originalRows = [];
    await expect(createRecurringEventCopies("e-missing", { frequency: "weekly", until: "2027-01-18", copyLinks: false })).rejects.toThrow(
      "Event e-missing not found",
    );
  });
});
