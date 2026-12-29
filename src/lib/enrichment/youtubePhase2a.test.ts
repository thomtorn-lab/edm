import { describe, expect, it, vi } from "vitest";
import { previewLookupNames, splitB2bPair } from "./b2bPair";
import {
  cachedVideoMeetsContentRules,
  checkStructuralEligibility,
  matchArtistYoutubePreview,
  nonPerformanceTitleTerm,
  rematchFromStoredSearch,
  RULES_VERSION,
  type ArtistPreviewCacheEntry,
} from "./youtubePreviewMatching";
import type { YoutubeSearchItem, YoutubeVideoDetails } from "./youtubeClient";
import { TRUSTED_CHANNEL_LIST, trustedChannelByName } from "./youtubeTrustedChannels";

/** PR 2A (2026-12-28). Titles are real upload titles from the channels unless a comment says otherwise. */

const NOW = new Date("2026-12-28T03:10:00Z");
const idOf = (channel: string) => trustedChannelByName(channel)?.id ?? "UCsomeone-else";
const check = (artist: string, channelTitle: string, title: string, channelId = idOf(channelTitle)) =>
  checkStructuralEligibility(artist, artist.toLowerCase(), { videoId: "v", title, channelTitle, channelId, publishedAt: "", description: "" });

describe("approved channels", () => {
  it("every channel has a unique id and name", () => {
    expect(new Set(TRUSTED_CHANNEL_LIST.map((c) => c.id)).size).toBe(22);
    expect(new Set(TRUSTED_CHANNEL_LIST.map((c) => c.name)).size).toBe(22);
    for (const c of TRUSTED_CHANNEL_LIST) expect(c.id).toMatch(/^UC[\w-]{22}$/);
  });

  it.each([
    ["ÜBERKIKZ", "Boiler Room", "ÜBERKIKZ | Boiler Room: Amsterdam"],
    ["Alok", "Tomorrowland", "Alok | Tomorrowland Thailand 2026"],
    ["X CLUB.", "DGTL Festival", "X CLUB. | FULL SET | DGTL AMSTERDAM 2026"],
    ["Elipsa", "UKF On Air", "Elipsa - UKF Invites at Colour Factory, London"],
    ["POVOA", "HÖR BERLIN", "POVOA | HÖR - December 18 / 2026"],
    ["Matrixxman", "HÖR BERLIN", "Ellen Allien B2B Matrixxman / August 27 / 8pm-10pm"],
    ["Monolink", "Cercle", "Monolink live at Cercle Odyssey, Paris, France"],
    ["Arthi", "Mixmag", "Arthi | Mixmag Lab London"],
    ["RAGA", "Keep Hush", "RAGA | Utrecht, the Netherlands | Keep Hush Live x Don't Mind The Gap"],
    ["Four Tet", "DJ Mag", "Four Tet Full Set at Kappa FuturFestival 2026"],
    ["Max Styler", "DJ Mag", "Max Styler House & Techno DJ Set Live From DJ Mag HQ"],
    ["Faster Horses", "DJ Mag", "Faster Horses House, Techno & UKG DJ Set Live from DJ Mag HQ"],
    ["Hot Since 82", "DJ Mag", "Hot Since 82 Sunset DJ Set Live From The Loft, Amsterdam 2026"],
    ["Polygonia", "Beatport", "Polygonia DJ Set – The Block x The Bridge 2026 | Junction 2 | @beatport Live"],
    ["HoneyLuv", "Defected Records", "Live from Defected Croatia | HoneyLuv | Deep House Mix"],
    ["Grace Cummings", "KEXP", "Grace Cummings - Full Performance (Live on KEXP)"],
    ["Obscura", "ARTE Concert", "Obscura, live at Hellfest Open Air 2026 – ARTE Concert"],
    ["Aphøtic", "VERKNIPT", "Aphøtic @ Verknipt Festival 2026 - Day 2"],
    ["DJ SEXSTASY", "Gotec Club", "DJ SEXSTASY I Main Floor - Gotec Club | 2H groove set"],
    ["KRUELTY", "Fury Hard Techno Festival", "KRUELTY @ FURY FESTIVAL (24/04/26)"],
    ["Bicep", "Electric Castle", "Bicep, LIVE @ Electric Castle 2025"],
    ["Jax Jones", "Electric Castle", "Jax Jones at Electric Castle 2026"],
    ["Om Unit", "Kiosk Radio", "Om Unit @ Kiosk Radio 19.12.2026"],
    ["Satoshi Tomiie", "The Lot Radio", "Satoshi Tomiie @TheLotRadio 12-23-2026"],
    ["Kasper Marott", "Drift Radio", "Kasper Marott @ Drift Radio 10-12-26"],
    ["Rosa Maluna", "Radio Panini", "Rosa Maluna @ Radio Panini (28.11.2026)"],
    ["Someone", "Rinse FM", "Someone DJ Set | Live from Rinse FM"], // invented: none of Rinse's latest 50 titles says so
  ])("%s on %s is accepted when the title shows a performance", (artist, channel, title) => {
    expect(check(artist, channel, title)).toMatchObject({ eligible: true, channelMatch: "trusted" });
    expect(cachedVideoMeetsContentRules(title, channel, artist.toLowerCase())).toBe(true);
  });

  // The channel alone is never enough: same channels, real id, no performance in the title.
  it.each([
    ["Olive F", "Rinse FM", "Rinse HQ152 | Olive F"],
    ["Bonobo", "Rinse FM", "Mona Yim B2B Bonobo | Rinse FM"],
    ["Polygonia", "Beatport", "Polygonia – Her standout track | #Shorts"],
    ["Merimell", "VERKNIPT", "Merimell - Made For This"],
    ["Antonym", "Gotec Club", "Antonym | GOTEC Club"], // invented
    ["Christmas in Helsinki", "ARTE Concert", "Christmas in Helsinki - ARTE Concert"],
    ["Kiosk Guest", "Kiosk Radio", "Kiosk Guest | Kiosk Radio"], // invented
    ["Bicep", "Mixmag", "Bicep | Mixmag"], // invented
    ["Bicep", "Cercle", "Bicep - Cercle"], // invented
  ])("%s on %s is rejected: %s", (artist, channel, title) => {
    expect(check(artist, channel, title)).toMatchObject({ eligible: false, reason: expect.stringMatching(/does not show a performance/) });
    expect(cachedVideoMeetsContentRules(title, channel, artist.toLowerCase())).toBe(false);
  });

  it("a channel that only shares the name is not approved", () => {
    for (const c of TRUSTED_CHANNEL_LIST) expect(check("Bicep", c.name, "Bicep DJ Set, live at Somewhere 2026", "UCimpostor")).toMatchObject({ eligible: false, reason: expect.stringMatching(/neither the artist's own nor/) });
  });

  it("ordinary words in a radio channel's name never vouch for half a stage name", () => {
    expect(check("Slave", "Kiosk Radio", "Radio Slave @ Kiosk Radio 19.12.2026").eligible).toBe(false);
    expect(check("Marius", "Electric Castle", "Marius Electric LIVE @ Electric Castle 2025").eligible).toBe(false);
  });

  it("the genre words are only skipped right before \"DJ Set\" on DJ Mag", () => {
    expect(check("Max", "DJ Mag", "Max Styler House & Techno DJ Set Live From DJ Mag HQ").eligible).toBe(false);
    expect(check("Dasha", "Boiler Room", "Dasha Techno DJ Set | Boiler Room").eligible).toBe(false);
  });
});

describe("content that is not a filmed performance is rejected everywhere", () => {
  it.each([
    "Artist - Song (Official Video)",
    "Artist - Song (Official Music Video)",
    "Artist - Song (Official Audio) live",
    "Artist - Song [Visualizer]",
    "Artist DJ set (Visualiser)",
    "Artist - Song (Lyrics)",
    "Artist live set (audio only)",
    "Artist live set (static image)",
    "Artist Live 2026 | Official Aftermovie",
    "Artist Live Tour Trailer",
    "Tomorrowland Thailand 2026 | Recap",
    "How I Play: Artist",
    "Defected Radio Show Hosted by Artist live",
    "Artist live interview",
    "Artist Podcast 12 live",
  ])("%s", (title) => {
    expect(nonPerformanceTitleTerm(title, "Artist")).not.toBeNull();
    expect(check("Artist", "Artist", title).eligible).toBe(false);
  });
  it("does not touch real sets", () => {
    for (const t of ["Artist DJ Set | Audiophile Quality", "Seth Troxler - Kappa FuturFestival 2026 (Official Full Set)", "Om Unit @ Kiosk Radio 19.12.2026"]) expect(nonPerformanceTitleTerm(t, "Artist")).toBeNull();
  });
});

describe("B2B pairs", () => {
  it("splits exactly two real names", () => {
    expect(splitB2bPair("Ryan Dank B2B Madura")).toEqual(["Ryan Dank", "Madura"]);
    for (const n of ["Madura", "A b2b B b2b C", "A b2b TBA", "b2b"]) expect(splitB2bPair(n)).toBeNull();
  });

  it("looks up the matchup first, then each artist, and is stable on its own result", () => {
    expect(previewLookupNames(["X", "A b2b B", "B"])).toEqual(["X", "A b2b B", "A", "B"]);
    expect(previewLookupNames(["A", "B", "C"], ["A B2B B", "C"])).toEqual(["A B2B B", "A", "B", "C"]);
    expect(previewLookupNames(["A", "B", "C"], ["A B2B B B2B C"])).toEqual(["A", "B", "C"]);
    expect(previewLookupNames(["A", "B"])).toEqual(["A", "B"]);
    const once = previewLookupNames(["A b2b B", "C"]);
    expect(previewLookupNames(once)).toEqual(once);
  });

  it("accepts only the identical matchup, in either order", () => {
    const pair = (title: string, channel = "Keep Hush") => check("moimar b2b Bucktooth T", channel, title).eligible;
    expect(pair("moimar b2b Bucktooth T | Helsinki, Finland | Keep Hush Live x NOSLEEP")).toBe(true);
    expect(pair("Bucktooth T B2B Moimar | Keep Hush Live")).toBe(true);
    expect(pair("moimar | Keep Hush Live")).toBe(false);
    expect(pair("moimar b2b Someone | Keep Hush Live")).toBe(false);
    expect(pair("moimar b2b Bucktooth T b2b Someone | Keep Hush Live")).toBe(false);
    expect(pair("moimar b2b Bucktooth Tiger | Keep Hush Live")).toBe(false);
    expect(pair("moimar b2b Bucktooth T", "Moimar")).toBe(true); // one of the two uploads it themselves
    expect(pair("moimar b2b Bucktooth T", "Somebody Else")).toBe(false);
    expect(cachedVideoMeetsContentRules("Bucktooth T B2B Moimar | Keep Hush Live", "Keep Hush", "moimar b2b bucktooth t")).toBe(true);
    expect(cachedVideoMeetsContentRules("moimar b2b Bucktooth T", "Moimar", "moimar b2b bucktooth t")).toBe(true);
  });
});

const ok = (videoId: string, title: string, channelTitle: string, over: Partial<YoutubeVideoDetails> = {}): YoutubeVideoDetails => ({
  videoId, title, channelTitle, channelId: idOf(channelTitle), publishedAt: "2025-01-01T00:00:00Z", durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10", ...over,
});
const stored = (videoId: string, title: string, channelTitle: string) => ({ videoId, title, channelTitle, reason: "channel is neither the artist's own nor an allow-listed trusted channel" });
const attempt = (rejected: object[], over: object = {}) => ({ query: "q", rejected, structurallyEligible: [], verified: [], selected: null, rejectedAfterVerification: [], ...over });
const entry = (primary: object, over: Partial<ArtistPreviewCacheEntry> = {}, fallback: object | null = null): ArtistPreviewCacheEntry => ({
  artistNameNormalized: "om unit", provider: "youtube", status: "abstain", matchRule: null, query: "q", videoId: null, videoTitle: null, channelId: null, channelTitle: null,
  evidence: { rawArtistName: "Om Unit", cleanedName: "Om Unit", primaryAttempt: primary, fallbackAttempt: fallback },
  manualBlock: false, rejectedVideos: [], matchedAt: new Date("2026-12-10T03:10:00Z"), lastVerifiedAt: null, expiresAt: new Date("2027-01-09T03:10:00Z"), ...over,
});
const youtube = (...videos: YoutubeVideoDetails[]) => ({ getVideoDetails: vi.fn(async (ids: string[]) => videos.filter((v) => ids.includes(v.videoId))) });
const KIOSK = stored("kiosk", "Om Unit @ Kiosk Radio 19.12.2026", "Kiosk Radio");
const LOT = stored("lot", "Om Unit @TheLotRadio 12-07-2025", "The Lot Radio");

describe("judging a stored search again", () => {
  it("accepts a candidate today's rules allow, asking YouTube only about that candidate", async () => {
    const yt = youtube(ok("kiosk", "Om Unit @ Kiosk Radio 19.12.2026", "Kiosk Radio"));
    const before = entry(attempt([KIOSK, stored("x", "Om Unit - Song (Official Video)", "Kiosk Radio"), stored("y", "Om Unit DJ Set", "A fan")]));
    const next = await rematchFromStoredSearch(before, yt, NOW);
    expect(yt.getVideoDetails.mock.calls).toEqual([[["kiosk"]]]);
    expect(next).toMatchObject({ status: "accepted", matchRule: "A", videoId: "kiosk", channelId: idOf("Kiosk Radio"), lastVerifiedAt: NOW, matchedAt: before.matchedAt });
    expect(next!.evidence).toMatchObject({ rulesVersion: RULES_VERSION, verifiedCategoryId: "10" });
  });

  it("picks the latest performance, whichever of the two searches found it (PR 2B)", async () => {
    const yt = youtube(ok("kiosk", KIOSK.title, "Kiosk Radio", { publishedAt: "2026-12-19T00:00:00Z" }), ok("lot", LOT.title, "The Lot Radio"));
    expect((await rematchFromStoredSearch(entry(attempt([LOT, KIOSK])), yt, NOW))?.videoId).toBe("kiosk");
    expect((await rematchFromStoredSearch(entry(attempt([LOT]), {}, attempt([KIOSK])), yt, NOW))?.videoId).toBe("kiosk");
  });

  it.each<[string, Partial<YoutubeVideoDetails>]>([
    ["an impostor channel with the approved name", { channelId: "UCimpostor" }],
    ["under 20 minutes", { durationSeconds: 1199 }],
    ["not embeddable", { embeddable: false }],
    ["private", { privacyStatus: "private" }],
    ["a sports video", { categoryId: "17" }],
    ["a title that has changed since", { title: "Om Unit interview | Kiosk Radio" }],
  ])("rejects %s", async (_label, over) => {
    expect(await rematchFromStoredSearch(entry(attempt([KIOSK])), youtube(ok("kiosk", KIOSK.title, "Kiosk Radio", over)), NOW)).toBeNull();
  });

  it("never overrides an editor: rejected video, artist block, hand-picked video", async () => {
    const yt = youtube(ok("kiosk", KIOSK.title, "Kiosk Radio"));
    expect(await rematchFromStoredSearch(entry(attempt([KIOSK]), { rejectedVideos: [{ videoId: "kiosk", rejectedAt: "x" }] }), yt, NOW)).toBeNull();
    expect(await rematchFromStoredSearch(entry(attempt([KIOSK]), { manualBlock: true }), yt, NOW)).toBeNull();
    expect(await rematchFromStoredSearch(entry(attempt([KIOSK]), { status: "accepted", matchRule: "manual" as never, videoId: "m" }), yt, NOW)).toBeNull();
    expect(yt.getVideoDetails).not.toHaveBeenCalled();
  });

  it("does not ask again about a candidate that already failed on length, and handles a deleted search record", async () => {
    const yt = youtube();
    const failed = attempt([], { structurallyEligible: [{ ...LOT, channelId: idOf("The Lot Radio") }], rejectedAfterVerification: [{ videoId: "lot", reason: "duration" }] });
    expect(await rematchFromStoredSearch(entry(failed), yt, NOW)).toBeNull();
    expect(await rematchFromStoredSearch(entry({}, { evidence: { searchDataRemovedAt: "x" } }), yt, NOW)).toBeNull();
    expect(yt.getVideoDetails).not.toHaveBeenCalled();
  });

  it("lets a YouTube failure through, so the caller leaves the row alone", async () => {
    await expect(rematchFromStoredSearch(entry(attempt([KIOSK])), { getVideoDetails: () => Promise.reject(new Error("HTTP 503")) }, NOW)).rejects.toThrow("503");
  });

  it("reads records stored with HTML escapes", async () => {
    const e = entry(attempt([stored("o", "Oden &amp; Fatzo - Live Set", "Oden &amp; Fatzo")]), { artistNameNormalized: "oden & fatzo", evidence: { cleanedName: "Oden & Fatzo", primaryAttempt: attempt([stored("o", "Oden &amp; Fatzo - Live Set", "Oden &amp; Fatzo")]) } });
    expect((await rematchFromStoredSearch(e, youtube(ok("o", "Oden & Fatzo - Live Set", "Oden & Fatzo")), NOW))?.videoId).toBe("o");
  });
});

it("a new search records the rules it was judged by", async () => {
  const search = vi.fn(async (): Promise<YoutubeSearchItem[]> => []);
  const r = await matchArtistYoutubePreview("A b2b B", { searchVideos: search, getVideoDetails: async () => [] });
  expect(r).toMatchObject({ status: "abstain", artistNameNormalized: "a b2b b", evidence: { rulesVersion: RULES_VERSION } });
  expect(search.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["A b2b B dj set"]); // its artists are searched next, not the pair again
});
