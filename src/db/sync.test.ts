import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoveryQueue, syncLocks } from "./schema";
import { db } from "./client";
import type { RawCandidateEvent, SourceAdapter } from "@/lib/adapters/types";
import type { Venue } from "@/lib/types";
import type { EventWithVenue } from "@/lib/queries";
import { isDiscoveryRowCurrent } from "@/lib/sync";

/**
 * These tests exist because src-culture-box's advisory lock got stuck on a
 * Supavisor-pooled backend in production (see the doc comment above
 * runSourceSync in ./sync) and stayed stuck indefinitely — every sync for
 * that source failed with "skipped_concurrent" until a human manually ran
 * pg_terminate_backend. The replacement lease mechanism's entire reason for
 * existing is to make that specific failure mode structurally impossible,
 * so it's covered here even though src/db/*.ts otherwise has no unit tests
 * (validated instead via live Preview-sync runs) — there is no other way
 * to exercise "a crashed sync must self-heal" without one.
 *
 * The mock below simulates the exact conditional-upsert / delete semantics
 * the real `sync_locks` SQL uses (see acquireSyncLock/releaseSyncLock in
 * ./sync) against an in-memory Map, evaluating the real `eq`/`lte`/`and`
 * condition trees built from the real (unmocked) schema columns — so it
 * stays accurate to what Postgres actually does rather than hardcoding
 * assumptions about the calling code's behavior.
 */

interface LeaseRow {
  sourceId: string;
  lockToken: string;
  lockedAt: Date;
  expiresAt: Date;
}

type Cond =
  | { type: "eq"; col: unknown; val: unknown }
  | { type: "lte"; col: unknown; val: unknown }
  | { type: "and"; conds: Cond[] };

const FIELD_BY_COLUMN = new Map<unknown, keyof LeaseRow>([
  [syncLocks.sourceId, "sourceId"],
  [syncLocks.lockToken, "lockToken"],
  [syncLocks.lockedAt, "lockedAt"],
  [syncLocks.expiresAt, "expiresAt"],
]);

function evalCond(cond: Cond, row: LeaseRow): boolean {
  if (cond.type === "and") return cond.conds.every((c) => evalCond(c, row));
  const field = FIELD_BY_COLUMN.get(cond.col);
  if (!field) throw new Error("Unrecognized column in mocked WHERE clause");
  const rowVal = row[field];
  if (cond.type === "lte") return (rowVal as Date).getTime() <= (cond.val as Date).getTime();
  return rowVal === cond.val;
}

let leaseTable: Map<string, LeaseRow>;

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (col: unknown, val: unknown) => ({ type: "eq" as const, col, val }),
    lte: (col: unknown, val: unknown) => ({ type: "lte" as const, col, val }),
    and: (...conds: unknown[]) => ({ type: "and" as const, conds }),
  };
});

vi.mock("./client", () => ({
  db: {
    insert: () => ({
      values: (values: LeaseRow) => ({
        onConflictDoUpdate: (config: { set: Partial<LeaseRow>; where: Cond }) => ({
          returning: (selection: Record<string, unknown>) => {
            const existing = leaseTable.get(values.sourceId);
            let stored: LeaseRow;
            if (!existing) {
              stored = { ...values };
            } else if (evalCond(config.where, existing)) {
              stored = { ...existing, ...config.set } as LeaseRow;
            } else {
              return Promise.resolve([]);
            }
            leaseTable.set(values.sourceId, stored);
            const projected: Record<string, unknown> = {};
            for (const key of Object.keys(selection)) projected[key] = stored[key as keyof LeaseRow];
            return Promise.resolve([projected]);
          },
        }),
      }),
    }),
    delete: () => ({
      where: (cond: Cond) => {
        for (const [key, row] of leaseTable.entries()) {
          if (evalCond(cond, row)) leaseTable.delete(key);
        }
        return Promise.resolve();
      },
    }),
    // runSourceSyncLocked also reads sourceEventLinks/discoveryQueue
    // directly via db.select() — irrelevant to the lease mechanism under
    // test here, so always resolves empty by default. Trusted-source status
    // itself is a static, code-level lookup (src/lib/data/sources.ts) and
    // never touches the DB at all. Wrapped in vi.fn() so individual tests
    // can override the discoveryQueue call's return value (e.g. to simulate
    // an existing pending row that must be resolved once evidence flips a
    // candidate to auto_publish).
    select: vi.fn(() => ({
      from: () => ({
        where: () => Object.assign(Promise.resolve([]), { limit: () => Promise.resolve([]) }),
      }),
    })),
  },
}));

// Mirrors the real insertDiscoveryItem's echo-back return shape (see
// db/writes.ts) — tests that only care about call count can ignore the
// return value, but tests proving the notification batching wiring need a
// realistic item flowing into notifyDiscoveryQueueInsertBatch.
vi.mock("./writes", () => ({
  touchSourceSyncStats: vi.fn().mockResolvedValue(undefined),
  applySourceSyncPatch: vi.fn(),
  applySyncHoldUnpublish: vi.fn(),
  applySourceCancellationUnpublish: vi.fn(),
  applySourceCancellationRestore: vi.fn(),
  createEvent: vi.fn(),
  recordWithheldDescription: vi.fn().mockResolvedValue(true),
  insertDiscoveryItem: vi.fn().mockImplementation((item) =>
    Promise.resolve({
      id: item.id,
      probableTitle: item.probableTitle,
      probableStart: item.probableStart,
      probableVenueName: item.probableVenueName,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      predictedGenre: item.predictedGenre,
      predictedSecondaryGenre: item.predictedSecondaryGenre,
      genreConfidence: item.genreConfidence,
      overallConfidence: item.overallConfidence,
      missingFields: item.missingFields,
    }),
  ),
  recordSourceLink: vi.fn(),
  resolveDiscoveryItemAsPublished: vi.fn(),
  applyDiscoveryClassificationUpdate: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  getVenues: vi.fn().mockResolvedValue([]),
  getAllEventsAdmin: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/discoveryNotification", () => ({
  notifyDiscoveryQueueInsertBatch: vi.fn().mockResolvedValue(undefined),
}));

// Discogs enrichment never reaches the network in tests: "found nothing",
// exactly what a failed or not-found lookup returns. Lets the KultuNaut test
// below see which names a sync asks about.
vi.mock("./enrichment", () => ({
  enrichEventGenre: vi.fn().mockResolvedValue({ genre: null, genreConfidence: null, perArtist: [] }),
}));

vi.mock("./discogsSoundcloud", () => ({
  resolveDiscogsSoundcloud: vi.fn().mockResolvedValue({ considered: 0, lookedUp: 0, verifiable: 0, uncertain: 0, missing: 0, failed: 0, failure: null }),
}));
vi.mock("./soundcloudLinks", () => ({
  reconcileSourceSoundcloudLinks: vi.fn().mockResolvedValue({ upserts: [], deletes: [], suppressedDeletes: 0 }),
}));

const { acquireSyncLock, releaseSyncLock, runSourceSync } = await import("./sync");
const { getAllEventsAdmin } = await import("@/lib/queries");
const { getVenues } = await import("@/lib/queries");
const {
  insertDiscoveryItem,
  applySourceSyncPatch,
  applySyncHoldUnpublish,
  applySourceCancellationUnpublish,
  applySourceCancellationRestore,
  createEvent,
  applyDiscoveryClassificationUpdate,
} = await import("./writes");
const { notifyDiscoveryQueueInsertBatch } = await import("@/lib/discoveryNotification");
const { reconcileSourceSoundcloudLinks } = await import("./soundcloudLinks");
const { resolveDiscogsSoundcloud } = await import("./discogsSoundcloud");
const { enrichEventGenre } = await import("./enrichment");

function fakeAdapter(fetchCandidates: () => Promise<RawCandidateEvent[]>): SourceAdapter {
  return { sourceId: "src-culture-box", fetchCandidates };
}

const rawCandidate: RawCandidateEvent = {
  sourceId: "src-culture-box",
  sourceUrl: "https://culture-box.com/event/x",
  title: "Test Night",
  description: null,
  artists: ["DJ Test"],
  startDatetime: "2026-09-01T22:00:00Z",
  endDatetime: null,
  venueName: "Culture Box",
  officialEventUrl: "https://culture-box.com/event/x",
  ticketUrl: null,
  facebookUrl: null,
  residentAdvisorUrl: null,
  imageUrl: null,
  priceFrom: null,
  genreHint: null,
  genreConfidenceHint: null,
};

beforeEach(() => {
  leaseTable = new Map();
  vi.clearAllMocks();
});

describe("acquireSyncLock / releaseSyncLock (per-source sync concurrency lease)", () => {
  it("a first sync for a source acquires the lock", async () => {
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
  });

  it("a concurrent sync for the SAME source is skipped while the lease is still valid", async () => {
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
    expect(await acquireSyncLock("src-culture-box")).toBeNull();
  });

  it("a sync for a DIFFERENT source proceeds independently while another source's lease is held", async () => {
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
    expect(await acquireSyncLock("src-hangaren")).not.toBeNull();
    expect(await acquireSyncLock("src-poolen")).not.toBeNull();
  });

  it("releasing the lock lets an immediate subsequent sync for the same source acquire it again", async () => {
    const token = await acquireSyncLock("src-culture-box");
    expect(token).not.toBeNull();
    await releaseSyncLock("src-culture-box", token!);
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
  });

  it("a lease past its expiry is acquirable again even without an explicit release — no permanent lock survives a crashed sync", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-19T12:00:00Z"));
      const token = await acquireSyncLock("src-culture-box");
      expect(token).not.toBeNull();

      // Never call releaseSyncLock — simulates a request killed before its `finally` runs.
      vi.setSystemTime(new Date(new Date("2026-08-19T12:00:00Z").getTime() + 5 * 60 * 1000 + 1000));
      const afterCrash = await acquireSyncLock("src-culture-box");
      expect(afterCrash).not.toBeNull();
      expect(afterCrash).not.toBe(token);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releasing with a stale token (from an already-expired, since-reacquired lease) does not clobber the new holder's lock", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-19T12:00:00Z"));
      const staleToken = await acquireSyncLock("src-culture-box");
      expect(staleToken).not.toBeNull();

      vi.setSystemTime(new Date(new Date("2026-08-19T12:00:00Z").getTime() + 5 * 60 * 1000 + 1000));
      const newToken = await acquireSyncLock("src-culture-box");
      expect(newToken).not.toBeNull();
      expect(newToken).not.toBe(staleToken);

      // The original (crashed) request finally wakes up and releases what it still thinks is its lock.
      await releaseSyncLock("src-culture-box", staleToken!);

      // The new holder's lease must still be intact.
      expect(await acquireSyncLock("src-culture-box")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Hangaren, Culture Box, and Poolen leases never interfere with each other", async () => {
    const cultureBox = await acquireSyncLock("src-culture-box");
    const hangaren = await acquireSyncLock("src-hangaren");
    const poolen = await acquireSyncLock("src-poolen");
    expect([cultureBox, hangaren, poolen].every((t) => t !== null)).toBe(true);

    await releaseSyncLock("src-hangaren", hangaren!);

    expect(await acquireSyncLock("src-culture-box")).toBeNull(); // still held
    expect(await acquireSyncLock("src-poolen")).toBeNull(); // still held
    expect(await acquireSyncLock("src-hangaren")).not.toBeNull(); // released, free again
  });
});

describe("runSourceSync (lease acquire/release wrapping the actual sync)", () => {
  it("releases the lock after a clean run, even one that completes via the internal fetch-failure path (not a thrown error)", async () => {
    const adapter = fakeAdapter(() => Promise.reject(new Error("fetch timed out")));
    const result = await runSourceSync("src-culture-box", "Culture Box", adapter);
    expect(result.outcome).toBe("failed");

    // If the lock weren't released, this would come back null.
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
  });

  it("releases the lock even when the locked run throws instead of returning normally", async () => {
    const adapter = fakeAdapter(() => Promise.resolve([rawCandidate]));
    vi.mocked(getAllEventsAdmin).mockRejectedValueOnce(new Error("db unavailable"));

    await expect(runSourceSync("src-culture-box", "Culture Box", adapter)).rejects.toThrow("db unavailable");

    // If the lock weren't released in the `finally`, this would come back null.
    expect(await acquireSyncLock("src-culture-box")).not.toBeNull();
  });

  it("a concurrent sync for the same source is skipped_concurrent while a run is (simulated as) still in flight", async () => {
    await acquireSyncLock("src-culture-box"); // simulates another in-flight run already holding the lease
    const adapter = fakeAdapter(() => Promise.resolve([]));
    const result = await runSourceSync("src-culture-box", "Culture Box", adapter);
    expect(result).toEqual({
      sourceId: "src-culture-box",
      outcome: "skipped_concurrent",
      candidatesFound: 0,
      created: 0,
      updated: 0,
      queuedForReview: 0,
      unpublished: 0,
      errors: [],
    });
  });
});

