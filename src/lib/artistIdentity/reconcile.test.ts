import { describe, expect, it } from "vitest";
import { isShortGenericArtistName } from "../enrichment/genreEnrichment";
import { discogsLookupCandidates } from "../soundcloudEvidence/discogsSoundcloud";
import { artistIdentityKey } from "./lineupIdentity";
import { normalizeSoundcloudUrl, reconcileAppearances, type ReconcileAppearance, type ReconcileArtist, type ReconcileInput } from "./reconcile";

const T0 = new Date("2026-11-02T10:00:00Z");
const T1 = new Date("2026-11-02T14:00:00Z");

function run(overrides: Partial<ReconcileInput>) {
  let n = 0;
  return reconcileAppearances({
    events: [],
    artists: [],
    appearances: [],
    soundcloudLinks: [],
    venueKeys: new Set(),
    now: T0,
    newArtistId: () => `art_${++n}`,
    ...overrides,
  });
}

const artist = (o: Partial<ReconcileArtist>): ReconcileArtist => ({ id: "art_x", displayName: "X", nameKey: "x", status: "auto", profileUrl: null, mergedIntoId: null, ...o });

const byKey = (upserts: ReconcileAppearance[], key: string) => upserts.find((u) => u.nameKey === key)!;

describe("reconcileAppearances", () => {
  it("creates an artist per new performer and splits B2B entries", () => {
    const r = run({ events: [{ id: "e1", title: "Night", artists: ["Kasper Bjørke", "KRÆ B2B KIRAKINGKONG", "TBA"] }] });
    expect(r.newArtists.map((a) => a.nameKey).sort()).toEqual(["kasper bjørke", "kirakingkong", "kræ"]);
    expect(byKey(r.upserts, "kasper bjørke")).toMatchObject({ confidence: "high", visibleSince: T0, confirmedAt: T0 });
    expect(byKey(r.upserts, "kirakingkong").confidence).toBe("high");
    expect(byKey(r.upserts, "kræ")).toMatchObject({ confidence: "review", confirmedAt: null }); // short name, nothing documents it yet
    expect(byKey(r.upserts, "tba")).toMatchObject({ confidence: "excluded", artistId: null });
  });

  it("a source profile link makes a short name high and documents it for reuse elsewhere", () => {
    const first = run({
      events: [{ id: "e1", title: "Night", artists: ["NAT", "Other Act"] }],
      soundcloudLinks: [{ eventId: "e1", artistName: "NAT", url: "https://soundcloud.com/Nat-DK" }],
    });
    expect(byKey(first.upserts, "nat")).toMatchObject({ confidence: "high", reason: "source profile link" });

    // Same artist billed elsewhere without a link: reuse the documented identity (G1 #2).
    const second = run({
      events: [{ id: "e2", title: "Other night", artists: ["NAT", "Someone Else"] }],
      artists: first.newArtists,
      appearances: first.upserts,
      soundcloudLinks: [{ eventId: "e1", artistName: "NAT", url: "https://soundcloud.com/nat-dk" }],
    });
    expect(byKey(second.upserts, "nat")).toMatchObject({ confidence: "high", reason: "short_generic: identity documented elsewhere" });
  });

  it("sends conflicting profiles for one name to review (LELE / LeLe)", () => {
    const first = run({
      events: [{ id: "e1", title: "A", artists: ["LELE", "Act One"] }],
      soundcloudLinks: [{ eventId: "e1", artistName: "LELE", url: "https://soundcloud.com/user-442274348" }],
    });
    const second = run({
      events: [{ id: "e2", title: "B", artists: ["LeLe", "Act Two"] }],
      artists: first.newArtists,
      appearances: first.upserts,
      soundcloudLinks: [
        { eventId: "e1", artistName: "LELE", url: "https://soundcloud.com/user-442274348" },
        { eventId: "e2", artistName: "LeLe", url: "https://soundcloud.com/user-339333395" },
      ],
    });
    expect(byKey(second.upserts, "lele")).toMatchObject({ confidence: "review", reason: "source profile differs from the artist's known profile" });
  });

  it("accepts an event title as artist only when documented by another source (G1 #1)", () => {
    const undocumented = run({ events: [{ id: "e1", title: "ERIC PRYDZ", artists: ["ERIC PRYDZ"] }] });
    expect(byKey(undocumented.upserts, "eric prydz")).toMatchObject({ confidence: "review", reason: "title_copy: identity not documented" });

    const prydz = artist({ id: "art_p", displayName: "Eric Prydz", nameKey: "eric prydz", status: "verified" });
    const documented = run({ events: [{ id: "e1", title: "ERIC PRYDZ", artists: ["ERIC PRYDZ"] }], artists: [prydz] });
    expect(byKey(documented.upserts, "eric prydz")).toMatchObject({ confidence: "high", artistId: "art_p" });
  });

  it("never links when several artists share a name", () => {
    const r = run({
      events: [{ id: "e1", title: "Night", artists: ["Nova Sound", "Act"] }],
      artists: [artist({ id: "a1", nameKey: "nova sound", disambiguation: null } as Partial<ReconcileArtist>), artist({ id: "a2", nameKey: "nova sound" })],
    });
    expect(byKey(r.upserts, "nova sound")).toMatchObject({ confidence: "review", artistId: null, reason: "several artists share this name" });
  });

  it("a requested artist links by name only for review, and is verified by a matching source profile", () => {
    const requested = artist({ id: "art_r", displayName: "Small Horse", nameKey: "small horse", status: "requested", profileUrl: "https://soundcloud.com/small-horse" });
    const byName = run({ events: [{ id: "e1", title: "N", artists: ["Small Horse", "Act"] }], artists: [requested] });
    expect(byKey(byName.upserts, "small horse")).toMatchObject({ confidence: "review", artistId: "art_r" });
    expect(byName.verifiedArtistIds).toEqual([]);

    const byProfile = run({
      events: [{ id: "e1", title: "N", artists: ["Small Horse", "Act"] }],
      artists: [{ ...requested }],
      soundcloudLinks: [{ eventId: "e1", artistName: "Small Horse", url: "https://soundcloud.com/Small-Horse" }],
    });
    expect(byKey(byProfile.upserts, "small horse")).toMatchObject({ confidence: "high", artistId: "art_r" });
    expect(byProfile.verifiedArtistIds).toEqual(["art_r"]);
  });

  it("keeps visibleSince and confirmedAt across runs, marks removals, and never resets on return", () => {
    const first = run({ events: [{ id: "e1", title: "N", artists: ["Kasper Bjørke", "Sexy Lazer"] }] });
    const removed = run({ events: [{ id: "e1", title: "N", artists: ["Kasper Bjørke"] }], artists: first.newArtists, appearances: first.upserts, now: T1 });
    expect(byKey(removed.upserts, "sexy lazer")).toMatchObject({ removedAt: T1, visibleSince: T0 });

    const stored = first.upserts.map((u) => (u.nameKey === "sexy lazer" ? { ...u, removedAt: T1 } : u));
    const back = run({ events: [{ id: "e1", title: "N", artists: ["Kasper Bjørke", "Sexy Lazer"] }], artists: first.newArtists, appearances: stored, now: new Date("2026-11-03T00:00:00Z") });
    expect(byKey(back.upserts, "sexy lazer")).toMatchObject({ removedAt: null, visibleSince: T0, confirmedAt: T0 });
    expect(back.newArtists).toEqual([]);
  });

  it("a later confirmation keeps the original visibility time (no historical alert is implied)", () => {
    const first = run({ events: [{ id: "e1", title: "N", artists: ["ENNA", "Act"] }] });
    expect(byKey(first.upserts, "enna")).toMatchObject({ confidence: "review", visibleSince: T0, confirmedAt: null });
    const confirmed = first.upserts.map((u) => (u.nameKey === "enna" ? { ...u, confidence: "confirmed" as const, confirmedAt: T1 } : u));
    const again = run({ events: [{ id: "e1", title: "N", artists: ["ENNA", "Act"] }], artists: first.newArtists, appearances: confirmed, now: new Date("2026-11-04T00:00:00Z") });
    expect(byKey(again.upserts, "enna")).toMatchObject({ confidence: "confirmed", visibleSince: T0, confirmedAt: T1 });
  });

  it("excludes venue names and never splits duo names", () => {
    const r = run({ events: [{ id: "e1", title: "N", artists: ["Culture Box", "Chase & Status"] }], venueKeys: new Set(["culture box"]) });
    expect(byKey(r.upserts, "culture box").confidence).toBe("excluded");
    expect(byKey(r.upserts, "chase & status").confidence).toBe("review");
  });
});

