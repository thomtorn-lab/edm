import { trustedChannelByName } from "./youtubeTrustedChannels";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeHtmlEntities, searchVideos, type YoutubeSearchItem, type YoutubeVideoDetails } from "./youtubeClient";
import {
  cachedVideoMeetsContentRules,
  checkStructuralEligibility,
  getOrMatchArtistYoutubePreview,
  matchArtistYoutubePreview,
  nonPerformanceTitleTerm,
  type ArtistPreviewCacheEntry,
} from "./youtubePreviewMatching";

/** Regression tests for the 2026-12-27 matcher changes. Titles are the ones YouTube really returned (as escaped by search.list). */

const NOW = new Date("2026-12-27T12:00:00Z");
const item = (over: Partial<YoutubeSearchItem>): YoutubeSearchItem => ({ videoId: "v", channelId: trustedChannelByName(over.channelTitle ?? "Boiler Room")?.id ?? "c", channelTitle: "Boiler Room", title: "", publishedAt: "2024-01-01T00:00:00Z", description: "", ...over });

function client(items: YoutubeSearchItem[], details: Partial<YoutubeVideoDetails> = {}) {
  const searches: string[] = [];
  return {
    searches,
    searchVideos: async (q: string) => (searches.push(q), items),
    getVideoDetails: async (ids: string[]) => ids.map((videoId) => ({ videoId, durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10", ...details })),
  };
}

function cacheWith(entry: Partial<ArtistPreviewCacheEntry> | null) {
  const full = entry && ({
    artistNameNormalized: "bicep", provider: "youtube", status: "accepted", matchRule: "A", query: "", videoId: "old", videoTitle: "Bicep | Boiler Room London DJ Set",
    channelId: "c", channelTitle: "Boiler Room", evidence: { verifiedCategoryId: "10" }, manualBlock: false, rejectedVideos: [], matchedAt: NOW, lastVerifiedAt: NOW,
    expiresAt: new Date("2027-03-01"), ...entry,
  } as ArtistPreviewCacheEntry);
  const writes: ArtistPreviewCacheEntry[] = [];
  return { writes, get: async () => full, set: async (e: ArtistPreviewCacheEntry) => void writes.push(e) };
}

describe("HTML entities in search results", () => {
  it.each([
    ["Oden &amp; Fatzo Live Set | Boiler Room x FLY Open Air 2022", "Oden & Fatzo Live Set | Boiler Room x FLY Open Air 2022"],
    ["Sama&#39; Abdulhadi | Boiler Room: Palestine", "Sama' Abdulhadi | Boiler Room: Palestine"],
    ["Kid Francescoli - &quot;So Over&quot; (Live Session)", 'Kid Francescoli - "So Over" (Live Session)'],
    ["&#x27;x&#x27; &lt;3", "'x' <3"],
    ["R&B, AT&T; &unknown; &#0; &#xFFFFFF;", "R&B, AT&T; &unknown; &#0; &#xFFFFFF;"],
    ["&amp;amp;", "&amp;"], // one pass only
  ])("%s", (raw, decoded) => expect(decodeHtmlEntities(raw)).toBe(decoded));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it("search results reach the matcher decoded, in title and channel name", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "k");
    const snippet = { title: "Niki &amp; The Dove - Live", channelTitle: "Niki &amp; The Dove", channelId: "c", publishedAt: "", description: "" };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ items: [{ id: { kind: "youtube#video", videoId: "v" }, snippet }] })));
    expect((await searchVideos("q", 50))[0]).toMatchObject({ title: "Niki & The Dove - Live", channelTitle: "Niki & The Dove" });
  });

  it("an artist with & or a typographic apostrophe can now match", async () => {
    const oden = await matchArtistYoutubePreview("Oden & Fatzo", client([item({ title: "Oden & Fatzo Live Set | Boiler Room x FLY Open Air 2022" })]));
    expect(oden.status).toBe("accepted");
    const sama = await matchArtistYoutubePreview("Sama’ Abdulhadi", client([item({ title: "Sama' Abdulhadi | Boiler Room: Palestine" })]));
    expect(sama).toMatchObject({ status: "accepted", artistNameNormalized: "sama’ abdulhadi", videoTitle: "Sama' Abdulhadi | Boiler Room: Palestine" });
  });

  it("does not loosen artist identity", () => {
    const eligible = (name: string, title: string, channelTitle = "Boiler Room") => checkStructuralEligibility(name, name.toLowerCase(), item({ title, channelTitle })).eligible;
    expect(eligible("Sama", "Sama' Abdulhadi | Boiler Room: Palestine", "Some Channel")).toBe(false);
    expect(eligible("Oden", "Oden & Fatzo Live Set", "Some Channel")).toBe(false);
    expect(eligible("Benji", "Benji B | Boiler Room London")).toBe(false);
    expect(eligible("Neumann", "Vincent Neumann | Boiler Room")).toBe(false);
  });
});