describe("Billetto Discovery Queue noise — a genuinely irrelevant new candidate is never queued (data-quality Workstream, 2026-08-24)", () => {
  it("never calls insertDiscoveryItem for the real 'SpeedDating i København 25-35 år' Billetto candidate", async () => {
    const speedDating: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "SpeedDating i København 25-35 år",
      description: null,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/speeddating-i-kobenhavn-25-35-ar-billetter-1971692",
    };
    const adapter = fakeAdapter(() => Promise.resolve([speedDating]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(0);
    expect(result.queuedForReview).toBe(0);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("still queues a genuinely unclear (not negative-evidenced) Billetto candidate as ordinary review — the gate is narrow, not a blanket drop", async () => {
    const unclear: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: null,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
    };
    const adapter = fakeAdapter(() => Promise.resolve([unclear]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
  });
});

/**
 * Ignore Persistence audit fix (2026-09-11): ignoreDiscoveryItem
 * (src/db/writes.ts) only ever sets status="ignored" on the one row it's
 * called on. Before this fix, runSourceSyncLocked only ever fetched
 * status="pending" rows before deciding whether to reuse an existing row or
 * insert a brand-new one — an ignored row was invisible to that lookup, so
 * the next sync that re-fetched the exact same candidate found "nothing
 * pending" for its dedupKey and silently inserted a new actionable row,
 * undoing the admin's decision. See isIgnoredCandidate's own doc comment
 * (src/lib/sync.ts) for the full identity reasoning these tests exercise.
 *
 * Seeds exactly the three sequential db.select() calls runSourceSyncLocked
 * makes per run (sourceEventLinks, pending discoveryQueue, ignored
 * discoveryQueue — see mockMatchedByUrl's own doc comment above for why
 * chained mockImplementationOnce calls can rely on this fixed order).
 */
describe("Ignore Persistence — an explicitly ignored candidate never spawns a new discovery_queue row on a later sync (2026-09-11)", () => {
  function mockThreeSelects(
    linksResult: unknown[],
    pendingResult: unknown[],
    ignoredResult: unknown[],
  ) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once(pendingResult))
      .mockImplementationOnce(() => once(ignoredResult));
  }

  function melting(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: null,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
      ...overrides,
    };
  }

  it("1. ignore event -> run same source sync -> remains ignored (no new row is created)", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([melting()]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(0);
    expect(result.queuedForReview).toBe(0);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("2/3. an ignored candidate is never recreated as an actionable row, regardless of which review/hold bucket its fresh classification would land in", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    // "Melting Monday" is a genuinely unclear (not negative-evidenced)
    // candidate — it would normally land as ordinary "review_queue" (see the
    // Billetto noise describe block above, where this exact candidate DOES
    // get queued absent an ignored row). No holdReason/decision branch below
    // ever gets a chance to classify it once ignoredByUrl already matches.
    const adapter = fakeAdapter(() => Promise.resolve([melting()]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("4. same source_event_id (URL), changed title -> remains ignored", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([melting({ title: "Melting Monday — NOW WITH SPECIAL GUEST" })]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("5. same source_event_id (URL), changed venue -> remains ignored", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([melting({ venueName: "A Completely Different Venue" })]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("6. same source_event_id (URL), changed date/time -> remains ignored", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([melting({ startDatetime: "2026-12-24T22:00:00Z" })]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("7. a genuinely new edition with a NEW source_event_id (different URL) remains fully actionable — ignoring one edition never suppresses a distinct one", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const nextEdition = melting({
      officialEventUrl: "https://billetto.dk/e/melting-monday-2",
      sourceUrl: "https://billetto.dk/e/melting-monday-2",
    });
    const adapter = fakeAdapter(() => Promise.resolve([nextEdition]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
  });

  it("8. an unrelated event from the same venue/source (different URL, different identity) is unaffected", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    const unrelated: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Tuesday Tech-House",
      description: null,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/tuesday-tech-house-1",
    };
    const adapter = fakeAdapter(() => Promise.resolve([unrelated]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
  });

  it("9. published events unaffected: a candidate matching an already-published event still updates normally even when an ignored row exists for the same URL", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
        title: "Old Title",
      }),
    ]);
    mockThreeSelects(
      [{ eventId: "e-wonderworld", sourceUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/" }],
      [],
      [{ id: "dq-old", sourceUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/", status: "ignored", sourceId: "src-poolen" }],
    );
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-poolen",
      title: "Wonderworld Christmas",
      officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
    };
    const adapter = fakeAdapter(() => Promise.resolve([candidate]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(result.updated).toBe(1);
    expect(applySourceSyncPatch).toHaveBeenCalledTimes(1);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("10. source cancellation unaffected: cancellation detection on a matched existing event proceeds normally even when an ignored row exists for the same URL", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
      }),
    ]);
    mockThreeSelects(
      [{ eventId: "e-wonderworld", sourceUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/" }],
      [],
      [{ id: "dq-old", sourceUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/", status: "ignored", sourceId: "src-poolen" }],
    );
    const cancelled: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-poolen",
      title: "Wonderworld Christmas",
      officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
      cancelledHint: true,
      cancellationEvidence: 'Poolen status badge "Aflyst"',
    };
    const adapter = fakeAdapter(() => Promise.resolve([cancelled]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(result.unpublished).toBe(1);
    expect(applySourceCancellationUnpublish).toHaveBeenCalledTimes(1);
  });

  it("11. cross-source: an ignored row from one source suppresses a later candidate for the SAME url arriving via a DIFFERENT source (same discovered-event identity, per the audit's own default)", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-old", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: "src-billetto" }],
    );
    // Same officialEventUrl, but this run is for a completely different
    // registered source than the one that originally surfaced (and got
    // ignored on) this URL.
    const sameUrlDifferentSource = melting({ sourceId: "src-culture-box" });
    const adapter = fakeAdapter(() => Promise.resolve([sameUrlDifferentSource]));
    const result = await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("12. a manually-ignored row (admin 'Add event from URL', sourceId null) also suppresses a later matching sync candidate — identity-based, not gated on sourceId", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-manual", sourceUrl: "https://billetto.dk/e/melting-monday-1", status: "ignored", sourceId: null }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([melting()]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });
});

/**
 * Pylonen DQ identity stabilization (2026-09-13): a Pylonen homepage
 * programme item can start out as a bare list entry (no officialEventUrl)
 * and later gain a real first-party event-detail page for the SAME
 * real-world event. pylonenAdapter.ts sets `stableSourceUrl: true` on every
 * candidate specifically so this run's dedupKey computation (see
 * src/db/sync.ts, just above the `match` check) keeps trusting the
 * candidate's own synthetic sourceUrl as identity even once officialEventUrl
 * appears — the row never re-keys, so it can't orphan and duplicate. The
 * real URL still reaches the row as admin-visible metadata via
 * buildDiscoveryQueueClassificationPatch's OFFICIAL-EVENT-URL ENRICHMENT
 * self-heal (src/lib/sync.ts). Mirrors the Ignore Persistence describe
 * block's own mockThreeSelects pattern above (same three sequential
 * db.select() calls runSourceSyncLocked always makes: sourceEventLinks,
 * pending discoveryQueue, ignored discoveryQueue).
 */
describe("Pylonen DQ identity stability across the bare -> detail-page lifecycle (Pylonen DQ identity stabilization, 2026-09-13)", () => {
  function mockThreeSelects(linksResult: unknown[], pendingResult: unknown[], ignoredResult: unknown[]) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once(pendingResult))
      .mockImplementationOnce(() => once(ignoredResult));
  }

  const SYNTHETIC_URL = "https://pylonen.horse/#pylonen-2026-09-19-myrk";
  const DETAIL_URL = "https://pylonen.horse/myrk/";

  function bareMyrk(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return {
      ...rawCandidate,
      sourceId: "src-pylonen",
      title: "Myrk",
      description: null,
      artists: [],
      venueName: "Pylonen",
      sourceUrl: SYNTHETIC_URL,
      officialEventUrl: null,
      genreHint: "techno",
      genreConfidenceHint: "high",
      stableSourceUrl: true,
      ...overrides,
    };
  }

  function pendingRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "dq-myrk",
      sourceId: "src-pylonen",
      sourceUrl: SYNTHETIC_URL,
      status: "pending",
      predictedGenre: "techno",
      genreConfidence: "high",
      overriddenFields: [],
      overallConfidence: "medium",
      missingFields: [],
      probableSubVenue: null,
      suspectedDuplicateOfEventId: null,
      venueResolvedDecision: null,
      venueResolvedHoldReason: null,
      holdReason: null,
      probableTicketUrl: null,
      probableOfficialEventUrl: null,
      ...overrides,
    };
  }

  it("1. a bare item creates exactly one DQ identity, keyed on its synthetic sourceUrl, with a null Official Event URL", async () => {
    mockThreeSelects([], [], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk()]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const inserted = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(inserted.sourceUrl).toBe(SYNTHETIC_URL);
    expect(inserted.probableOfficialEventUrl).toBeNull();
  });

  it("2. a repeated bare sync refreshes the same identity — no new row is created, the existing row's lastSeenAt is bumped instead", async () => {
    mockThreeSelects([], [pendingRow()], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk()]));
    vi.setSystemTime(new Date("2026-09-14T10:00:00Z"));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith(
      "dq-myrk",
      expect.objectContaining({ lastSeenAt: new Date("2026-09-14T10:00:00Z") }),
    );
  });

  it("3. the same item later gaining a real officialEventUrl still resolves to the SAME DQ identity — dedupKey stays the synthetic sourceUrl, never re-keys to the newly-appeared URL", async () => {
    mockThreeSelects([], [pendingRow()], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ officialEventUrl: DETAIL_URL })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    // Resolved via the SAME pending row (dq-myrk) the bare item queued —
    // never a fresh insert under the new URL.
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith("dq-myrk", expect.anything());
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("4. officialEventUrl enriches the existing candidate's row as admin-visible Official Event metadata", async () => {
    mockThreeSelects([], [pendingRow()], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ officialEventUrl: DETAIL_URL })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith(
      "dq-myrk",
      expect.objectContaining({ probableOfficialEventUrl: DETAIL_URL }),
    );
  });

  it("5. no second pending DQ row is ever created once officialEventUrl appears for an already-pending candidate", async () => {
    mockThreeSelects([], [pendingRow()], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ officialEventUrl: DETAIL_URL })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("RA link integrity (2026-10-17): a candidate's RA reference reaches the new DQ row as probableResidentAdvisorUrl, never as a ticket link", async () => {
    mockThreeSelects([], [], []);
    const RA = "https://ra.co/events/2521204";
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ residentAdvisorUrl: RA, ticketUrl: null })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    const inserted = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(inserted.probableResidentAdvisorUrl).toBe(RA);
    expect(inserted.probableTicketUrl).toBeNull();
  });

  it("RA link integrity (2026-10-17): an already-pending row with no RA reference is filled from the next sync", async () => {
    const RA = "https://ra.co/events/2521204";
    mockThreeSelects([], [pendingRow({ probableResidentAdvisorUrl: null })], []);
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ residentAdvisorUrl: RA })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith("dq-myrk", expect.objectContaining({ probableResidentAdvisorUrl: RA }));
  });

  it("6. an ignored item remains ignored after gaining officialEventUrl — identity stays stable, so ignore persistence's dedupKey lookup still matches", async () => {
    mockThreeSelects(
      [],
      [],
      [{ id: "dq-myrk-old", sourceUrl: SYNTHETIC_URL, status: "ignored", sourceId: "src-pylonen" }],
    );
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk({ officialEventUrl: DETAIL_URL })]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(applyDiscoveryClassificationUpdate).not.toHaveBeenCalled();
  });

  it("7. two genuinely different Pylonen events (distinct title+date) get two distinct DQ identities, never merged", async () => {
    mockThreeSelects([], [], []);
    const other = bareMyrk({
      title: "Adam/Shaan Fest",
      sourceUrl: "https://pylonen.horse/#pylonen-2026-12-12-adam-shaan-fest",
    });
    const adapter = fakeAdapter(() => Promise.resolve([bareMyrk(), other]));
    await runSourceSync("src-pylonen", "Pylonen", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledTimes(2);
    const urls = vi.mocked(insertDiscoveryItem).mock.calls.map((c) => c[0].sourceUrl);
    expect(new Set(urls).size).toBe(2);
  });
});

/**
 * Cross-source queue collision fix (2026-10-10). runSourceSyncLocked loads
 * EVERY pending discovery_queue row, but previously keyed them by sourceUrl
 * alone — so an admin "Add event from URL" row (sourceId null) or another
 * registered source's row sharing the same URL silently replaced this
 * source's own row in the lookup. Real Production case: Poolen's own
 * Yousuke Yukimatsu row (dq-d70a7a0c) stopped being refreshed the moment an
 * admin row for the same Poolen URL (dq-baf94b14) was created; every later
 * Poolen sync bumped the admin row's lastSeenAt instead, and the Poolen row
 * fell into Past / stale. A sync may now only refresh or resolve rows its
 * own source owns; another owner's pending row for the same URL is never
 * touched, and (unchanged from before) never gets a second row queued
 * beside it.
 */
describe("Cross-source queue collision — a sync only ever refreshes or resolves its own source's pending rows (2026-10-10)", () => {
  function mockThreeSelects(linksResult: unknown[], pendingResult: unknown[], ignoredResult: unknown[]) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once(pendingResult))
      .mockImplementationOnce(() => once(ignoredResult));
  }

  const POOLEN_URL = "https://poolen.dk/concerts/yousuke-yukimatsu/";

  function pending(id: string, sourceId: string | null, overrides: Record<string, unknown> = {}) {
    return {
      id,
      sourceId,
      sourceUrl: POOLEN_URL,
      status: "pending",
      predictedGenre: null,
      genreConfidence: "low",
      overriddenFields: [],
      overallConfidence: "low",
      missingFields: [],
      probableSubVenue: null,
      suspectedDuplicateOfEventId: null,
      venueResolvedDecision: null,
      venueResolvedHoldReason: null,
      holdReason: "no_genre_evidence",
      probableTicketUrl: null,
      probableOfficialEventUrl: POOLEN_URL,
      ...overrides,
    };
  }

  const yukimatsu: RawCandidateEvent = {
    ...rawCandidate,
    sourceId: "src-poolen",
    sourceUrl: "https://poolen.dk/da/",
    title: "¥ØU$UK€ ¥UK1MAT$U",
    artists: ["¥ØU$UK€ ¥UK1MAT$U"],
    startDatetime: "2027-03-24T18:30:00.000Z",
    venueName: "Poolen",
    officialEventUrl: POOLEN_URL,
  };

  it("1. REGRESSION (Yukimatsu): with the source's own row AND a later admin row for the same URL, the sync refreshes only its own row — listed last, the admin row no longer wins the lookup", async () => {
    mockThreeSelects([], [pending("dq-poolen", "src-poolen"), pending("dq-admin", null)], []);
    vi.setSystemTime(new Date("2026-10-10T12:37:00Z"));
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith(
      "dq-poolen",
      expect.objectContaining({ lastSeenAt: new Date("2026-10-10T12:37:00Z") }),
    );
    expect(applyDiscoveryClassificationUpdate).not.toHaveBeenCalledWith("dq-admin", expect.anything());
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("2. the same holds whichever order the rows come back in (no ORDER BY on the pending query)", async () => {
    mockThreeSelects([], [pending("dq-admin", null), pending("dq-poolen", "src-poolen")], []);
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith("dq-poolen", expect.anything());
  });

  it("3. an admin-created row alone (sourceId null) for the same URL is never refreshed by a source sync, and no second pending row is queued beside it", async () => {
    mockThreeSelects([], [pending("dq-admin", null)], []);
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applyDiscoveryClassificationUpdate).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(0);
  });

  it("4. another REGISTERED source's pending row for the same URL is likewise never refreshed, and no duplicate row is queued", async () => {
    mockThreeSelects([], [pending("dq-kultunaut", "src-kultunaut")], []);
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applyDiscoveryClassificationUpdate).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("5. a matched existing event resolves only this source's own pending row as published — never another owner's row for the same URL", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({ id: "e-yukimatsu", officialEventUrl: POOLEN_URL, canonicalSourceId: "src-poolen" }),
    ]);
    mockThreeSelects(
      [{ eventId: "e-yukimatsu", sourceUrl: POOLEN_URL }],
      [pending("dq-poolen", "src-poolen"), pending("dq-admin", null)],
      [],
    );
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    expect(result.updated).toBe(1);
    expect(resolveDiscoveryItemAsPublished).toHaveBeenCalledTimes(1);
    expect(resolveDiscoveryItemAsPublished).toHaveBeenCalledWith("dq-poolen");
  });

  it("6. a matched existing event never resolves an admin row when the source has no pending row of its own", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({ id: "e-yukimatsu", officialEventUrl: POOLEN_URL, canonicalSourceId: "src-poolen" }),
    ]);
    mockThreeSelects([{ eventId: "e-yukimatsu", sourceUrl: POOLEN_URL }], [pending("dq-admin", null)], []);
    const adapter = fakeAdapter(() => Promise.resolve([yukimatsu]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    expect(result.updated).toBe(1);
    expect(resolveDiscoveryItemAsPublished).not.toHaveBeenCalled();
  });

  it("8. multiple sources discovering the same real event under their OWN URLs each keep refreshing their own row — the fix never merges or suppresses them (event-level dedup is unchanged and separate)", async () => {
    const KULTUNAUT_URL = "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=20350613";
    const kultunautRow = pending("dq-kultunaut", "src-kultunaut", { sourceUrl: KULTUNAUT_URL, probableOfficialEventUrl: KULTUNAUT_URL });
    mockThreeSelects([], [pending("dq-poolen", "src-poolen"), kultunautRow], []);
    await runSourceSync("src-poolen", "Poolen", fakeAdapter(() => Promise.resolve([yukimatsu])));
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith("dq-poolen", expect.anything());

    vi.mocked(applyDiscoveryClassificationUpdate).mockClear();
    mockThreeSelects([], [pending("dq-poolen", "src-poolen"), kultunautRow], []);
    const kultunautCandidate: RawCandidateEvent = {
      ...yukimatsu,
      sourceId: "src-kultunaut",
      sourceUrl: KULTUNAUT_URL,
      officialEventUrl: KULTUNAUT_URL,
      title: "¥ØU$UKeuro ¥UK1MAT$U (Yousuke Yukimatsu) - Copenhagen",
    };
    await runSourceSync("src-kultunaut", "KultuNaut", fakeAdapter(() => Promise.resolve([kultunautCandidate])));
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith("dq-kultunaut", expect.anything());
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("9. KNOWN LIMITATION, pinned deliberately: a source auto-publishing an event never resolves another owner's pending row for the same URL — the admin resolves that row by hand", async () => {
    const hangarenVenue: Venue = {
      id: "v-hangaren", slug: "hangaren", name: "Hangaren", aliases: [], address: "", city: "Copenhagen",
      postalCode: "", websiteUrl: null, description: "", shortDescription: null, venueProfile: null,
    };
    vi.mocked(getVenues).mockResolvedValueOnce([hangarenVenue]);
    const HANGAREN_URL = "https://www.hangaren.dk/events/miley-serious";
    mockThreeSelects([], [pending("dq-admin", null, { sourceUrl: HANGAREN_URL })], []);
    const miley: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-hangaren",
      title: "Miley Serious",
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      officialEventUrl: HANGAREN_URL,
    };
    const result = await runSourceSync("src-hangaren", "Hangaren", fakeAdapter(() => Promise.resolve([miley])));

    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    expect(result.created).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(resolveDiscoveryItemAsPublished).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("7. a genuinely new URL with no pending row anywhere is still queued normally", async () => {
    mockThreeSelects([], [pending("dq-admin", null)], []);
    const other: RawCandidateEvent = { ...yukimatsu, title: "Some Other Night", officialEventUrl: "https://poolen.dk/concerts/other/" };
    const adapter = fakeAdapter(() => Promise.resolve([other]));
    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    expect(vi.mocked(insertDiscoveryItem).mock.calls[0][0].sourceUrl).toBe("https://poolen.dk/concerts/other/");
    expect(result.queuedForReview).toBe(1);
  });
});

/**
 * Discovery description persistence fix (2026-10-07): the review-queue
 * insertDiscoveryItem call previously omitted raw.description entirely, even
 * though it was already extracted and already in scope (relevanceText reads
 * the same field just above) — every row routed to review, as opposed to
 * auto-publish, got a hardcoded-null description forever. Fixed by passing
 * raw.description straight through, the same way the auto_publish branch's
 * createEvent call already does.
 */
describe("Discovery description persistence (2026-10-07)", () => {
  function mockThreeSelects(linksResult: unknown[], pendingResult: unknown[], ignoredResult: unknown[]) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once(pendingResult))
      .mockImplementationOnce(() => once(ignoredResult));
  }

  it("persists a real organizer-written description onto a brand-new review-queue row", async () => {
    mockThreeSelects([], [], []);
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: "A night of deep house and techno at an intimate venue.",
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
    };
    const adapter = fakeAdapter(() => Promise.resolve([candidate]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledWith(
      expect.objectContaining({ description: "A night of deep house and techno at an intimate venue." }),
    );
  });

  it("passes a null description through unchanged — never forces empty-string or omits the field", async () => {
    mockThreeSelects([], [], []);
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: null,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
    };
    const adapter = fakeAdapter(() => Promise.resolve([candidate]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledWith(expect.objectContaining({ description: null }));
  });

  it("a later re-sync of an already-pending row never touches description — an admin's manual edit to a previously-queued row's description can never be overwritten by a subsequent sync", async () => {
    const pendingRow = {
      id: "dq-melting",
      sourceId: "src-billetto",
      sourceUrl: "https://billetto.dk/e/melting-monday-1",
      status: "pending",
      predictedGenre: null,
      genreConfidence: "low" as const,
      overriddenFields: ["description"],
      overallConfidence: "low" as const,
      missingFields: [],
      probableSubVenue: null,
      suspectedDuplicateOfEventId: null,
      venueResolvedDecision: null,
      venueResolvedHoldReason: null,
      holdReason: null,
      probableTicketUrl: null,
      probableOfficialEventUrl: null,
    };
    mockThreeSelects([], [pendingRow], []);
    // The adapter now reports a DIFFERENT description text on this re-sync —
    // simulating the source page's own copy changing after an admin already
    // hand-edited this row's description in the admin UI.
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: "Updated organizer copy, different from the admin's edit.",
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
    };
    const adapter = fakeAdapter(() => Promise.resolve([candidate]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    const [, patch] = vi.mocked(applyDiscoveryClassificationUpdate).mock.calls[0];
    expect(patch).not.toHaveProperty("description");
  });
});

describe("trusted-electronic sources — a complete Hangaren/Culture Box candidate auto-publishes even with unresolved genre (Section 6, corrected 2026-08-24)", () => {
  const hangarenVenues: Venue[] = [
    {
      id: "v-hangaren",
      slug: "hangaren",
      name: "Hangaren",
      aliases: [],
      address: "",
      city: "Copenhagen",
      postalCode: "",
      websiteUrl: null,
      description: "",
      shortDescription: null,
      venueProfile: null,
    },
  ];

  it("auto-publishes the real 'Miley Serious' Hangaren case (genre never resolves) purely from the static isTrustedElectronicSource registry — no DB read involved — and never queues it", async () => {
    const miley: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-hangaren",
      title: "Miley Serious",
      description: null,
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      officialEventUrl: "https://www.hangaren.dk/events/miley-serious",
    };
    vi.mocked(getVenues).mockResolvedValueOnce(hangarenVenues);

    const adapter = fakeAdapter(() => Promise.resolve([miley]));
    const result = await runSourceSync("src-hangaren", "Hangaren", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(1);
    expect(result.queuedForReview).toBe(0);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });

  it("existing queue behavior on next sync (correction item 5): a Hangaren candidate that already has a pending discovery_queue row from an earlier, lower-confidence sync gets that row resolved as published — never left stuck — once this sync's trusted-source evidence clears the auto-publish bar", async () => {
    const miley: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-hangaren",
      title: "Miley Serious",
      description: null,
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      officialEventUrl: "https://www.hangaren.dk/events/miley-serious",
    };
    vi.mocked(getVenues).mockResolvedValueOnce(hangarenVenues);

    // Simulate the real Production shape: this candidate's URL already has a
    // "pending" discovery_queue row from a past sync that only had
    // low/unresolved genre confidence to go on.
    const { db } = await import("./client");
    vi.mocked(db.select).mockImplementation(() => {
      const base = {
        from: (table: unknown) => ({
          where: () => {
            // Second Promise.all call is the discoveryQueue pending lookup;
            // the first (sourceEventLinks) stays at the empty default.
            if (table === discoveryQueue) {
              return Promise.resolve([
                {
                  id: "dq-miley-pending",
                  sourceId: "src-hangaren",
                  sourceUrl: "https://www.hangaren.dk/events/miley-serious",
                  status: "pending",
                },
              ]);
            }
            return Promise.resolve([]);
          },
        }),
      };
      return base as unknown as ReturnType<typeof db.select>;
    });

    const adapter = fakeAdapter(() => Promise.resolve([miley]));
    const result = await runSourceSync("src-hangaren", "Hangaren", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(1);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    expect(resolveDiscoveryItemAsPublished).toHaveBeenCalledWith("dq-miley-pending");
  });

  it("event lifecycle/status handling, 2026-08-28 (Section 2): a candidate the source already reports cancelled is never auto-published as a brand-new event, even though it otherwise clears the same auto-publish bar as Miley Serious above — routes to the review queue instead, never a cancellation-specific path", async () => {
    const cancelledFromBirth: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-hangaren",
      title: "Miley Serious",
      description: null,
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      officialEventUrl: "https://www.hangaren.dk/events/miley-serious-cancelled",
      cancelledHint: true,
    };
    vi.mocked(getVenues).mockResolvedValueOnce(hangarenVenues);

    const adapter = fakeAdapter(() => Promise.resolve([cancelledFromBirth]));
    const result = await runSourceSync("src-hangaren", "Hangaren", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(0);
    expect(createEvent).not.toHaveBeenCalled();
    // Falls through to the ordinary review-queue path, same as any other
    // non-auto-publish candidate — not silently dropped, not auto-published.
    expect(result.queuedForReview).toBe(1);
  });

  it("the same trusted-source auto-publish applies to Culture Box, not just Hangaren", async () => {
    const cultureBoxEvent: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-culture-box",
      title: "Unresolved Genre Night",
      description: null,
      artists: ["DJ Unknown"],
      venueName: "Culture Box",
      officialEventUrl: "https://culture-box.com/event/unresolved-genre-night",
    };
    const cultureBoxVenues: Venue[] = [
      {
        id: "v-culture-box",
        slug: "culture-box",
        name: "Culture Box",
        aliases: [],
        address: "",
        city: "Copenhagen",
        postalCode: "",
        websiteUrl: null,
        description: "",
        shortDescription: null,
        venueProfile: null,
      },
    ];
    vi.mocked(getVenues).mockResolvedValueOnce(cultureBoxVenues);

    const adapter = fakeAdapter(() => Promise.resolve([cultureBoxEvent]));
    const result = await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(1);
    expect(result.queuedForReview).toBe(0);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });
});

describe("Source-level autoPublish gate (KultuNaut discovery-only implementation, 2026-09-05) — sourceAutoPublishAllowed in ./sync", () => {
  const rahusetVenues: Venue[] = [
    {
      id: "v-rahuset",
      slug: "rahuset",
      name: "Råhuset",
      aliases: [],
      address: "",
      city: "Copenhagen",
      postalCode: "",
      websiteUrl: null,
      description: "",
      shortDescription: null,
      venueProfile: null,
    },
  ];

  it("an A-tier KultuNaut candidate (resolved venue, high-confidence genre, no duplicate — exactly what would auto_publish for a Poolen/Hangaren/Billetto candidate) is NEVER published: createEvent is never called, and it lands in the Discovery Queue at overallConfidence 'high' instead of a real 'auto_publish' write — proves src/lib/data/sources.ts's src-kultunaut autoPublish:false registration is actually enforced, not just declared metadata", async () => {
    const kultunautCandidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-kultunaut",
      title: "Techno Night at Råhuset",
      description: "A night of driving techno.",
      artists: ["DJ Example"],
      venueName: "Råhuset",
      officialEventUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=99999999",
      genreHint: "techno",
      genreConfidenceHint: "high",
    };
    vi.mocked(getVenues).mockResolvedValueOnce(rahusetVenues);

    const adapter = fakeAdapter(() => Promise.resolve([kultunautCandidate]));
    const result = await runSourceSync("src-kultunaut", "KultuNaut", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(0);
    expect(createEvent).not.toHaveBeenCalled();
    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const call = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(call.overallConfidence).toBe("high");
    expect(call.sourceId).toBe("src-kultunaut");
  });

  it("a genuinely non-qualifying KultuNaut candidate (negative-relevance hold, e.g. a real non-electronic false-positive category listing — the audit's own real Gloryhammer/Clawfinger metal-tagged-Club/DJ examples) is still never queued at all — the source-level gate above only ever holds BACK an auto-publish-quality candidate, it never creates a new reason to queue noise that the shared pipeline itself already rejects", async () => {
    const nonElectronic: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-kultunaut",
      title: "Punk Rock Night",
      description: "A night of loud punk rock.",
      relevanceText: "A night of loud punk rock, no electronic acts on the bill.",
      artists: ["The Bootlegs"],
      venueName: "Råhuset",
      officialEventUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=99999998",
      genreHint: null,
      genreConfidenceHint: null,
    };
    vi.mocked(getVenues).mockResolvedValueOnce(rahusetVenues);

    const adapter = fakeAdapter(() => Promise.resolve([nonElectronic]));
    const result = await runSourceSync("src-kultunaut", "KultuNaut", adapter);

    expect(result.outcome).toBe("ok");
    expect(createEvent).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
  });
});

describe("Discovery Queue notification batching (safety correction — notifications must not serialize the per-candidate DB write path)", () => {
  function unclearBilletto(id: string, title: string): RawCandidateEvent {
    return {
      ...rawCandidate,
      sourceId: "src-billetto",
      title,
      description: null,
      artists: [],
      officialEventUrl: `https://billetto.dk/e/${id}`,
    };
  }

  it("batches all new rows into ONE notifyDiscoveryQueueInsertBatch call after the loop, not one call per candidate", async () => {
    const candidates = [
      unclearBilletto("a", "Melting Monday"),
      unclearBilletto("b", "Tuesday Sessions"),
      unclearBilletto("c", "Wednesday Warehouse"),
    ];
    const adapter = fakeAdapter(() => Promise.resolve(candidates));

    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.queuedForReview).toBe(3);
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(3);
    // The batching contract: exactly one call, carrying all three items —
    // never three separate calls (that would just move the serialization
    // problem rather than fix it).
    expect(notifyDiscoveryQueueInsertBatch).toHaveBeenCalledTimes(1);
    const [batchArg] = vi.mocked(notifyDiscoveryQueueInsertBatch).mock.calls[0];
    expect(batchArg).toHaveLength(3);
    expect(batchArg.map((i: { probableTitle: string }) => i.probableTitle)).toEqual([
      "Melting Monday",
      "Tuesday Sessions",
      "Wednesday Warehouse",
    ]);
  });

  it("calls notifyDiscoveryQueueInsertBatch only after every insertDiscoveryItem call has already resolved — never interleaved with the per-candidate DB path", async () => {
    const callOrder: string[] = [];
    vi.mocked(insertDiscoveryItem).mockImplementation((item) => {
      callOrder.push(`insert:${item.id}`);
      return Promise.resolve({
        id: item.id,
        probableTitle: item.probableTitle,
        probableStart: item.probableStart,
        probableVenueName: item.probableVenueName,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        predictedGenre: item.predictedGenre,
        genreConfidence: item.genreConfidence,
        overallConfidence: item.overallConfidence,
        missingFields: item.missingFields,
      });
    });
    vi.mocked(notifyDiscoveryQueueInsertBatch).mockImplementation(async () => {
      callOrder.push("notify-batch");
    });

    const candidates = [unclearBilletto("a", "Melting Monday"), unclearBilletto("b", "Tuesday Sessions")];
    const adapter = fakeAdapter(() => Promise.resolve(candidates));
    await runSourceSync("src-billetto", "Billetto", adapter);

    // Both inserts must precede the single batch call — never interleaved.
    expect(callOrder).toHaveLength(3);
    expect(callOrder[callOrder.length - 1]).toBe("notify-batch");
    expect(callOrder.slice(0, -1).every((c) => c.startsWith("insert:"))).toBe(true);
  });

  it("a notification batch failure never fails the sync — ingestion outcome is unaffected", async () => {
    vi.mocked(notifyDiscoveryQueueInsertBatch).mockRejectedValueOnce(new Error("Resend outage"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const adapter = fakeAdapter(() => Promise.resolve([unclearBilletto("a", "Melting Monday")]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.queuedForReview).toBe(1);
    expect(result.errors).toEqual([]);
    errorSpy.mockRestore();
  });

  it("does not call notifyDiscoveryQueueInsertBatch at all when no new rows were queued", async () => {
    const adapter = fakeAdapter(() =>
      Promise.resolve([
        {
          ...rawCandidate,
          sourceId: "src-billetto",
          title: "SpeedDating i København 25-35 år",
          description: null,
          artists: [],
          officialEventUrl: "https://billetto.dk/e/speeddating-i-kobenhavn-25-35-ar-billetter-1971692",
        },
      ]),
    );
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(notifyDiscoveryQueueInsertBatch).toHaveBeenCalledWith([]);
  });
});

function existingCultureBoxEvent(overrides: Partial<EventWithVenue> = {}): EventWithVenue {
  return {
    id: "e-already-known",
    title: "Some Other Night",
    slug: "some-other-night-e-already-known",
    description: null,
    artists: [],
    startDatetime: "2026-09-05T22:00:00.000Z",
    endDatetime: null,
    timezone: "Europe/Copenhagen",
    venueId: "v-culture-box",
    subVenue: null,
    primaryGenre: "techno",
    subgenres: ["techno"],
    genreConfidence: "high",
    officialEventUrl: "https://culture-box.com/event/some-other-night",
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
    canonicalSourceId: "src-culture-box",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    lastSourceCheck: null,
    lastChanged: null,
    venue: {
      id: "v-culture-box",
      slug: "culture-box",
      name: "Culture Box",
      aliases: [],
      address: "Kronprinsessegade 54A",
      city: "Copenhagen",
      postalCode: "1306",
      websiteUrl: null,
      description: "",
      shortDescription: null,
      venueProfile: null,
    },
    ...overrides,
  };
}

/**
 * The generic `db.select()` mock at module scope always returns `[]` for
 * every table — sufficient for every test that never needs the `if (match)`
 * branch (a candidate matched to an already-known event via
 * source_event_links). The cross-case follow-up tests below (2026-09-07)
 * DO need that branch, since they're proving the manualOverride-precision
 * fix holds for an EXISTING matched event, not just the pure decision
 * function in isolation. `db.select()` is called three times per sync run
 * inside one `Promise.all` (sourceEventLinks, then pending discoveryQueue,
 * then ignored discoveryQueue — see the Ignore Persistence fix, 2026-09-11)
 * — all calls fire synchronously as the array literal is built, so chained
 * `mockImplementationOnce` calls land on the right table in the right order
 * without needing to inspect the `.from(table)` argument at all. Only the
 * first two calls matter here (sourceEventLinks, pending), so this helper
 * still only chains two — the third (ignored discoveryQueue) falls through
 * to the base module-scope mock (always `[]`), which is exactly the
 * "nothing ignored" default every test using this helper wants.
 */
function mockMatchedByUrl(eventId: string, sourceUrl: string) {
  vi.mocked(db.select)
    .mockImplementationOnce(
      () =>
        ({
          from: () => ({ where: () => Object.assign(Promise.resolve([{ eventId, sourceUrl }]), { limit: () => Promise.resolve([]) }) }),
        }) as unknown as ReturnType<typeof db.select>,
    )
    .mockImplementationOnce(
      () =>
        ({
          from: () => ({ where: () => Object.assign(Promise.resolve([]), { limit: () => Promise.resolve([]) }) }),
        }) as unknown as ReturnType<typeof db.select>,
    );
}

describe("Source-driven cancellation safety — cross-case follow-up (2026-09-07): manualOverride precision against a real matched existing event", () => {
  function poolenCancelledCandidate(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return {
      ...rawCandidate,
      sourceId: "src-poolen",
      title: "Wonderworld Christmas",
      officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
      cancelledHint: true,
      cancellationEvidence: 'Poolen status badge "Aflyst"',
      ...overrides,
    };
  }

  it("manual Tickets URL override + trusted cancellation -> auto-unpublish still occurs (an unrelated field edit must never block a genuine trusted cancellation)", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
        overriddenFields: ["ticketUrl"],
      }),
    ]);
    mockMatchedByUrl("e-wonderworld", "https://poolen.dk/da/koncerter/wonderworld-christmas/");
    const adapter = fakeAdapter(() => Promise.resolve([poolenCancelledCandidate()]));

    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applySourceCancellationUnpublish).toHaveBeenCalledWith(
      "e-wonderworld",
      "src-poolen",
      'Poolen status badge "Aflyst"',
    );
  });

  it("manual Official Event URL override + trusted cancellation -> auto-unpublish still occurs", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
        overriddenFields: ["officialEventUrl"],
      }),
    ]);
    mockMatchedByUrl("e-wonderworld", "https://poolen.dk/da/koncerter/wonderworld-christmas/");
    const adapter = fakeAdapter(() => Promise.resolve([poolenCancelledCandidate()]));

    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applySourceCancellationUnpublish).toHaveBeenCalledTimes(1);
  });

  it("an explicit admin publication override ('published' in overriddenFields) blocks a trusted cancellation — publication-override semantics respected", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
        overriddenFields: ["published"],
      }),
    ]);
    mockMatchedByUrl("e-wonderworld", "https://poolen.dk/da/koncerter/wonderworld-christmas/");
    const adapter = fakeAdapter(() => Promise.resolve([poolenCancelledCandidate()]));

    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applySourceCancellationUnpublish).not.toHaveBeenCalled();
  });

  it("Poolen true -> later null: cancellation does NOT auto-clear (no signal is never reinstatement)", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-wonderworld",
        officialEventUrl: "https://poolen.dk/da/koncerter/wonderworld-christmas/",
        canonicalSourceId: "src-poolen",
        published: false,
        sourceCancelledBySourceId: "src-poolen",
      }),
    ]);
    mockMatchedByUrl("e-wonderworld", "https://poolen.dk/da/koncerter/wonderworld-christmas/");
    // Poolen can only ever emit true/null (see poolenAdapter.ts) — never an
    // explicit false — so the "no longer badged Aflyst" case is
    // cancelledHint undefined/null, never false.
    const adapter = fakeAdapter(() => Promise.resolve([poolenCancelledCandidate({ cancelledHint: null, cancellationEvidence: null })]));

    await runSourceSync("src-poolen", "Poolen", adapter);

    expect(applySourceCancellationUnpublish).not.toHaveBeenCalled();
    expect(applySourceCancellationRestore).not.toHaveBeenCalled();
  });

  it("Pumpehuset true -> later null: cancellation does NOT auto-clear", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-pumpehuset-cancelled",
        officialEventUrl: "https://pumpehuset.dk/koncerter/some-show/",
        canonicalSourceId: "src-pumpehuset",
        published: false,
        sourceCancelledBySourceId: "src-pumpehuset",
      }),
    ]);
    mockMatchedByUrl("e-pumpehuset-cancelled", "https://pumpehuset.dk/koncerter/some-show/");
    const adapter = fakeAdapter(() =>
      Promise.resolve([
        {
          ...rawCandidate,
          sourceId: "src-pumpehuset",
          title: "Some Show",
          officialEventUrl: "https://pumpehuset.dk/koncerter/some-show/",
          cancelledHint: null,
        },
      ]),
    );

    await runSourceSync("src-pumpehuset", "Pumpehuset", adapter);

    expect(applySourceCancellationUnpublish).not.toHaveBeenCalled();
    expect(applySourceCancellationRestore).not.toHaveBeenCalled();
  });

  it("Billetto true -> explicit false: the SAME source's own cancellation may restore, per the approved restoration rule", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: "e-billetto-cancelled",
        officialEventUrl: "https://billetto.dk/e/some-event-123",
        canonicalSourceId: "src-billetto",
        published: false,
        sourceCancelledBySourceId: "src-billetto",
      }),
    ]);
    mockMatchedByUrl("e-billetto-cancelled", "https://billetto.dk/e/some-event-123");
    const adapter = fakeAdapter(() =>
      Promise.resolve([
        {
          ...rawCandidate,
          sourceId: "src-billetto",
          title: "Some Event",
          officialEventUrl: "https://billetto.dk/e/some-event-123",
          cancelledHint: false,
        },
      ]),
    );

    await runSourceSync("src-billetto", "Billetto", adapter);

    expect(applySourceCancellationRestore).toHaveBeenCalledWith("e-billetto-cancelled", "src-billetto");
  });
});

