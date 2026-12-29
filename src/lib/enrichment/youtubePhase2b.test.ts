import { describe, expect, it, vi } from "vitest";
import { announcedFormat, chooseEventVideo, headlinersFirst } from "./eventVideoChoice";
import { VERIFIED_ARTIST_CHANNELS } from "./youtubeArtistChannels";
import { cachedVideoMeetsContentRules, checkStructuralEligibility, matchArtistYoutubePreview, rematchFromStoredSearch, reverifiedEntry, searchQueries, type ArtistPreviewCacheEntry } from "./youtubePreviewMatching";
import type { YoutubeSearchItem, YoutubeVideoDetails } from "./youtubeClient";
import { trustedChannelByName } from "./youtubeTrustedChannels";
import { isSharedBilling, performanceTime, selectPreferredVideo, titleFormat } from "./youtubeVideoRanking";

/** PR 2B (2026-12-29). Titles, categories and topics are real unless a comment says otherwise. */

const NOW = new Date("2026-12-29T03:10:00Z");
const ELECTRONIC = ["Electronic_music", "Music"];
const item = (videoId: string, title: string, channelTitle: string, over: Partial<YoutubeSearchItem> = {}): YoutubeSearchItem => ({ videoId, title, channelTitle, channelId: trustedChannelByName(channelTitle)?.id ?? `UC-${channelTitle}`, publishedAt: "2026-01-01T00:00:00Z", description: "", ...over });
const detail = (videoId: string, over: Partial<YoutubeVideoDetails> = {}): YoutubeVideoDetails => ({ videoId, durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10", topics: ELECTRONIC, ...over });
const youtube = (hits: Record<string, YoutubeSearchItem[]>, details: YoutubeVideoDetails[]) => ({
  searchVideos: vi.fn(async (q: string) => hits[q] ?? []),
  getVideoDetails: vi.fn(async (ids: string[]) => details.filter((d) => ids.includes(d.videoId))),
});

describe("search wording", () => {
  it.each<[string, "dj" | "live" | null, string[]]>([
    ["Mona Sage", null, ["DJ Mona Sage set", "Mona Sage"]],
    ["Mona Sage", "dj", ["DJ Mona Sage set", "Mona Sage"]],
    ["Moyka", "live", ["Moyka live set", "Moyka"]],
    ["DJ Spice", null, ["DJ Spice set", "DJ Spice"]],
    ["A b2b B", null, ["A b2b B dj set"]],
  ])("%s (%s)", (name, format, queries) => expect(searchQueries(name, format)).toEqual(queries));

  it("searches a second time only when the first gives nothing usable", async () => {
    const hit = item("v", "Mona Sage DJ Set", "Mona Sage");
    const first = youtube({ "DJ Mona Sage set": [hit] }, [detail("v")]);
    expect((await matchArtistYoutubePreview("Mona Sage", first)).videoId).toBe("v");
    expect(first.searchVideos).toHaveBeenCalledTimes(1);
    const second = youtube({ "Mona Sage": [hit] }, [detail("v")]);
    expect((await matchArtistYoutubePreview("Mona Sage", second)).videoId).toBe("v");
    expect(second.searchVideos.mock.calls.map((c) => c[0])).toEqual(["DJ Mona Sage set", "Mona Sage"]);
  });

  it("\"DJ\" in the search proves nothing about who it is", () => {
    // Real hits for "DJ Masiv" and "DJ Joy".
    expect(checkStructuralEligibility("MASIV", "masiv", item("a", "D'Masiv Party Mix 2025 - Hits Terbaik Full Bass Mode", "DJella Beats")).eligible).toBe(false);
    expect(checkStructuralEligibility("Joy", "joy", item("b", "New Amjad Jomaa - Ahla Sabiyeh DJ JOY- Remix", "DJ Joy")).eligible).toBe(false);
  });
});

describe("a channel with the artist's name needs a music signal", () => {
  const match = async (artist: string, title: string, over: Partial<YoutubeVideoDetails>) => {
    const r = await matchArtistYoutubePreview(artist, youtube({ [searchQueries(artist, null)[0]]: [item("v", title, artist)] }, [detail("v", over)]));
    return r.status;
  };

  it("rejects the two real wrong matches", async () => {
    expect(await match("Jake Mckay", "Jake Mckay Live Stream", { categoryId: "19", topics: ["Action_game", "Role-playing_video_game", "Video_game_culture"] })).toBe("abstain");
    expect(await match("Slumberland", "SLUMBERLAND LIVE @ HAVENHAUS 11/14/2026 (FULL SET)", { categoryId: "22", topics: ["Music", "Rock_music"] })).toBe("abstain");
  });

  it.each<[string, string, string]>([
    ["Holy Priest", "HOLY PRIEST | LIVE | THE BIGGEST HOLY SHIT SHOW | MANNHEIM | 2026", "22"],
    ["Chris Stassy", "CHRIS STASSY @ N:A:M:E: Birmingham 22.08.2026", "22"],
    ["¡HARTY!", "¡HARTY! Home dj session (AMAPIANO)", "24"],
  ])("keeps %s, whatever the category", async (artist, title, categoryId) => expect(await match(artist, title, { categoryId })).toBe("accepted"));

  it("music alone is never enough: the title must still show a performance", async () => {
    expect(await match("Moyka", "Moyka - Already Gone", { categoryId: "10" })).toBe("abstain");
  });

  it("without topics, the music category or a plain DJ set title counts", async () => {
    expect(await match("Artist", "Artist live at Home", { topics: [], categoryId: "10" })).toBe("accepted");
    expect(await match("Artist", "Artist DJ Set, Copenhagen", { topics: [], categoryId: "22" })).toBe("accepted");
    expect(await match("Artist", "Artist live at Home", { topics: [], categoryId: "22" })).toBe("abstain");
  });

  it("an approved third-party channel is not judged by topics", async () => {
    const yt = youtube({ "DJ Selderv set": [item("v", "Selderv @ Radio Panini (26.09.2026)", "Radio Panini")] }, [detail("v", { topics: [], categoryId: "24" })]);
    expect((await matchArtistYoutubePreview("Selderv", yt)).status).toBe("accepted");
  });
});

const entry = (over: Partial<ArtistPreviewCacheEntry> = {}): ArtistPreviewCacheEntry => ({
  artistNameNormalized: "slumberland", provider: "youtube", status: "accepted", matchRule: "A", query: "q", videoId: "v", videoTitle: "SLUMBERLAND LIVE @ HAVENHAUS 11/14/2026 (FULL SET)", channelId: "UC-Slumberland", channelTitle: "Slumberland",
  evidence: {}, manualBlock: false, rejectedVideos: [], matchedAt: NOW, lastVerifiedAt: NOW, expiresAt: new Date("2027-03-01"), ...over,
});

describe("stored matches", () => {
  const rock = detail("v", { title: "SLUMBERLAND LIVE @ HAVENHAUS 11/14/2026 (FULL SET)", channelId: "UC-Slumberland", channelTitle: "Slumberland", categoryId: "22", topics: ["Music", "Rock_music"] });
  it("a refresh drops an own-name match without a music signal, but never a hand-picked one", () => {
    expect(reverifiedEntry(entry(), rock, NOW)).toMatchObject({ status: "abstain", videoId: null, evidence: { reverificationFailedReason: expect.stringMatching(/not electronic music/) } });
    expect(reverifiedEntry(entry({ matchRule: "manual" as never }), rock, NOW)).toMatchObject({ status: "accepted", videoId: "v" });
  });

  it("a solo recording takes over from one with someone else; the current one stays when it is best", async () => {
    const shared = { title: "Two Years of Radio Panini w/ Matriark & DJ Sea View @ Radio Panini (17.01.2026)", channelTitle: "Radio Panini", channelId: trustedChannelByName("Radio Panini")!.id, publishedAt: "2026-01-18T00:00:00Z" };
    const solo = { title: "Matriark @ Drift Radio 05-11-25", channelTitle: "Drift Radio", channelId: trustedChannelByName("Drift Radio")!.id, publishedAt: "2025-11-06T00:00:00Z" }; // date invented
    const yt = { getVideoDetails: async (ids: string[]) => [detail("shared", shared), detail("solo", solo)].filter((d) => ids.includes(d.videoId)) };
    const row = (videoId: string, over = {}) => entry({ artistNameNormalized: "matriark", videoId, videoTitle: "x", evidence: { cleanedName: "Matriark", primaryAttempt: { rejected: [{ videoId: "solo", reason: "r", ...solo }, { videoId: "shared", reason: "r", ...shared }] } }, ...over });
    expect((await rematchFromStoredSearch(row("shared"), yt, NOW))?.videoId).toBe("solo");
    expect((await rematchFromStoredSearch(row("solo", { evidence: {} }), yt, NOW))?.videoId).toBe("solo");
    expect((await rematchFromStoredSearch(row("shared", { rejectedVideos: [{ videoId: "solo", rejectedAt: "x" }] }), yt, NOW))?.videoId).toBe("shared");
    expect(await rematchFromStoredSearch(row("shared", { matchRule: "manual" }), yt, NOW)).toBeNull();
  });
});

describe("verified artist channels", () => {
  const soare = VERIFIED_ARTIST_CHANNELS.find((c) => c.artist === "Stefan Soare")!;
  const title = "Melodic House Stefan Soare Hybrid Set";
  it("count as the artist's own, by channel id and for that artist only", () => {
    expect(checkStructuralEligibility("Stefan Soare", "stefan soare", item("v", title, "Stefan Soare Music", { channelId: soare.channelId }))).toMatchObject({ eligible: true, channelMatch: "own" });
    expect(checkStructuralEligibility("Stefan Soare", "stefan soare", item("v", title, "Stefan Soare Music", { channelId: "UCimpostor" })).eligible).toBe(false);
    expect(checkStructuralEligibility("Someone Else", "someone else", item("v", "Someone Else live set", "Stefan Soare Music", { channelId: soare.channelId })).eligible).toBe(false);
  });
  it("still need a performance in the title", () => {
    expect(checkStructuralEligibility("Stefan Soare", "stefan soare", item("v", "Stefan Soare - Unexpected", "Stefan Soare Music", { channelId: soare.channelId })).eligible).toBe(false);
    expect(cachedVideoMeetsContentRules("Stefan Soare - Unexpected", "Stefan Soare Music", "stefan soare")).toBe(false);
    expect(cachedVideoMeetsContentRules(title, "Stefan Soare Music", "stefan soare")).toBe(true);
  });
  it("name their source", () => {
    for (const c of VERIFIED_ARTIST_CHANNELS) expect(c).toMatchObject({ channelId: expect.stringMatching(/^UC[\w-]{22}$/), verifiedBy: expect.stringMatching(/^https:\/\/|^owner$/) });
  });
});

describe("which of several usable videos", () => {
  it.each<[string, string, boolean]>([
    ["Muskila", "Rishi b2b Muskila @ Radio Panini (30.05.2026)", true],
    ["Fantasm", "DYEN b2b FANTASM @ Verknipt ArenA 2025 | World's biggest 360° rave", true],
    ["Ingvil", "Enter the Void w/ DJ Void & Ingvil @ Radio Panini (09.01.2026)", true],
    ["Matriark", "Two Years of Radio Panini w/ Matriark & DJ Sea View @ Radio Panini (17.01.2026)", true],
    ["Niki & The Dove", "Niki & the Dove -  Full Performance (Live on KEXP)", false],
    ["Bicep", "Bicep | Boiler Room x AVA Festival DJ Set", false],
    ["Johannes Astrup", "Johannes Astrup | HÖR x AIAIAI Copenhagen Pop-up - October 26 / 2023", false],
    ["Kaufmann", "Carbon - Kaufmann | HÖR - October 7 / 2025", false],
    ["A b2b B", "B b2b A | Keep Hush Live", false],
  ])("%s in \"%s\": shared = %s", (artist, title, shared) => expect(isSharedBilling(title, artist)).toBe(shared));

  const day = (t: number | null) => (t === null ? null : new Date(t).toISOString().slice(0, 10));
  it.each<[string, string, string, string]>([
    ["Jake Mckay", "Jake Mckay @ Radio Panini (13.11.2026)", "2026-11-14T08:15:52Z", "2026-11-13"],
    ["Fergus Jones", "Fergus Jones @TheLotRadio 09-05-2026", "2026-09-06T00:00:00Z", "2026-09-05"],
    ["Matrixxman", "Ellen Allien / HÖR - June 8 / 2024", "2024-06-08T18:00:00Z", "2024-06-08"],
    ["Cøkit", "CøkiT |Amsterdam Most wanted Dj Marathon (AMW) x ADE | 23 Oct 2025", "2025-11-03T00:00:00Z", "2025-10-23"],
    ["Orbital", "Orbital - Live at The Limelight NYC 1992 (Full Recording)", "2025-05-23T00:00:00Z", "1992-12-31"],
    ["Hamdi", "Hamdi Live @ Coachella 2026 (Sahara Tent) | Full Set", "2026-04-23T00:00:00Z", "2026-04-23"],
    ["1991", "1991 | Boiler Room", "2020-02-01T00:00:00Z", "2020-02-01"],
  ])("%s: \"%s\" took place %s → %s", (artist, title, publishedAt, expected) => expect(day(performanceTime({ title, publishedAt }, artist))).toBe(expected));

  const v = (title: string, publishedAt: string) => ({ title, publishedAt });
  it("prefers solo, then the announced format, then the latest performance — not the latest upload", () => {
    const shared = v("Artist b2b Other DJ set", "2026-12-01T00:00:00Z");
    const old = v("Artist DJ set 1999", "2026-11-01T00:00:00Z");
    const dj = v("Artist DJ set, Berlin", "2026-05-01T00:00:00Z");
    const live = v("Artist live set, Berlin", "2025-05-01T00:00:00Z");
    expect(selectPreferredVideo([shared, old, dj, live], "Artist", null)).toBe(dj);
    expect(selectPreferredVideo([shared, old, dj, live], "Artist", "live")).toBe(live);
    expect(selectPreferredVideo([shared], "Artist", "live")).toBe(shared);
    expect(selectPreferredVideo([], "Artist", null)).toBeNull();
  });

  it("only reads a format the title states", () => {
    expect(["Artist DJ Set", "Artist (Live)", "Artist - Full Concert", "ARTBAT live at Tomorrowland"].map(titleFormat)).toEqual(["dj", "live", "live", null]);
  });
});

describe("whose video the event shows", () => {
  const usable = (name: string, videoTitle: string, pinned = false) => ({ name, videoTitle, pinned });
  it("the headliner, even if only with someone else; then solo; then lineup order", () => {
    const opener = usable("Opener", "Opener DJ set");
    const top = usable("Top", "Top b2b Stranger");
    expect(chooseEventVideo([opener, top], ["Top"])).toBe(top);
    expect(chooseEventVideo([usable("First", "First b2b Stranger"), opener], [])).toBe(opener);
    expect(chooseEventVideo([opener, usable("Second", "Second DJ set")], [])).toBe(opener);
    expect(chooseEventVideo([], ["Top"])).toBeNull();
  });
  it("a B2B headliner: the pair, then a solo of either", () => {
    const pair = usable("A b2b B", "A b2b B live");
    const a = usable("A", "A b2b Stranger");
    const b = usable("B", "B DJ set");
    expect(chooseEventVideo([pair, a, b, usable("C", "C DJ set")], ["A b2b B"])).toBe(pair);
    expect(chooseEventVideo([a, b, usable("C", "C DJ set")], ["A b2b B"])).toBe(b);
  });
  it("a hand-pinned video stays", () => {
    const pin = usable("Opener", "Opener | REX", true);
    expect(chooseEventVideo([pin, usable("Top", "Top DJ set")], ["Top"])).toBe(pin);
  });
  it("is searched in the same order", () => expect(headlinersFirst(["O", "A b2b B", "A", "B"], ["A b2b B"])).toEqual(["A b2b B", "A", "B", "O"]));
});

describe("announced format", () => {
  const event = (over: object = {}) => ({ title: "Friday", description: null as string | null, artists: ["Kollektiv Turmstrasse", "Baime"], ...over });
  it.each<[object, string | null]>([
    [{ title: "Kollektiv Turmstrasse (live)" }, "live"],
    [{ artists: ["Kollektiv Turmstrasse [LIVE]", "Baime"] }, "live"],
    [{ description: "Kollektiv Turmstrasse live set all night" }, "live"],
    [{ description: "Expect a Kollektiv Turmstrasse DJ set" }, "dj"],
    [{ description: "See Kollektiv Turmstrasse live at Culture Box" }, null], // how any gig is described
    [{}, null],
    [{ artists: ["Kollektiv Turmstrasse"], description: "Koncert med Kollektiv Turmstrasse" }, "live"],
  ])("%j → %s", (over, expected) => expect(announcedFormat("Kollektiv Turmstrasse", event(over))).toBe(expected));
});