describe("Cover Mix", () => {
  it.each(["The Mixmag Cover Mix: Bicep", "FJAAK DJ set |  Mixmag Cover Mix", "Artist - Covermix 12", "Cover-Mixes: Artist"])("rejects %s", (title) => {
    expect(nonPerformanceTitleTerm(title, "Bicep")).not.toBeNull();
  });
  it.each(["Bicep | Mixmag Lab London", "Bicep Live Mix at Berghain", "Under Cover Mixed Bill: Bicep live"])("keeps %s", (title) => {
    expect(nonPerformanceTitleTerm(title, "Bicep")).toBeNull();
  });
  it("hides an already stored Cover Mix at once and picks the filmed set at the next lookup", async () => {
    expect(cachedVideoMeetsContentRules("The Mixmag Cover Mix: Bicep", "Mixmag", "bicep")).toBe(false);
    const cache = cacheWith({ videoId: "8fZ9P8tBgpw", videoTitle: "The Mixmag Cover Mix: Bicep", channelTitle: "Mixmag" });
    const result = await getOrMatchArtistYoutubePreview("Bicep", cache, client([
      item({ videoId: "8fZ9P8tBgpw", title: "The Mixmag Cover Mix: Bicep", channelTitle: "Mixmag", channelId: "UCQdCIrTpkhEH5Z8KPsn7NvQ", publishedAt: "2021-02-01T00:00:00Z" }),
      item({ videoId: "wPIFUWOLc2A", title: "Bicep | Boiler Room x AVA Festival DJ Set", publishedAt: "2015-06-17T00:00:00Z" }),
    ]), NOW);
    expect(result.videoId).toBe("wPIFUWOLc2A");
  });
});

describe("rejecting one video", () => {
  const two = [item({ videoId: "new", title: "Bicep | Boiler Room Berlin", publishedAt: "2026-01-01T00:00:00Z" }), item({ videoId: "next", title: "Bicep | Boiler Room Leeds" })];
  const rejectedVideos = [{ videoId: "new", rejectedAt: NOW.toISOString() }];

  it("uses the artist's next suitable video instead, and keeps the decision on the result", async () => {
    const cache = cacheWith({ videoId: "new", rejectedVideos });
    const result = await getOrMatchArtistYoutubePreview("Bicep", cache, client(two), NOW);
    expect(result).toMatchObject({ status: "accepted", videoId: "next", manualBlock: false, rejectedVideos });
  });
  it("abstains when nothing else is suitable, and never blocks the artist", async () => {
    const result = await getOrMatchArtistYoutubePreview("Bicep", cacheWith({ videoId: "new", rejectedVideos }), client([two[0]]), NOW);
    expect(result).toMatchObject({ status: "abstain", videoId: null, manualBlock: false });
  });
  it("leaves another video of the same artist alone: no new search", async () => {
    const c = client(two);
    expect((await getOrMatchArtistYoutubePreview("Bicep", cacheWith({ rejectedVideos }), c, NOW)).videoId).toBe("old");
    expect(c.searches).toEqual([]);
  });
  it("an artist block still survives a re-match", async () => {
    expect((await getOrMatchArtistYoutubePreview("Bicep", cacheWith({ videoId: "new", rejectedVideos, manualBlock: true }), client(two), NOW)).manualBlock).toBe(true);
  });
});

describe("re-check of a stored match", () => {
  it("stores the title and channel YouTube reports now", async () => {
    const cache = cacheWith({ lastVerifiedAt: new Date("2026-11-20") });
    const c = client([], { title: "Bicep | Boiler Room London", channelId: "c", channelTitle: "Boiler Room" });
    expect(await getOrMatchArtistYoutubePreview("Bicep", cache, c, NOW)).toMatchObject({ videoId: "old", videoTitle: "Bicep | Boiler Room London", lastVerifiedAt: NOW });
    expect(c.searches).toEqual([]);
  });
});