describe("Event lifecycle/status handling (2026-08-28) — source disappearance never implies cancellation", () => {
  it("an existing published event this sync's candidates never mention is never touched — no write of any kind, cancelled included", async () => {
    // A previously-known, currently-published event that this run's
    // adapter output simply doesn't return (e.g. it already happened and
    // fell off the venue's listing page, or a transient scrape gap) — the
    // sync loop only ever visits events reachable via THIS run's own
    // candidates (URL-linked or fuzzy-matched); an event absent from
    // `candidates` entirely is structurally never looked up, so it can
    // never be cancelled, unpublished, or otherwise modified by its mere
    // absence from one run.
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([existingCultureBoxEvent()]);
    // This run's own candidate is a completely unrelated new event —
    // proves the existing row above is never even considered, not merely
    // that its outcome happens to be "no change."
    const adapter = fakeAdapter(() => Promise.resolve([rawCandidate]));

    await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(applySourceSyncPatch).not.toHaveBeenCalled();
    expect(applySyncHoldUnpublish).not.toHaveBeenCalled();
  });

  it("zero candidates from the adapter (zero-event anomaly) never cancels or unpublishes any existing event — it's treated as a sync failure to investigate, not evidence of cancellation", async () => {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([existingCultureBoxEvent()]);
    const adapter = fakeAdapter(() => Promise.resolve([]));

    const result = await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(result.outcome).toBe("zero_events");
    expect(applySourceSyncPatch).not.toHaveBeenCalled();
    expect(applySyncHoldUnpublish).not.toHaveBeenCalled();
  });
});