describe("reconcileAppearances — slash-separated lineups (2026-12-20)", () => {
  const ORIGIN_OF_TRANCE = "GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX";
  const ACTS = ["GOALIEN", "JARALUCA", "AUTOFLOW", "BECKMANTRA", "AMØUR", "NOS", "KRYPTONIX"].map((n) => artistIdentityKey(n));

  it("treats a stored whole-lineup entry (Origin of Trance - RAW) as seven individual artists, never one", () => {
    const r = run({ events: [{ id: "e-oot", title: "Origin of Trance - RAW", artists: [ORIGIN_OF_TRANCE] }] });
    expect(r.newArtists.map((a) => a.nameKey).sort()).toEqual([...ACTS].sort());
    expect(r.newArtists.some((a) => a.displayName.includes(" / "))).toBe(false);
    expect(byKey(r.upserts, "kryptonix")).toMatchObject({ lineupEntry: "KRYPTONIX", displayName: "KRYPTONIX", confidence: "high" });
    expect(byKey(r.upserts, "nos").confidence).toBe("review"); // short name: the existing rules still apply to each part
  });

  it("marks the old combined appearance removed and links existing artists (Kallax) instead of duplicating them", () => {
    const combinedKey = artistIdentityKey("Chlär / Fadi Mohem / Kallax / Kameliia / Vera Grace");
    const combinedArtist = artist({ id: "art_combined", displayName: "Chlär / Fadi Mohem / Kallax / Kameliia / Vera Grace", nameKey: combinedKey });
    const kallax = artist({ id: "art_kallax", displayName: "Kallax", nameKey: "kallax" });
    const before: ReconcileAppearance = {
      eventId: "e1", nameKey: combinedKey, artistId: "art_combined", lineupEntry: combinedArtist.displayName, displayName: combinedArtist.displayName,
      confidence: "high", reason: "distinctive name", visibleSince: T0, confirmedAt: T0, removedAt: null,
    };
    const r = run({ events: [{ id: "e1", title: "Night", artists: [combinedArtist.displayName] }], artists: [combinedArtist, kallax], appearances: [before], now: T1 });
    expect(byKey(r.upserts, combinedKey)).toMatchObject({ removedAt: T1, artistId: "art_combined" });
    expect(byKey(r.upserts, "kallax")).toMatchObject({ artistId: "art_kallax", removedAt: null });
    expect(r.newArtists.map((a) => a.nameKey).sort()).toEqual(["Chlär", "Fadi Mohem", "Kameliia", "Vera Grace"].map((n) => artistIdentityKey(n)).sort());
  });

  it("a rejected combined artist is never recreated, even when an admin-locked lineup still holds the combined entry", () => {
    const rejected = artist({ id: "art_combined", displayName: ORIGIN_OF_TRANCE, nameKey: artistIdentityKey(ORIGIN_OF_TRANCE), status: "rejected" });
    const r = run({ events: [{ id: "e-oot", title: "Origin of Trance - RAW", artists: [ORIGIN_OF_TRANCE] }], artists: [rejected] });
    expect(r.upserts.some((u) => u.nameKey.includes("/"))).toBe(false);
    expect(r.newArtists.some((a) => a.displayName.includes(" / "))).toBe(false);
  });

  it("keeps VE/RA whole, still splits B2B inside a part, and leaves admin decisions untouched", () => {
    const confirmed: ReconcileAppearance = {
      eventId: "e1", nameKey: "kryptonix", artistId: "art_k", lineupEntry: "KRYPTONIX", displayName: "KRYPTONIX",
      confidence: "confirmed", reason: "admin confirmed", visibleSince: T0, confirmedAt: T0, removedAt: null,
    };
    const r = run({
      events: [{ id: "e1", title: "Night", artists: ["VE/RA", "Aja Gulris b2b Nayz / KRYPTONIX"] }],
      artists: [artist({ id: "art_k", displayName: "KRYPTONIX", nameKey: "kryptonix" })],
      appearances: [confirmed],
      now: T1,
    });
    expect(byKey(r.upserts, artistIdentityKey("VE/RA")).displayName).toBe("VE/RA");
    expect(byKey(r.upserts, "aja gulris").lineupEntry).toBe("Aja Gulris b2b Nayz");
    expect(byKey(r.upserts, "nayz")).toBeDefined();
    expect(byKey(r.upserts, "kryptonix")).toMatchObject({ confidence: "confirmed", reason: "admin confirmed", artistId: "art_k" });
  });
});