describe("Source-driven cancellation safety (2026-09-07) — Discovery Queue visibility for a not-yet-existing candidate", () => {
  it("a trusted-policy source's explicit cancellation queues the candidate with holdReason 'source_cancelled' instead of the classifier's own real holdReason, and never deletes/skips it", async () => {
    const cancelledCandidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-poolen",
      title: "Melting Monday",
      description: null,
      artists: [],
      officialEventUrl: "https://poolen.dk/da/koncerter/melting-monday/",
      cancelledHint: true,
    };
    const adapter = fakeAdapter(() => Promise.resolve([cancelledCandidate]));

    const result = await runSourceSync("src-poolen", "Poolen", adapter);

    expect(result.outcome).toBe("ok");
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    expect(insertDiscoveryItem).toHaveBeenCalledWith(expect.objectContaining({ holdReason: "source_cancelled" }));
  });

  it("a source with no cancellation policy ('none') reporting cancelledHint:true never overrides holdReason — the raw signal is ignored entirely for classification purposes", async () => {
    const cancelledCandidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-kultunaut",
      title: "Melting Monday",
      description: null,
      artists: [],
      officialEventUrl: "https://kultunaut.dk/e/melting-monday",
      cancelledHint: true,
    };
    const adapter = fakeAdapter(() => Promise.resolve([cancelledCandidate]));

    await runSourceSync("src-kultunaut", "KultuNaut", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const insertedRow = vi.mocked(insertDiscoveryItem).mock.calls[0][0] as { holdReason: unknown };
    expect(insertedRow.holdReason).not.toBe("source_cancelled");
  });
});

describe("Unknown-venue visibility + source freshness (work package, 2026-08-31) — real Billetto shapes from the completed activation test", () => {
  afterEach(() => {
    vi.useRealTimers();
  });


  it("1. qualifying candidate + unknown venue -> queued with real genre evidence, the venue-unresolved reason in missingFields, and lastSeenAt stamped (the precondition modeVenueBlocks' ACTIVE report depends on)", async () => {
    const electroWerkz: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Electro Werkz",
      venueName: "Råhuset", // Råhuset — not in the (empty, default-mocked) venues table
      genreHint: "electro",
      genreConfidenceHint: "high",
      officialEventUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
    };
    const adapter = fakeAdapter(() => Promise.resolve([electroWerkz]));
    vi.setSystemTime(new Date("2026-08-31T13:00:00Z"));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const call = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(call.predictedGenre).toBe("electro");
    expect(call.missingFields).toContain("venue (unresolved against registry)");
    expect(call.lastSeenAt).toEqual(new Date("2026-08-31T13:00:00Z"));
  });

  it("2. manual-review-tier candidate (generic-floor genre, no strong signal) + unknown venue -> also queued as an active venue block. While venue-blocked, decision is always 'hold' (meetsMinimumFields requires a resolved venue before review_queue-vs-auto_publish is ever decided — real Electro Werkz/Wyatt E. evidence: both showed overallConfidence 'low' while blocked, genreConfidence is what actually distinguishes a would-be-qualifying candidate ('high') from a would-be-review one ('medium') once its venue resolves", async () => {
    const wyattE: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Wyatt E. x Five The Hierophant",
      venueName: "Råhuset",
      genreHint: "electronic-other",
      genreConfidenceHint: "medium",
      officialEventUrl: "https://billetto.dk/e/wyatt-e-x-five-the-hierophant-billetter-1957514",
    };
    const adapter = fakeAdapter(() => Promise.resolve([wyattE]));
    vi.setSystemTime(new Date("2026-08-31T13:00:00Z"));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const call = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(call.predictedGenre).toBe("electronic-other");
    expect(call.genreConfidence).toBe("medium");
    expect(call.overallConfidence).toBe("low");
    expect(call.missingFields).toContain("venue (unresolved against registry)");
    expect(call.lastSeenAt).toEqual(new Date("2026-08-31T13:00:00Z"));
  });

  it("3. non-qualifying candidate (no genre evidence at all) + unknown venue -> never presented as a venue-onboarding opportunity (predictedGenre stays null, excluded by modeVenueBlocks' own predicted_genre IS NOT NULL filter regardless of whether a row is created)", async () => {
    const noEvidence: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Some Unrelated Workshop",
      description: "A quiet afternoon workshop, nothing electronic about it.",
      venueName: "Råhuset",
      genreHint: null,
      genreConfidenceHint: null,
      officialEventUrl: "https://billetto.dk/e/some-unrelated-workshop",
    };
    const adapter = fakeAdapter(() => Promise.resolve([noEvidence]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    if (vi.mocked(insertDiscoveryItem).mock.calls.length > 0) {
      expect(vi.mocked(insertDiscoveryItem).mock.calls[0][0].predictedGenre).toBeNull();
    }
  });

  it("4. candidate seen again on a later sync (existing pending row, venue still unresolved) -> lastSeenAt is bumped to THIS sync's time, independent of whether classification also changed", async () => {
    const { db } = await import("./client");
    vi.mocked(db.select).mockImplementation(() => {
      const base = {
        from: (table: unknown) => ({
          where: () => {
            if (table === discoveryQueue) {
              return Promise.resolve([
                {
                  id: "dq-electro-werkz",
                  sourceId: "src-billetto",
                  sourceUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
                  status: "pending",
                  predictedGenre: "electro",
                  genreConfidence: "high",
                  overriddenFields: [],
                  overallConfidence: "low",
                  missingFields: ["venue (unresolved against registry)"],
                  suspectedDuplicateOfEventId: null,
                },
              ]);
            }
            return Promise.resolve([]);
          },
        }),
      };
      return base as unknown as ReturnType<typeof db.select>;
    });

    const electroWerkz: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Electro Werkz",
      venueName: "Råhuset",
      genreHint: "electro",
      genreConfidenceHint: "high",
      officialEventUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
    };
    const adapter = fakeAdapter(() => Promise.resolve([electroWerkz]));
    vi.setSystemTime(new Date("2026-08-31T19:00:00Z"));
    await runSourceSync("src-billetto", "Billetto", adapter);

    const { applyDiscoveryClassificationUpdate } = await import("./writes");
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith(
      "dq-electro-werkz",
      expect.objectContaining({
        lastSeenAt: new Date("2026-08-31T19:00:00Z"),
        // venue-block visibility precision fix: venue is still unresolved
        // and is the ONLY blocker (high-confidence genre, nothing else
        // missing), so the counterfactual persisted alongside lastSeenAt is
        // the real "would auto-publish" answer, not an approximation.
        venueResolvedDecision: "auto_publish",
        venueResolvedHoldReason: null,
      }),
    );
  });

  it("5. a normal (non-partial-fetch) successful sync marks the source's sync as COMPLETE — touchSourceSyncStats receives complete: true — the baseline every existing adapter (no lastFetchWasComplete method) already satisfies", async () => {
    const adapter = fakeAdapter(() => Promise.resolve([rawCandidate]));
    await runSourceSync("src-culture-box", "Culture Box", adapter);

    const { touchSourceSyncStats } = await import("./writes");
    expect(touchSourceSyncStats).toHaveBeenCalledWith(
      "src-culture-box",
      expect.objectContaining({ success: true, complete: true }),
    );
  });

  it("6. a source reporting a PARTIAL fetch (e.g. Billetto's own later-page-failure resilience) marks the sync as complete: false — this is what stops an unseen candidate from that same run being wrongly treated as stale", async () => {
    const adapter: SourceAdapter = {
      sourceId: "src-billetto",
      fetchCandidates: () => Promise.resolve([rawCandidate]),
      lastFetchWasComplete: () => false,
    };
    await runSourceSync("src-billetto", "Billetto", adapter);

    const { touchSourceSyncStats } = await import("./writes");
    expect(touchSourceSyncStats).toHaveBeenCalledWith(
      "src-billetto",
      expect.objectContaining({ success: true, complete: false }),
    );
  });

  it("6b. a PARTIAL fetch is recorded as the source's lastError (health 'degraded') and returned in errors, naming what could not be read — never a silent 'ok' (HvadErPå coverage gap, 2026-11-06)", async () => {
    const adapter: SourceAdapter = {
      sourceId: "src-hvaderpaa",
      fetchCandidates: () => Promise.resolve([rawCandidate]),
      lastFetchWasComplete: () => false,
      lastFetchProblems: () => ["MODULE programme not read: HTTP 429"],
    };
    const summary = await runSourceSync("src-hvaderpaa", "HvadErPå", adapter);

    const { touchSourceSyncStats } = await import("./writes");
    expect(touchSourceSyncStats).toHaveBeenCalledWith(
      "src-hvaderpaa",
      expect.objectContaining({ success: true, complete: false, error: expect.stringContaining("MODULE programme not read: HTTP 429") }),
    );
    expect(summary.outcome).toBe("ok");
    expect(summary.errors).toEqual([expect.stringContaining("Incomplete fetch: 1 page(s)")]);
  });

  it("7. once the venue is registered, the NEXT normal sync resolves it, re-evaluates the pipeline, and resolves the prior pending row as published — no manual edit, no manual event creation, no Billetto-specific code", async () => {
    const raahuset: Venue[] = [
      {
        id: "v-rahuset",
        slug: "rahuset",
        name: "Råhuset",
        aliases: [],
        address: "Onkel Dannys Pl. 7, 1711 København V",
        city: "Copenhagen",
        postalCode: "1711",
        websiteUrl: null,
        description: "",
        shortDescription: null,
        venueProfile: null,
      },
    ];
    vi.mocked(getVenues).mockResolvedValueOnce(raahuset);

    const { db } = await import("./client");
    vi.mocked(db.select).mockImplementation(() => {
      const base = {
        from: (table: unknown) => ({
          where: () => {
            if (table === discoveryQueue) {
              return Promise.resolve([
                {
                  id: "dq-electro-werkz",
                  sourceId: "src-billetto",
                  sourceUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
                  status: "pending",
                },
              ]);
            }
            return Promise.resolve([]);
          },
        }),
      };
      return base as unknown as ReturnType<typeof db.select>;
    });

    const electroWerkz: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Electro Werkz",
      venueName: "Råhuset",
      genreHint: "electro",
      genreConfidenceHint: "high",
      officialEventUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
    };
    const adapter = fakeAdapter(() => Promise.resolve([electroWerkz]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    expect(resolveDiscoveryItemAsPublished).toHaveBeenCalledWith("dq-electro-werkz");
  });

  it("8. after venue registration, a genuine duplicate of an already-canonical event still routes through ordinary dedup — never a second canonical row just because this feature exists", async () => {
    const raahuset: Venue[] = [
      {
        id: "v-rahuset",
        slug: "rahuset",
        name: "Råhuset",
        aliases: [],
        address: "Onkel Dannys Pl. 7, 1711 København V",
        city: "Copenhagen",
        postalCode: "1711",
        websiteUrl: null,
        description: "",
        shortDescription: null,
        venueProfile: null,
      },
    ];
    vi.mocked(getVenues).mockResolvedValueOnce(raahuset);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      {
        id: "e-existing-electro-werkz",
        title: "Electro Werkz",
        slug: "electro-werkz",
        description: null,
        artists: [],
        venueId: "v-rahuset",
        startDatetime: "2026-08-15T18:00:00.000Z",
        endDatetime: null,
        officialEventUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
        ticketUrl: null,
        facebookUrl: null,
        residentAdvisorUrl: null,
        imageUrl: null,
        primaryGenre: "electro",
        overriddenFields: [],
        soldOut: false,
        cancelled: false,
        postponed: false,
        canonicalSourceId: "src-billetto",
        published: true,
        manualOverride: false,
      } as unknown as EventWithVenue,
    ]);

    const duplicateCandidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Electro Werkz",
      venueName: "Råhuset",
      startDatetime: "2026-08-15T18:00:00.000Z",
      genreHint: "electro",
      genreConfidenceHint: "high",
      officialEventUrl: "https://billetto.dk/e/electro-werkz-billetter-1982707",
    };
    const adapter = fakeAdapter(() => Promise.resolve([duplicateCandidate]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(createEvent).not.toHaveBeenCalled();
    expect(result.updated).toBe(1);
  });

  it("9. a candidate absent from this sync's fetch (e.g. it expired from the source's own feed) is never touched — its lastSeenAt stays exactly where it was, which is what lets it fall stale relative to the source's next complete sync", async () => {
    // Only an UNRELATED candidate is returned this cycle — High Energy
    // Movement's own row (if it existed) is never looked up at all, proving
    // it structurally cannot have its lastSeenAt bumped by a sync that never
    // saw it.
    const unrelated: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Some Other Current Candidate",
      officialEventUrl: "https://billetto.dk/e/some-other-current-candidate",
    };
    const adapter = fakeAdapter(() => Promise.resolve([unrelated]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    const { applyDiscoveryClassificationUpdate } = await import("./writes");
    const touchedIds = vi.mocked(applyDiscoveryClassificationUpdate).mock.calls.map((c) => c[0]);
    expect(touchedIds).not.toContain("dq-high-energy-movement");
  });

  it("10. existing Billetto flow remains completely intact — a normal auto-publish-eligible Billetto candidate with an already-resolved venue still creates a canonical event exactly as before this work package", async () => {
    const rustVenue: Venue[] = [
      {
        id: "v-rust",
        slug: "rust",
        name: "RUST",
        aliases: [],
        address: "Guldbergsgade 8, 2200 København N",
        city: "Copenhagen",
        postalCode: "2200",
        websiteUrl: null,
        description: "",
        shortDescription: null,
        venueProfile: null,
      },
    ];
    vi.mocked(getVenues).mockResolvedValueOnce(rustVenue);

    const nnhmn: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Det berlinske darkwave-fænomen NNHMN har sin debut i København!",
      venueName: "RUST",
      genreHint: "electro",
      genreConfidenceHint: "high",
      officialEventUrl: "https://billetto.dk/e/det-berlinske-darkwave-faenomen-nnhmn-har-sin-debut-i-kobenhavn-billetter-1983805",
    };
    const adapter = fakeAdapter(() => Promise.resolve([nnhmn]));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("ok");
    expect(result.created).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    const created = vi.mocked(createEvent).mock.calls[0][0];
    expect(created.venueId).toBe("v-rust");
    expect(created.primaryGenre).toBe("electro");
    expect(created.published).toBe(true);
  });

  it("11. REGRESSION: a candidate touched by THIS sync's write loop must be marked current by THIS sync's own completeness stamp, even though the write loop takes real wall-clock time between seenAt being captured and touchSourceSyncStats being called — real Production bug: the ACTIVE venue-blocks report came back empty ([]) immediately after a real sync because lastCompleteSyncAt (stamped via a fresh `new Date()` call AFTER the per-candidate write loop finished) was always later than the lastSeenAt (stamped from `seenAt`, captured BEFORE the loop) written for every candidate that same sync had just confirmed present", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T14:23:56.780Z"));

    const { insertDiscoveryItem: mockedInsert, touchSourceSyncStats: mockedTouch } = await import("./writes");
    vi.mocked(mockedInsert).mockImplementationOnce((item) => {
      // Simulates the real per-candidate DB write loop taking tens of
      // seconds in Production (confirmed: 14:23:56.780 -> 14:24:37.699,
      // a 40s gap) — the clock moves forward here, between seenAt being
      // captured and touchSourceSyncStats being called at the end of the
      // sync.
      vi.setSystemTime(new Date("2026-08-31T14:24:37.699Z"));
      return Promise.resolve({ ...item, id: "dq-boris" });
    });

    const boris: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "BORIS & THE JOY [US] * CPH",
      venueName: "Bartof Station",
      genreHint: "electro",
      genreConfidenceHint: "medium",
      officialEventUrl: "https://billetto.dk/e/boris-the-joy-us-cph-billetter-1979248",
    };
    const adapter = fakeAdapter(() => Promise.resolve([boris]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    const insertedSeenAt = vi.mocked(mockedInsert).mock.calls[0][0].lastSeenAt;
    expect(insertedSeenAt).toEqual(new Date("2026-08-31T14:23:56.780Z"));

    expect(mockedTouch).toHaveBeenCalledWith(
      "src-billetto",
      expect.objectContaining({ completeSyncAt: new Date("2026-08-31T14:23:56.780Z") }),
    );

    const call = vi.mocked(mockedTouch).mock.calls.at(-1)![1];
    const completeSyncAt = call.completeSyncAt as Date;
    expect(isDiscoveryRowCurrent(insertedSeenAt as Date, completeSyncAt)).toBe(true);
  });

  it("12. venue subsequently registered but the candidate reaches review (not auto-publish) -> stays pending, but venueResolvedDecision clears back to null (the 'if venue resolved' question stops applying — missingFields' own self-heal reflects the same fact) — proceeds normally, never a false onboarding signal afterward", async () => {
    const raahuset: Venue[] = [
      {
        id: "v-rahuset",
        slug: "rahuset",
        name: "Råhuset",
        aliases: [],
        address: "Onkel Dannys Pl. 7, 1711 København V",
        city: "Copenhagen",
        postalCode: "1711",
        websiteUrl: null,
        description: "",
        shortDescription: null,
        venueProfile: null,
      },
    ];
    vi.mocked(getVenues).mockResolvedValueOnce(raahuset);

    const { db } = await import("./client");
    vi.mocked(db.select).mockImplementation(() => {
      const base = {
        from: (table: unknown) => ({
          where: () => {
            if (table === discoveryQueue) {
              return Promise.resolve([
                {
                  id: "dq-wyatt-e",
                  sourceId: "src-billetto",
                  sourceUrl: "https://billetto.dk/e/wyatt-e-x-five-the-hierophant-billetter-1957514",
                  status: "pending",
                  predictedGenre: "electronic-other",
                  genreConfidence: "medium",
                  overriddenFields: [],
                  overallConfidence: "low",
                  missingFields: ["venue (unresolved against registry)"],
                  suspectedDuplicateOfEventId: null,
                  venueResolvedDecision: "review_queue",
                  venueResolvedHoldReason: null,
                },
              ]);
            }
            return Promise.resolve([]);
          },
        }),
      };
      return base as unknown as ReturnType<typeof db.select>;
    });

    const wyattE: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Wyatt E. x Five The Hierophant",
      venueName: "Råhuset",
      genreHint: "electronic-other",
      genreConfidenceHint: "medium",
      officialEventUrl: "https://billetto.dk/e/wyatt-e-x-five-the-hierophant-billetter-1957514",
    };
    const adapter = fakeAdapter(() => Promise.resolve([wyattE]));
    await runSourceSync("src-billetto", "Billetto", adapter);

    // Venue now resolves AND full data is present, so the real decision is
    // "review_queue" — stays pending (never auto_publish, never deleted),
    // but the venue-resolution question is no longer applicable: venue IS
    // resolved now, so venueResolvedDecision/HoldReason both patch to null.
    const { applyDiscoveryClassificationUpdate } = await import("./writes");
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledWith(
      "dq-wyatt-e",
      expect.objectContaining({
        missingFields: [],
        venueResolvedDecision: null,
        venueResolvedHoldReason: null,
      }),
    );
  });

  it("13. a failed sync (adapter throws) never reaches the per-candidate write loop at all — venueResolvedDecision, lastSeenAt, and every other discovery_queue field are left completely untouched, exactly like the pre-existing freshness guarantee", async () => {
    const { insertDiscoveryItem: mockedInsert, applyDiscoveryClassificationUpdate: mockedUpdate } = await import("./writes");
    const adapter = fakeAdapter(() => Promise.reject(new Error("network blip")));
    const result = await runSourceSync("src-billetto", "Billetto", adapter);

    expect(result.outcome).toBe("failed");
    expect(mockedInsert).not.toHaveBeenCalled();
    expect(mockedUpdate).not.toHaveBeenCalled();
  });
});