describe("reconcileAppearances — reuse of stored source links and digits in names (2026-12-24)", () => {
  const link = (eventId: string, artistName: string, handle: string) => ({ eventId, artistName, url: `https://soundcloud.com/${handle}` });
  const night = (...artists: string[]) => [{ id: "new", title: "Night", artists: [...artists, "Other Act"] }];

  it("a single source profile from an event without an appearance row documents a short name and a title copy", () => {
    expect(byKey(run({ events: night("NILU"), soundcloudLinks: [link("old", "Nilu", "nilu")] }).upserts, "nilu")).toMatchObject({ confidence: "high", reason: "short_generic: identity documented elsewhere" });
    const title = run({ events: [{ id: "new", title: "Orbital", artists: ["Orbital"] }], soundcloudLinks: [link("old", "Orbital", "orbitalband")] });
    expect(byKey(title.upserts, "orbital")).toMatchObject({ confidence: "high", reason: "title_copy: identity documented elsewhere" });
  });

  it("the same profile linked on several events is one profile", () => {
    const r = run({ events: night("NILU"), soundcloudLinks: [link("o1", "NILU", "Nilu"), link("o2", "Nilu", "nilu")] });
    expect(byKey(r.upserts, "nilu").confidence).toBe("high");
  });

  it("never approves on conflicting past profiles (LELE / LeLe), even for an artist an admin confirmed elsewhere", () => {
    const soundcloudLinks = [link("o1", "LELE", "user-442274348"), link("o2", "LeLe", "user-339333395")];
    const conflict = { confidence: "review", reason: "artist has conflicting profile links" };
    expect(byKey(run({ events: night("lele"), soundcloudLinks }).upserts, "lele")).toMatchObject(conflict);
    const verified = artist({ id: "art_l", displayName: "LELE", nameKey: "lele", status: "verified" });
    expect(byKey(run({ events: night("lele"), artists: [verified], soundcloudLinks }).upserts, "lele")).toMatchObject(conflict);
    const digits = run({ events: night("FA999"), soundcloudLinks: [link("o1", "FA999", "one"), link("o2", "FA999", "two")] });
    expect(byKey(digits.upserts, "fa999")).toMatchObject(conflict);
  });

  it("a link on an appearance the admin rejected never documents the name, but still counts as a conflict", () => {
    const art = artist({ id: "art_n", displayName: "NILU", nameKey: "nilu" });
    const rejected: ReconcileAppearance = {
      eventId: "o1", nameKey: "nilu", artistId: "art_n", lineupEntry: "NILU", displayName: "NILU",
      confidence: "rejected", reason: "admin rejected", visibleSince: T0, confirmedAt: null, removedAt: null,
    };
    const only = run({ events: night("NILU"), artists: [art], appearances: [rejected], soundcloudLinks: [link("o1", "NILU", "wrong")] });
    expect(byKey(only.upserts, "nilu").confidence).toBe("review");
    const both = run({ events: night("NILU"), artists: [art], appearances: [rejected], soundcloudLinks: [link("o1", "NILU", "wrong"), link("o2", "NILU", "right")] });
    expect(byKey(both.upserts, "nilu")).toMatchObject({ confidence: "review", reason: "artist has conflicting profile links" });
  });

  it("a B2B link documents neither side", () => {
    const r = run({ events: night("NAT"), soundcloudLinks: [link("old", "NAT b2b YOON", "natyoon")] });
    expect(byKey(r.upserts, "nat").confidence).toBe("review");
  });

  it("digits count towards the name length; four characters or fewer still need review", () => {
    const r = run({ events: night("CF682", "TR1BU", "Arvy", "B12", "Ea R") });
    expect(byKey(r.upserts, "cf682")).toMatchObject({ confidence: "high", reason: "distinctive name" });
    expect(byKey(r.upserts, "tr1bu").confidence).toBe("high");
    for (const key of ["arvy", "b12", "ea r"]) expect(byKey(r.upserts, key).confidence).toBe("review");
    // An event title stored as the artist is never approved on its shape alone.
    expect(byKey(run({ events: [{ id: "e", title: "CF682", artists: ["CF682"] }] }).upserts, "cf682").confidence).toBe("review");
  });

  it("the shared short-name rule (Discogs, SoundCloud lookups) still counts letters only", () => {
    expect(isShortGenericArtistName("CF682")).toBe(true);
    expect(discogsLookupCandidates([{ title: "Night", artists: ["CF682", "Other Act"] }], new Set())).toEqual(["Other Act"]);
  });
});

describe("normalizeSoundcloudUrl", () => {
  it("normalizes profile URLs and rejects anything else", () => {
    expect(normalizeSoundcloudUrl("https://www.SoundCloud.com/Nat-DK/")).toBe("https://soundcloud.com/nat-dk");
    expect(normalizeSoundcloudUrl("https://soundcloud.com/nat/sets/x")).toBeNull();
    expect(normalizeSoundcloudUrl("https://open.spotify.com/artist/abc")).toBeNull();
    expect(normalizeSoundcloudUrl(null)).toBeNull();
  });
});