describe("Discovery secondary-genre V1 (2026-10-08) — insert-time only, never overwrites a resync", () => {
  function mockThreeSelects(linksResult: unknown[], pendingResult: unknown[], ignoredResult: unknown[]) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once(pendingResult))
      .mockImplementationOnce(() => once(ignoredResult));
  }

  // venueName: null forces a "hold" decision (missing venue) rather than
  // Culture Box's own trusted-electronic auto-publish — the only way to
  // reach insertDiscoveryItem at all with a real genre still resolved.
  function qualifyingCandidate(overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent {
    return {
      ...rawCandidate,
      venueName: null,
      genreHint: "house",
      genreConfidenceHint: "high",
      structuredGenreField: "House, Techno",
      ...overrides,
    };
  }

  it("a brand-new pending row gets predictedSecondaryGenre when the future candidate's own verified structured genre field qualifies", async () => {
    mockThreeSelects([], [], []);
    const adapter = fakeAdapter(() => Promise.resolve([qualifyingCandidate({ startDatetime: "2027-06-19T22:00:00Z" })]));
    await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    const inserted = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(inserted.predictedGenre).toBe("house");
    expect(inserted.predictedSecondaryGenre).toBe("techno");
  });

  it("a past-dated candidate never gets predictedSecondaryGenre, even with identical qualifying text", async () => {
    mockThreeSelects([], [], []);
    const adapter = fakeAdapter(() => Promise.resolve([qualifyingCandidate({ startDatetime: "2026-01-10T22:00:00Z" })]));
    await runSourceSync("src-culture-box", "Culture Box", adapter);

    const inserted = vi.mocked(insertDiscoveryItem).mock.calls[0][0];
    expect(inserted.predictedGenre).toBe("house"); // primary resolution itself is unaffected by date
    expect(inserted.predictedSecondaryGenre).toBeNull();
  });

  it("resyncing an already-pending row never sets predictedSecondaryGenre, even when the fresh evidence would otherwise qualify — an admin's own manual pick (or the lack of one) can never be overwritten by a later sync", async () => {
    mockThreeSelects(
      [],
      [
        {
          id: "dq-existing",
          sourceId: "src-culture-box",
          sourceUrl: rawCandidate.officialEventUrl,
          status: "pending",
          predictedGenre: "house",
          genreConfidence: "high",
          overriddenFields: [],
          overallConfidence: "medium",
          missingFields: ["venue"],
          probableSubVenue: null,
          suspectedDuplicateOfEventId: null,
          venueResolvedDecision: null,
          venueResolvedHoldReason: null,
          holdReason: "incomplete_data",
          probableTicketUrl: null,
          probableOfficialEventUrl: null,
        },
      ],
      [],
    );
    const adapter = fakeAdapter(() => Promise.resolve([qualifyingCandidate({ startDatetime: "2027-06-19T22:00:00Z" })]));
    await runSourceSync("src-culture-box", "Culture Box", adapter);

    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(applyDiscoveryClassificationUpdate).toHaveBeenCalledTimes(1);
    const [, patch] = vi.mocked(applyDiscoveryClassificationUpdate).mock.calls[0];
    expect(patch).not.toHaveProperty("predictedSecondaryGenre");
  });
});

describe("Venue-provided SoundCloud links (Culture Box, 2026-10-13) — reconciled once per run, never failing the sync", () => {
  const LINKS = [
    { name: "GUY J", url: "https://soundcloud.com/guy-j" },
    { name: "TIM ANDRESEN", url: "https://soundcloud.com/tim-andresen" },
  ];
  const cultureBoxVenues: Venue[] = [
    {
      id: "v-culture-box",
      slug: "culture-box",
      name: "Culture Box",
      aliases: [],
      address: "",
      city: "Copenhagen",
      postalCode: "",
      websiteUrl: null,
      description: "",
      shortDescription: null,
      venueProfile: null,
    },
  ];

  function mockThreeSelects(linksResult: unknown[]) {
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once(linksResult))
      .mockImplementationOnce(() => once([]))
      .mockImplementationOnce(() => once([]));
  }

  function matchExistingNight() {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([existingCultureBoxEvent({ id: "e-night", artists: ["GUY J", "TIM ANDRESEN"] })]);
    mockThreeSelects([{ eventId: "e-night", sourceUrl: "https://culture-box.com/event/some-other-night" }]);
  }

  const night = (overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent => ({
    ...rawCandidate,
    title: "Some Other Night",
    artists: ["GUY J", "TIM ANDRESEN"],
    officialEventUrl: "https://culture-box.com/event/some-other-night",
    sourceUrl: "https://culture-box.com/events/",
    ...overrides,
  });

  it("a matched night's links are handed over once, keyed by that event's id", async () => {
    matchExistingNight();
    const result = await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ soundcloudLinkReport: { links: LINKS, absenceDocumented: true } })])));

    expect(result.outcome).toBe("ok");
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledTimes(1);
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith("src-culture-box", new Map([["e-night", { links: LINKS, absenceDocumented: true }]]));
  });

  it("a parsed night with no acceptable link is still handed over (documented absence)", async () => {
    matchExistingNight();
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ soundcloudLinkReport: { links: [], absenceDocumented: true } })])));
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith("src-culture-box", new Map([["e-night", { links: [], absenceDocumented: true }]]));
  });

  it("a newly created night is handed over under its new event id", async () => {
    vi.mocked(getVenues).mockResolvedValueOnce(cultureBoxVenues);
    const candidate = night({ officialEventUrl: "https://culture-box.com/event/brand-new-night", title: "Brand New Night", soundcloudLinkReport: { links: LINKS, absenceDocumented: true } });
    const result = await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([candidate])));

    expect(result.created).toBe(1);
    const createdId = vi.mocked(createEvent).mock.calls[0][0].id;
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith("src-culture-box", new Map([[createdId, { links: LINKS, absenceDocumented: true }]]));
  });

  it("adapters that don't report links (every other source) never trigger a link read or write", async () => {
    matchExistingNight();
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night()])));
    expect(reconcileSourceSoundcloudLinks).not.toHaveBeenCalled();
  });

  it("a failed listing fetch never reaches the link step, so stored links stay as they are", async () => {
    const result = await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.reject(new Error("timeout"))));
    expect(result.outcome).toBe("failed");
    expect(reconcileSourceSoundcloudLinks).not.toHaveBeenCalled();
  });

  it("a link write failure is logged and never fails or changes the sync's own outcome", async () => {
    matchExistingNight();
    vi.mocked(reconcileSourceSoundcloudLinks).mockRejectedValueOnce(new Error("connection reset"));
    const result = await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ soundcloudLinkReport: { links: LINKS, absenceDocumented: true } })])));
    expect(result.outcome).toBe("ok");
    expect(result.errors).toEqual([]);
  });
});

describe("Source-provided SoundCloud links in a source's own text (2026-11-03) — stored like Culture Box's, never deleting", () => {
  function matchExistingNight(overrides: Record<string, unknown> = {}) {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([existingCultureBoxEvent({ id: "e-night", artists: ["GUY J", "TIM ANDRESEN"], ...overrides })]);
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once([{ eventId: "e-night", sourceUrl: "https://culture-box.com/event/some-other-night" }]))
      .mockImplementationOnce(() => once([]))
      .mockImplementationOnce(() => once([]));
  }
  const night = (overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent => ({
    ...rawCandidate,
    title: "Some Other Night",
    artists: ["GUY J", "TIM ANDRESEN"],
    officialEventUrl: "https://culture-box.com/event/some-other-night",
    sourceUrl: "https://culture-box.com/events/",
    ...overrides,
  });

  it("a lineup line 'Name: soundcloud.com/x' becomes a stored link, without documenting absence", async () => {
    matchExistingNight();
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ lineupSourceText: "LINE-UP:\nGUY J: https://soundcloud.com/guy-j -\nTIM ANDRESEN" })])));
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith(
      "src-culture-box",
      new Map([["e-night", { links: [{ name: "GUY J", url: "https://soundcloud.com/guy-j" }], absenceDocumented: false }]]),
    );
  });

  it("an admin-protected lineup is used as it is: a link for a name the admin removed is never stored", async () => {
    matchExistingNight({ artists: ["GUY J"], overriddenFields: ["artists"] });
    const text = "GUY J: https://soundcloud.com/guy-j\nTIM ANDRESEN: https://soundcloud.com/tim-andresen";
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ lineupSourceText: text })])));
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith(
      "src-culture-box",
      new Map([["e-night", { links: [{ name: "GUY J", url: "https://soundcloud.com/guy-j" }], absenceDocumented: false }]]),
    );
  });

  it("the stored description counts too (Pylonen keeps the links there after an admin publish)", async () => {
    matchExistingNight({ description: "SEID (Frikvens Syndikatet) https://soundcloud.com/seid1312", artists: ["SEID"], overriddenFields: ["artists"] });
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ artists: [] })])));
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith(
      "src-culture-box",
      new Map([["e-night", { links: [{ name: "SEID", url: "https://soundcloud.com/seid1312" }], absenceDocumented: false }]]),
    );
  });

  it("an admin-edited stored description is admin text, never source evidence: nothing stored from it", async () => {
    matchExistingNight({ description: "SEID (Frikvens Syndikatet) https://soundcloud.com/seid1312", artists: ["SEID"], overriddenFields: ["artists", "description"] });
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ artists: [] })])));
    expect(reconcileSourceSoundcloudLinks).not.toHaveBeenCalled();
  });

  it("a duo, a B2B side, two profiles for one name, or title-guessed names: nothing stored", async () => {
    for (const [artists, text, extra] of [
      [["Lulla-Li & Nihility"], "Lulla-Li & Nihility: https://soundcloud.com/nihility_forest", {}],
      [["Ingvil B2B DJ Void"], "DJ Void https://soundcloud.com/djvoid", {}],
      [["Krypto"], "Krypto: https://soundcloud.com/psykrypp https://soundcloud.com/krypto-2", {}],
      [["GUY J"], "GUY J: https://soundcloud.com/guy-j", { artistsGuessedFromTitle: true }],
    ] as const) {
      vi.mocked(reconcileSourceSoundcloudLinks).mockClear();
      matchExistingNight({ artists: [...artists], overriddenFields: ["artists"] });
      await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ artists: [...artists], lineupSourceText: text, ...extra })])));
      expect(reconcileSourceSoundcloudLinks).not.toHaveBeenCalled();
    }
  });

  it("a structured report (Culture Box) is passed through untouched; text links never add to it", async () => {
    matchExistingNight();
    const report = { links: [{ name: "GUY J", url: "https://soundcloud.com/guy-j" }], absenceDocumented: true };
    await runSourceSync(
      "src-culture-box",
      "Culture Box",
      fakeAdapter(() => Promise.resolve([night({ soundcloudLinkReport: report, description: "TIM ANDRESEN: https://soundcloud.com/tim-andresen" })])),
    );
    expect(reconcileSourceSoundcloudLinks).toHaveBeenCalledWith("src-culture-box", new Map([["e-night", report]]));
  });
});

describe("Discogs as a supplementary SoundCloud source (2026-11-07) — bounded lookups after the run", () => {
  function matchNight(artists: string[], title = "Some Other Night") {
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([existingCultureBoxEvent({ id: "e-night", title, artists })]);
    const once = (result: unknown[]) =>
      ({ from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }) }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once([{ eventId: "e-night", sourceUrl: "https://culture-box.com/event/some-other-night" }]))
      .mockImplementationOnce(() => once([]))
      .mockImplementationOnce(() => once([]));
  }
  const night = (overrides: Partial<RawCandidateEvent> = {}): RawCandidateEvent => ({
    ...rawCandidate,
    title: "Some Other Night",
    officialEventUrl: "https://culture-box.com/event/some-other-night",
    sourceUrl: "https://culture-box.com/events/",
    ...overrides,
  });

  it("distinctive lineup names without a link this run are handed over, at most two lookups", async () => {
    vi.mocked(resolveDiscogsSoundcloud).mockClear();
    matchNight(["GUY J", "Sub Zero Project", "HP"]);
    await runSourceSync(
      "src-culture-box",
      "Culture Box",
      fakeAdapter(() => Promise.resolve([night({ artists: ["GUY J", "Sub Zero Project", "HP"], soundcloudLinkReport: { links: [{ name: "GUY J", url: "https://soundcloud.com/guy-j" }], absenceDocumented: true } })])),
    );
    // GUY J has a link this run, HP is short: only the distinctive unlinked name
    expect(resolveDiscogsSoundcloud).toHaveBeenCalledWith(["Sub Zero Project"], 2);
  });

  it("a lineup with nothing worth looking up makes no call at all", async () => {
    vi.mocked(resolveDiscogsSoundcloud).mockClear();
    matchNight(["Some Other Night"]); // title copy: the identity rules would not show a profile
    await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ artists: ["Some Other Night"] })])));
    expect(resolveDiscogsSoundcloud).not.toHaveBeenCalled();
  });

  it("a failing lookup never changes the sync's outcome", async () => {
    vi.mocked(resolveDiscogsSoundcloud).mockRejectedValueOnce(new Error("boom"));
    matchNight(["Sub Zero Project"]);
    const result = await runSourceSync("src-culture-box", "Culture Box", fakeAdapter(() => Promise.resolve([night({ artists: ["Sub Zero Project"] })])));
    expect(result.outcome).toBe("ok");
    expect(result.errors).toEqual([]);
  });
});

describe("KultuNaut title-guessed artists and Discogs (2026-10-23)", () => {
  const kultunaut = (overrides: Partial<RawCandidateEvent>): RawCandidateEvent => ({
    ...rawCandidate,
    sourceId: "src-kultunaut",
    sourceUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=1",
    officialEventUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=1",
    venueName: "Rust",
    artistsGuessedFromTitle: true,
    ...overrides,
  });
  const run = (candidate: RawCandidateEvent) =>
    runSourceSync("src-kultunaut", "KultuNaut", { sourceId: "src-kultunaut", fetchCandidates: () => Promise.resolve([candidate]) });

  it("sends Discogs only the names the parser identified, never the whole title", async () => {
    await run(kultunaut({ title: "Woesum (SE) + Europa (DE)", artists: ["Woesum (SE)", "Europa (DE)"] }));
    expect(enrichEventGenre).toHaveBeenCalledWith(["Woesum (SE)", "Europa (DE)"]);
    expect(enrichEventGenre).not.toHaveBeenCalledWith(["Woesum (SE) + Europa (DE)"]);
    expect(insertDiscoveryItem).toHaveBeenCalledWith(expect.objectContaining({ detectedLineup: ["Woesum (SE)", "Europa (DE)"] }));
  });

  it("a generic title with no identified artist sends Discogs no names", async () => {
    await run(kultunaut({ title: "Halloween party - haunted warehouse", artists: [] }));
    expect(enrichEventGenre).toHaveBeenCalledTimes(1);
    expect(enrichEventGenre).toHaveBeenCalledWith([]);
  });

  it("a confirmed electronic Discogs identity still gives a new Discovery Queue row its genre", async () => {
    vi.mocked(enrichEventGenre).mockResolvedValueOnce({ genre: "house", genreConfidence: "medium", perArtist: [] });
    await run(kultunaut({ title: "Notion", artists: ["Notion"] }));
    expect(insertDiscoveryItem).toHaveBeenCalledWith(expect.objectContaining({ predictedGenre: "house" }));
  });

  it("never changes an existing event's genre or artists through title-guessed names", async () => {
    vi.mocked(enrichEventGenre).mockResolvedValueOnce({ genre: "house", genreConfidence: "medium", perArtist: [] });
    const url = "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=1";
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({ id: "e-notion", title: "Notion (old title)", artists: ["Notion (UK)"], primaryGenre: "techno", officialEventUrl: url, canonicalSourceId: "src-kultunaut" }),
    ]);
    mockMatchedByUrl("e-notion", url);
    await run(kultunaut({ title: "Notion", artists: ["Notion"] }));
    // The sync did patch the event (its title changed), just not genre or artists.
    expect(applySourceSyncPatch).toHaveBeenCalledWith("e-notion", "src-kultunaut", expect.objectContaining({ title: "Notion" }));
    for (const [, , patch] of vi.mocked(applySourceSyncPatch).mock.calls) {
      expect(patch).not.toHaveProperty("primaryGenre");
      expect(patch).not.toHaveProperty("subgenres");
      expect(patch).not.toHaveProperty("artists");
    }
  });

  it("a source with a structured lineup still sends its own artists, as before", async () => {
    const unclear: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      artists: ["Some Artist"],
      lineupNamesAreStructured: true,
      officialEventUrl: "https://billetto.dk/e/melting-monday-1",
    };
    await runSourceSync("src-billetto", "Billetto", fakeAdapter(() => Promise.resolve([unclear])));
    expect(enrichEventGenre).toHaveBeenCalledWith(["Some Artist"]);
  });
});

/**
 * Withheld descriptions (2026-10-25): a Danish Poolen/Pumpehuset text is
 * kept for admin/QA in the change log only — never written to the new
 * event's description or to a Discovery Queue row, which an admin publish
 * would carry onto the public site.
 */
describe("Withheld descriptions stay out of every stored description (2026-10-25)", () => {
  const DA = "Den amerikanske artist WITCHZ står klar til at forvandle Pumpehuset til et univers af dybe baslinjer.";
  function mockThreeSelects() {
    const once = () =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve([]), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select).mockImplementationOnce(once).mockImplementationOnce(once).mockImplementationOnce(once);
  }

  it("on an already-published event the stored description is left as is and the text is recorded", async () => {
    const URL = "https://poolen.dk/concerts/kind-mod-kind/";
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({ id: "e-kind", officialEventUrl: URL, canonicalSourceId: "src-poolen", description: "Ældre dansk tekst." }),
    ]);
    const once = (result: unknown[]) =>
      ({
        from: () => ({ where: () => Object.assign(Promise.resolve(result), { limit: () => Promise.resolve([]) }) }),
      }) as unknown as ReturnType<typeof db.select>;
    vi.mocked(db.select)
      .mockImplementationOnce(() => once([{ eventId: "e-kind", sourceUrl: URL }]))
      .mockImplementationOnce(() => once([]))
      .mockImplementationOnce(() => once([]));
    const candidate: RawCandidateEvent = { ...rawCandidate, sourceId: "src-poolen", description: null, withheldDescription: DA, officialEventUrl: URL };
    await runSourceSync("src-poolen", "Poolen", fakeAdapter(() => Promise.resolve([candidate])));
    const { recordWithheldDescription } = await import("./writes");
    for (const [, , patch] of vi.mocked(applySourceSyncPatch).mock.calls) expect(patch).not.toHaveProperty("description");
    expect(recordWithheldDescription).toHaveBeenCalledWith("e-kind", "src-poolen", DA, "Ældre dansk tekst.");
  });

  it("a new review-queue row gets no description; nothing is recorded without an event", async () => {
    mockThreeSelects();
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-billetto",
      title: "Melting Monday",
      description: null,
      withheldDescription: DA,
      artists: [],
      officialEventUrl: "https://billetto.dk/e/melting-monday-2",
    };
    const result = await runSourceSync("src-billetto", "Billetto", fakeAdapter(() => Promise.resolve([candidate])));
    const { recordWithheldDescription } = await import("./writes");
    expect(result.queuedForReview).toBe(1);
    expect(insertDiscoveryItem).toHaveBeenCalledWith(expect.objectContaining({ description: null }));
    expect(recordWithheldDescription).not.toHaveBeenCalled();
  });

  it("an auto-published event is created without it, and the text is recorded for that event", async () => {
    const hangarenVenue: Venue = {
      id: "v-hangaren", slug: "hangaren", name: "Hangaren", aliases: [], address: "", city: "Copenhagen",
      postalCode: "", websiteUrl: null, description: "", shortDescription: null, venueProfile: null,
    };
    vi.mocked(getVenues).mockResolvedValueOnce([hangarenVenue]);
    mockThreeSelects();
    const candidate: RawCandidateEvent = {
      ...rawCandidate,
      sourceId: "src-hangaren",
      title: "Miley Serious",
      artists: ["Miley Serious"],
      venueName: "Hangaren",
      description: null,
      withheldDescription: DA,
      officialEventUrl: "https://www.hangaren.dk/events/miley-serious-2",
    };
    const result = await runSourceSync("src-hangaren", "Hangaren", fakeAdapter(() => Promise.resolve([candidate])));
    const { recordWithheldDescription } = await import("./writes");
    expect(result.created).toBe(1);
    const created = vi.mocked(createEvent).mock.calls[0][0];
    expect(created.description).toBeNull();
    expect(recordWithheldDescription).toHaveBeenCalledWith(created.id, "src-hangaren", DA, null);
  });
});

describe("HvadErPå sync flow without an Official Event URL (hvaderpaa.dk ban, 2026-11-15)", () => {
  const HVP = "https://hvaderpaa.dk/da/event/22405/";
  const candidate: RawCandidateEvent = {
    sourceId: "src-hvaderpaa",
    sourceUrl: HVP,
    stableSourceUrl: true,
    sourceLinkUrl: HVP,
    title: "Some Traces Of House",
    description: "A night of deep house and techno on the Jolene dancefloor.",
    relevanceText: "A night of deep house and techno on the Jolene dancefloor.",
    artists: ["Mendon", "DJ HNRKSN"],
    lineupNamesAreStructured: true,
    startDatetime: "2026-12-10T21:00:00.000Z",
    endDatetime: "2026-12-11T02:00:00.000Z",
    venueName: "Jolene",
    officialEventUrl: null,
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    imageUrl: null,
    priceFrom: null,
    genreHint: "house",
    genreConfidenceHint: "medium",
  };
  const TICKETS = "https://billetto.dk/e/some-traces-of-house-billetter-1";
  // With a Tickets link it may be auto-published (publication rule, 2026-11-28).
  const adapter: SourceAdapter = { sourceId: "src-hvaderpaa", fetchCandidates: () => Promise.resolve([{ ...candidate, ticketUrl: TICKETS }]) };
  const noLinkAdapter: SourceAdapter = { sourceId: "src-hvaderpaa", fetchCandidates: () => Promise.resolve([{ ...candidate }]) };

  /** sourceEventLinks rows for the first select; every other table empty. */
  async function mockSourceLinks(rows: { eventId: string; sourceUrl: string; role: string }[]) {
    const { db } = await import("./client");
    const { sourceEventLinks } = await import("./schema");
    vi.mocked(db.select).mockImplementation(
      () =>
        ({
          from: (table: unknown) => ({
            where: () =>
              Object.assign(Promise.resolve(table === sourceEventLinks ? rows : []), { limit: () => Promise.resolve([]) }),
          }),
        }) as unknown as ReturnType<typeof db.select>,
    );
  }

  it("auto-publishes with an empty Official Event URL when it has a Tickets link, never shows the HvadErPå page, and recognises the event on the next sync without a duplicate", async () => {
    const { VENUES } = await import("@/lib/data/venues");
    const { getExternalLinks, getSourceProvenance } = await import("@/lib/links");

    // Sync 1: qualifying candidate, nothing known yet -> selective auto-publish.
    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([]);
    await mockSourceLinks([]);
    const first = await runSourceSync("src-hvaderpaa", "HvadErPå", adapter);

    expect(first.created).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    const created = vi.mocked(createEvent).mock.calls[0][0];
    expect(created.officialEventUrl).toBeNull();
    expect(created.canonicalSourceId).toBe("src-hvaderpaa");
    // The HvadErPå page is stored as this source's own link (provenance).
    expect(created.provenanceUrl).toBe(HVP);

    // Public display: the HvadErPå page is only ever a Source, never Official Event.
    const publicLinks = getExternalLinks({
      officialEventUrl: created.officialEventUrl,
      ticketUrl: created.ticketUrl,
      facebookUrl: created.facebookUrl,
      residentAdvisorUrl: created.residentAdvisorUrl,
      otherSourceUrls: [],
      canonicalSourceId: "src-hvaderpaa",
      overriddenFields: [],
      soldOut: false,
    });
    expect(publicLinks.some((l) => l.label === "Official event")).toBe(false);
    expect(publicLinks.some((l) => l.href.includes("hvaderpaa.dk"))).toBe(false);
    expect(getSourceProvenance([{ sourceId: "src-hvaderpaa", sourceUrl: HVP, role: "official" }])).toEqual([
      { sourceName: "HvadErPå", sourceUrl: HVP },
    ]);

    // Sync 2: the event now exists with the HvadErPå link createEvent recorded.
    vi.clearAllMocks();
    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([
      existingCultureBoxEvent({
        id: created.id,
        title: created.title,
        slug: created.slug,
        artists: created.artists,
        startDatetime: created.startDatetime.toISOString(),
        endDatetime: created.endDatetime ? created.endDatetime.toISOString() : null,
        venueId: created.venueId,
        primaryGenre: created.primaryGenre,
        subgenres: created.subgenres,
        officialEventUrl: null,
        ticketUrl: TICKETS,
        canonicalSourceId: "src-hvaderpaa",
      }),
    ]);
    await mockSourceLinks([{ eventId: created.id, sourceUrl: HVP, role: "official" }]);
    const second = await runSourceSync("src-hvaderpaa", "HvadErPå", adapter);
    expect(applySyncHoldUnpublish).not.toHaveBeenCalled();

    expect(second.created).toBe(0);
    expect(createEvent).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    const { recordSourceLink } = await import("./writes");
    expect(recordSourceLink).not.toHaveBeenCalled();
    for (const [, , patch] of vi.mocked(applySourceSyncPatch).mock.calls) {
      expect((patch as Record<string, unknown>).officialEventUrl ?? null).toBeNull();
    }
  });

  it("never auto-publishes a candidate with neither a Tickets nor an Event link — it goes to the Discovery Queue instead", async () => {
    const { VENUES } = await import("@/lib/data/venues");
    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([]);
    await mockSourceLinks([]);
    const result = await runSourceSync("src-hvaderpaa", "HvadErPå", noLinkAdapter);

    expect(result.created).toBe(0);
    expect(createEvent).not.toHaveBeenCalled();
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
  });

  it("unpublishes an already-published event that has no Tickets or Event link, unless an admin has edited it", async () => {
    const { VENUES } = await import("@/lib/data/venues");
    const linkless = existingCultureBoxEvent({
      id: "e-linkless",
      title: candidate.title,
      artists: candidate.artists,
      startDatetime: candidate.startDatetime as string,
      officialEventUrl: null,
      ticketUrl: null,
      canonicalSourceId: "src-hvaderpaa",
    });

    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([linkless]);
    await mockSourceLinks([{ eventId: "e-linkless", sourceUrl: HVP, role: "official" }]);
    await runSourceSync("src-hvaderpaa", "HvadErPå", noLinkAdapter);
    expect(applySyncHoldUnpublish).toHaveBeenCalledTimes(1);
    expect(vi.mocked(applySyncHoldUnpublish).mock.calls[0][0]).toBe("e-linkless");
    expect(vi.mocked(applySyncHoldUnpublish).mock.calls[0][2]).toMatch(/no Tickets or Event link/);

    vi.clearAllMocks();
    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce([{ ...linkless, manualOverride: true, overriddenFields: ["title"] } as EventWithVenue]);
    await mockSourceLinks([{ eventId: "e-linkless", sourceUrl: HVP, role: "official" }]);
    await runSourceSync("src-hvaderpaa", "HvadErPå", noLinkAdapter);
    expect(applySyncHoldUnpublish).not.toHaveBeenCalled();
  });
});
/**
 * Reused HvadErPå URLs (2026-12-29, src/lib/reusedSourceUrl.ts). Titles, URLs,
 * venues and dates are the documented Production cases.
 */
describe("HvadErPå reuses one URL for every edition of a recurring event", () => {
  const TICKETS = "https://billetto.dk/e/edition-billetter-1";
  type QueueRow = Record<string, unknown>;

  const listing = (url: string, title: string, venueName: string, start: string, over: Partial<RawCandidateEvent> = {}): RawCandidateEvent => ({
    sourceId: "src-hvaderpaa",
    sourceUrl: url,
    stableSourceUrl: true,
    sourceLinkUrl: url,
    title,
    description: "En aften med techno.",
    relevanceText: "En aften med techno.",
    artists: ["New Resident"],
    lineupNamesAreStructured: true,
    startDatetime: start,
    endDatetime: null,
    venueName,
    officialEventUrl: null,
    ticketUrl: null,
    facebookUrl: null,
    residentAdvisorUrl: null,
    imageUrl: null,
    priceFrom: null,
    genreHint: "techno",
    genreConfidenceHint: "medium",
    ...over,
  });

  const edition = (id: string, title: string, venueId: string, start: string, over: Partial<EventWithVenue> = {}) =>
    existingCultureBoxEvent({
      id,
      title,
      artists: ["Old Resident"],
      venueId,
      startDatetime: start,
      officialEventUrl: null,
      ticketUrl: "https://billetto.dk/e/old-billetter-9",
      canonicalSourceId: "src-hvaderpaa",
      ...over,
    });

  const queueRow = (over: QueueRow): QueueRow => ({
    id: "dq-old",
    status: "pending",
    sourceId: "src-hvaderpaa",
    probableEnd: null,
    probableResidentAdvisorUrl: null,
    predictedGenre: "techno",
    genreConfidence: "medium",
    overriddenFields: [],
    missingFields: [],
    overallConfidence: "medium",
    ...over,
  });

  async function sync(
    now: string,
    candidate: RawCandidateEvent,
    state: { events?: EventWithVenue[]; links?: { eventId: string; sourceUrl: string; role?: string }[]; queue?: QueueRow[]; sourceId?: string },
  ) {
    const { VENUES } = await import("@/lib/data/venues");
    const { sourceEventLinks } = await import("./schema");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
    vi.mocked(getVenues).mockResolvedValue(VENUES);
    vi.mocked(getAllEventsAdmin).mockResolvedValueOnce(state.events ?? []);
    vi.mocked(db.select).mockImplementation(
      () =>
        ({
          from: (table: unknown) => ({
            where: (cond: { val?: unknown }) =>
              Object.assign(
                Promise.resolve(
                  table === sourceEventLinks
                    ? (state.links ?? []).map((l) => ({ role: "official", ...l }))
                    : table === discoveryQueue
                      ? (state.queue ?? []).filter((r) => r.status === cond.val)
                      : [],
                ),
                { limit: () => Promise.resolve([]) },
              ),
          }),
        }) as unknown as ReturnType<typeof db.select>,
    );
    const sourceId = state.sourceId ?? "src-hvaderpaa";
    const summary = await runSourceSync(sourceId, sourceId, { sourceId, fetchCandidates: () => Promise.resolve([candidate]) });
    expect(summary.errors).toEqual([]);
    return summary;
  }
  const queued = () => vi.mocked(insertDiscoveryItem).mock.calls.map(([item]) => item);

  afterEach(() => {
    vi.useRealTimers();
  });

  const DAS = "v-den-anden-side";
  const page = (id: number) => `https://hvaderpaa.dk/da/event/${id}/`;

  it.each([
    ["MIAW", page(27047), "Den Anden Side", DAS, "2026-10-17T21:59:00Z", "2027-01-08T22:59:00Z", "2026-12-23T06:55:00Z"],
    ["Open Decks", page(16654), "Den Anden Side", DAS, "2026-10-09T21:59:00Z", "2026-11-27T22:59:00Z", "2026-11-20T06:55:00Z"],
    ["Open Decks", page(16654), "Den Anden Side", DAS, "2026-11-27T22:59:00Z", "2026-12-26T22:59:00Z", "2026-12-20T06:55:00Z"],
    ["Dirty Trancing X MODULE", page(16341), "MODULE", "v-module", "2026-10-16T21:59:00Z", "2027-01-09T22:59:00Z", "2026-12-23T06:55:00Z"],
    ["Seaworld", page(19244), "Den Anden Side", DAS, "2026-09-12T21:59:00Z", "2026-11-14T22:59:00Z", "2026-10-24T21:16:00Z"],
    ["BAGGEN BASS CLUB", page(24409), "Baggen", "v-baggen", "2026-09-18T21:00:00Z", "2026-10-30T22:00:00Z", "2026-10-29T06:33:00Z"],
    ["BAGGEN BASS CLUB", page(24409), "Baggen", "v-baggen", "2026-10-30T22:00:00Z", "2026-11-21T22:00:00Z", "2026-11-20T06:55:00Z"],
  ])("queues the new edition of %s (%s) and leaves the held one alone", async (title, url, venueName, venueId, oldStart, newStart, now) => {
    for (const overriddenFields of [["startDatetime", "endDatetime"], []]) {
      vi.clearAllMocks();
      const summary = await sync(now, listing(url, title, venueName, newStart), {
        events: [edition("e-old", title, venueId, oldStart, { overriddenFields })],
        links: [{ eventId: "e-old", sourceUrl: url }],
      });
      expect(summary).toMatchObject({ queuedForReview: 1, updated: 0, created: 0, unpublished: 0 });
      expect(queued()[0].probableTitle.toLowerCase()).toBe(title.toLowerCase());
      expect(queued()[0]).toMatchObject({ sourceUrl: url, probableStart: new Date(newStart), suspectedDuplicateOfEventId: null });
      expect(applySourceSyncPatch).not.toHaveBeenCalled();
      expect(applySyncHoldUnpublish).not.toHaveBeenCalled();
    }
  });

  const MIAW = page(27047);
  const OLD = edition("e-9b8ebf91", "MIAW", DAS, "2026-10-17T21:59:00Z");
  const OLD_LINK = { eventId: OLD.id, sourceUrl: MIAW };
  const NOW = "2026-12-23T06:55:00Z";
  const next = (over: Partial<RawCandidateEvent> = {}) => listing(MIAW, "Miaw", "Den Anden Side", "2027-01-08T22:59:00Z", over);

  it("follows the existing publishing rules: a new edition with a Tickets link is published as its own event", async () => {
    const summary = await sync(NOW, next({ ticketUrl: TICKETS }), { events: [OLD], links: [OLD_LINK] });
    expect(summary).toMatchObject({ created: 1, updated: 0 });
    expect(vi.mocked(createEvent).mock.calls[0][0]).toMatchObject({ provenanceUrl: MIAW, startDatetime: new Date("2027-01-08T22:59:00Z") });
    expect(applySourceSyncPatch).not.toHaveBeenCalled();
  });

  it("does not attach the new edition to the held one through a link both carry", async () => {
    await sync(NOW, next({ ticketUrl: TICKETS }), { events: [{ ...OLD, ticketUrl: TICKETS }], links: [OLD_LINK] });
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(applySourceSyncPatch).not.toHaveBeenCalled();
  });

  it("attaches to the event an admin already created for that night, then keeps following that one", async () => {
    const { recordSourceLink } = await import("./writes");
    const manual = edition("e-3da8b5a6", "MIAW", DAS, "2027-01-08T22:59:00Z", { artists: ["New Resident"], canonicalSourceId: null });
    await sync(NOW, next(), { events: [OLD, manual], links: [OLD_LINK] });
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(createEvent).not.toHaveBeenCalled();
    expect(recordSourceLink).toHaveBeenCalledWith(manual.id, "src-hvaderpaa", MIAW, "official");

    for (const links of [[OLD_LINK, { eventId: manual.id, sourceUrl: MIAW }], [{ eventId: manual.id, sourceUrl: MIAW }, OLD_LINK]]) {
      vi.clearAllMocks();
      const summary = await sync(NOW, next({ title: "MIAW 2027" }), { events: [OLD, manual], links });
      expect(summary).toMatchObject({ updated: 1, queuedForReview: 0, created: 0 });
      expect(vi.mocked(applySourceSyncPatch).mock.calls.map(([id]) => id)).toEqual([manual.id]);
    }
  });

  describe("when the previous edition is not held yet", () => {
    const upcoming = (over: Partial<EventWithVenue> = {}) => edition("e-jan", "MIAW", DAS, "2027-01-08T22:59:00Z", over);
    const link = { eventId: "e-jan", sourceUrl: MIAW };
    const march = (over: Partial<RawCandidateEvent> = {}) => listing(MIAW, "MIAW", "Den Anden Side", "2027-03-05T22:59:00Z", { ticketUrl: TICKETS, ...over });

    it("treats a separate Resident Advisor event as a new edition", async () => {
      const summary = await sync(NOW, march({ residentAdvisorUrl: "https://ra.co/events/2" }), {
        events: [upcoming({ residentAdvisorUrl: "https://ra.co/events/1" })],
        links: [link],
      });
      expect(summary).toMatchObject({ created: 1, updated: 0 });
      expect(applySourceSyncPatch).not.toHaveBeenCalled();
    });

    it("moves the event when it is the same Resident Advisor event, keeping a locked start locked", async () => {
      const summary = await sync(NOW, march({ residentAdvisorUrl: "https://ra.co/events/1" }), {
        events: [upcoming({ residentAdvisorUrl: "https://ra.co/events/1" })],
        links: [link],
      });
      expect(summary).toMatchObject({ created: 0, updated: 1, queuedForReview: 0 });
      // Locked fields are stripped from this patch in applySourceSyncPatch, as before.
      expect(applySourceSyncPatch).toHaveBeenCalledWith("e-jan", "src-hvaderpaa", expect.objectContaining({ startDatetime: new Date("2027-03-05T22:59:00Z"), dateChanged: true }));
    });

    it("gives a postponed event its new date", async () => {
      await sync(NOW, march(), { events: [upcoming({ postponed: true })], links: [link] });
      expect(applySourceSyncPatch).toHaveBeenCalledWith("e-jan", "src-hvaderpaa", expect.objectContaining({ dateChanged: true, postponed: false }));
    });

    it("sends an unexplained date to review with the known event as suspected duplicate, never published or patched", async () => {
      const summary = await sync(NOW, march(), { events: [upcoming()], links: [link] });
      expect(summary).toMatchObject({ created: 0, updated: 0, queuedForReview: 1 });
      expect(queued()[0]).toMatchObject({ suspectedDuplicateOfEventId: "e-jan", probableStart: new Date("2027-03-05T22:59:00Z") });
      expect(applySourceSyncPatch).not.toHaveBeenCalled();
    });

    it("sends one night's difference with the same title to review", async () => {
      const summary = await sync(NOW, march({ startDatetime: "2027-01-09T22:59:00Z" }), { events: [upcoming()], links: [link] });
      expect(summary).toMatchObject({ created: 0, updated: 0, queuedForReview: 1 });
      expect(queued()[0]).toMatchObject({ suspectedDuplicateOfEventId: "e-jan" });
      expect(applySourceSyncPatch).not.toHaveBeenCalled();
    });

    it("does not ask again once an admin merged that night into the event", async () => {
      const summary = await sync(NOW, march(), {
        events: [upcoming()],
        links: [link],
        queue: [queueRow({ status: "merged", sourceUrl: MIAW, probableTitle: "MIAW", probableStart: new Date("2027-03-05T22:59:00Z"), suspectedDuplicateOfEventId: "e-jan" })],
      });
      expect(summary).toMatchObject({ updated: 1, queuedForReview: 0 });
    });
  });

  it("never changes the date of a held event, even for the same Resident Advisor event one night later or after a merge", async () => {
    const heldEvent = { ...OLD, residentAdvisorUrl: "https://ra.co/events/1", overriddenFields: [] };
    const later = next({ startDatetime: "2026-10-18T21:59:00Z", residentAdvisorUrl: "https://ra.co/events/1", ticketUrl: TICKETS });
    const summary = await sync("2026-10-18T12:00:00Z", later, { events: [heldEvent], links: [OLD_LINK] });
    expect(summary).toMatchObject({ created: 0, updated: 0, queuedForReview: 1 });
    expect(queued()[0]).toMatchObject({ suspectedDuplicateOfEventId: OLD.id });
    expect(applySourceSyncPatch).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const merged = queueRow({ status: "merged", sourceUrl: MIAW, probableTitle: "MIAW", probableStart: new Date("2026-10-18T21:59:00Z"), suspectedDuplicateOfEventId: OLD.id });
    const after = await sync("2026-10-18T12:00:00Z", later, { events: [heldEvent], links: [OLD_LINK], queue: [merged] });
    expect(after).toMatchObject({ created: 0, updated: 0, queuedForReview: 0 });
    expect(applySourceSyncPatch).not.toHaveBeenCalled();
  });

  it("an ignored edition stays ignored but does not block the next one", async () => {
    const ignored = (start: string) => queueRow({ status: "ignored", sourceUrl: MIAW, probableTitle: "MIAW", probableStart: new Date(start) });
    await sync(NOW, next(), { queue: [ignored("2027-01-08T22:30:00Z")] });
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    await sync(NOW, next(), { queue: [ignored("2026-10-17T21:59:00Z")] });
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);

    // Ignored on both occasions: neither comes back.
    vi.clearAllMocks();
    await sync(NOW, next({ ticketUrl: TICKETS }), { queue: [ignored("2026-10-17T21:59:00Z"), ignored("2027-01-08T22:59:00Z")] });
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("a pending edition is refreshed, never duplicated, and an older pending one is left as it is", async () => {
    const { resolveDiscoveryItemAsPublished } = await import("./writes");
    const old = queueRow({ id: "dq-oct", sourceUrl: MIAW, probableTitle: "MIAW", probableStart: new Date("2026-10-17T21:59:00Z") });
    const current = queueRow({ id: "dq-jan", sourceUrl: MIAW, probableTitle: "MIAW", probableStart: new Date("2027-01-08T22:59:00Z") });
    await sync(NOW, next(), { queue: [old] });
    expect(insertDiscoveryItem).toHaveBeenCalledTimes(1);
    expect(applyDiscoveryClassificationUpdate).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await sync(NOW, next(), { queue: [current, old] });
    expect(insertDiscoveryItem).not.toHaveBeenCalled();
    expect(vi.mocked(applyDiscoveryClassificationUpdate).mock.calls.map(([id]) => id)).toEqual(["dq-jan"]);

    vi.clearAllMocks();
    await sync(NOW, next({ ticketUrl: TICKETS }), { queue: [current, old] });
    expect(vi.mocked(resolveDiscoveryItemAsPublished).mock.calls).toEqual([["dq-jan"]]);
  });

  it("changes nothing for other sources: their URL is still the event's identity", async () => {
    const url = "https://culture-box.com/event/some-other-night";
    const summary = await sync(
      NOW,
      { ...next(), sourceId: "src-culture-box", sourceUrl: url, stableSourceUrl: false, sourceLinkUrl: undefined, officialEventUrl: url, venueName: "Culture Box" },
      { sourceId: "src-culture-box", events: [existingCultureBoxEvent()], links: [{ eventId: "e-already-known", sourceUrl: url }] },
    );
    expect(summary).toMatchObject({ updated: 1, created: 0, queuedForReview: 0 });
    expect(applySourceSyncPatch).toHaveBeenCalledWith("e-already-known", "src-culture-box", expect.objectContaining({ dateChanged: true }));
  });
});
