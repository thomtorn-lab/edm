import { describe, expect, it, vi } from "vitest";
import { chooseEventVideo } from "./eventVideoChoice";
import { getOrMatchArtistYoutubePreview, rematchFromStoredSearch, reverifiedEntry, type ArtistPreviewCacheEntry, type ArtistPreviewCacheStore } from "./youtubePreviewMatching";
import type { YoutubeVideoDetails } from "./youtubeClient";
import { compareForReview, keepsApprovedVideo, videoRisk, type VideoReview } from "./youtubeVideoReview";

const NOW = new Date("2026-12-30T03:10:00Z");
const BOILER = { channelId: "UCGBpxWJr9FNOcFYA5GkKrMg", channelTitle: "Boiler Room" };
const review = (videoId: string, over: Partial<VideoReview> = {}): VideoReview => ({ videoId, verdict: "approved", reviewedAt: "x", confirmedAt: NOW.toISOString(), durationSeconds: 3600, ...over });
const entry = (over: Partial<ArtistPreviewCacheEntry> = {}): ArtistPreviewCacheEntry => ({
  artistNameNormalized: "x act", provider: "youtube", status: "accepted", matchRule: "A", query: "q", videoId: "old", videoTitle: "X Act | Boiler Room Berlin", ...BOILER,
  evidence: {}, manualBlock: false, rejectedVideos: [], videoReviews: [review("old")], matchedAt: new Date("2026-09-01"), lastVerifiedAt: NOW, expiresAt: new Date("2026-12-29"), ...over,
});
const detail = (videoId: string, publishedAt: string, over: Partial<YoutubeVideoDetails> = {}): YoutubeVideoDetails => ({
  videoId, title: `X Act | Boiler Room ${videoId}`, ...BOILER, publishedAt, durationSeconds: 3600, embeddable: true, privacyStatus: "public", categoryId: "10", ...over,
});
function setup(cached: ArtistPreviewCacheEntry, found: YoutubeVideoDetails[], all = found) {
  const set = vi.fn(async () => {});
  const store: ArtistPreviewCacheStore = { get: async () => cached, set };
  const client = {
    searchVideos: vi.fn(async () => found.map((d) => ({ videoId: d.videoId, title: d.title!, channelId: d.channelId!, channelTitle: d.channelTitle!, publishedAt: d.publishedAt!, description: "" }))),
    getVideoDetails: vi.fn(async (ids: string[]) => all.filter((d) => ids.includes(d.videoId))),
  };
  return { set, client, run: () => getOrMatchArtistYoutubePreview("X Act", store, client, NOW) };
}
const old = detail("old", "2025-01-01T00:00:00Z");
const newer = detail("new", "2026-11-01T00:00:00Z");

describe("an approved video in the matcher", () => {
  it("stays when a new search prefers an unreviewed one, which is offered for review instead", async () => {
    const t = setup(entry(), [newer], [old, newer]);
    const result = await t.run();
    expect(result).toMatchObject({ status: "accepted", videoId: "old", matchedAt: NOW, evidence: { reviewCandidate: { videoId: "new", ...BOILER } } });
    expect(result.expiresAt.getTime()).toBeGreaterThan(NOW.getTime());
    expect(t.set).toHaveBeenCalledTimes(1);
  });
  it("gives way to a preferred video that is approved too", async () => {
    expect((await setup(entry({ videoReviews: [review("old"), review("new")] }), [newer], [old, newer]).run()).videoId).toBe("new");
  });
  it("is not replaced by an older video, and that one is not offered", async () => {
    const older = detail("older", "2020-01-01T00:00:00Z");
    const result = await setup(entry(), [older], [old, older]).run();
    expect(result.videoId).toBe("old");
    expect(result.evidence).not.toHaveProperty("reviewCandidate");
  });
  it("stays when the search finds nothing", async () => {
    expect(await setup(entry(), [], [old]).run()).toMatchObject({ status: "accepted", videoId: "old" });
  });
  it("is replaced when it can no longer be played", async () => {
    expect((await setup(entry(), [newer]).run()).videoId).toBe("new");
    expect((await setup(entry(), [newer], [detail("old", "2025-01-01", { embeddable: false }), newer]).run()).videoId).toBe("new");
  });
  it("is replaced once rejected, whatever the approval says", async () => {
    expect((await setup(entry({ rejectedVideos: [{ videoId: "old", rejectedAt: "x" }] }), [old, newer]).run()).videoId).toBe("new");
  });
  it.each<[string, VideoReview[]]>([["not reviewed", []], ["unresolved", [review("old", { verdict: "unresolved" })]]])("%s: replaced as before", async (_label, videoReviews) => {
    expect((await setup(entry({ videoReviews }), [old, newer]).run()).videoId).toBe("new");
  });
  it("is not judged by title, topic or category rules any more, only by availability", async () => {
    const odd = entry({ videoTitle: "X Act Podcast 12", expiresAt: new Date("2027-02-01"), evidence: { verifiedCategoryId: "1" } });
    const t = setup(odd, []);
    expect((await t.run()).videoId).toBe("old");
    expect(t.client.searchVideos).not.toHaveBeenCalled();
    const gaming = detail("old", "2025-01-01", { categoryId: "17" });
    expect(reverifiedEntry(entry(), gaming, NOW).status).toBe("accepted");
    expect(reverifiedEntry(entry({ videoReviews: [] }), gaming, NOW).status).toBe("abstain");
    expect(reverifiedEntry(entry(), undefined, NOW).status).toBe("abstain");
  });
  it("is left alone when stored searches are judged again", async () => {
    const evidence = { cleanedName: "X Act", primaryAttempt: { structurallyEligible: [{ videoId: "new", title: newer.title, channelTitle: "Boiler Room" }] } };
    const client = { getVideoDetails: async (ids: string[]) => [old, newer].filter((d) => ids.includes(d.videoId)) };
    expect(await rematchFromStoredSearch(entry({ evidence }), client, NOW)).toBeNull();
    expect((await rematchFromStoredSearch(entry({ evidence, videoReviews: [] }), client, NOW))?.videoId).toBe("new");
  });
});

describe("an approved video on an event", () => {
  const v = (name: string, over: object = {}) => ({ name, videoTitle: `${name} DJ set`, ...over });
  it("does not push out an unreviewed headliner the event already shows", () => {
    expect(chooseEventVideo([v("Head"), v("Support", { approved: true })], ["Head"])?.name).toBe("Head");
  });
  it("stays where it is shown, until a more relevant approved one exists", () => {
    const support = v("Support", { approved: true, keep: true });
    expect(chooseEventVideo([v("Head"), support], ["Head"])?.name).toBe("Support");
    expect(chooseEventVideo([v("Head", { approved: true }), support], ["Head"])?.name).toBe("Head");
  });
  it("is tied to the artist, so a newer approved video inherits the event", () => {
    const reviews = [review("old", { events: ["e-1"] }), review("new")];
    expect(keepsApprovedVideo(reviews, "new", "e-1")).toBe(true);
    expect(keepsApprovedVideo(reviews, "new", "e-2")).toBe(false);
    expect(keepsApprovedVideo(reviews, "unreviewed", "e-1")).toBe(false);
    expect(keepsApprovedVideo([review("old", { verdict: "unresolved", events: ["e-1"] })], "old", "e-1")).toBe(false);
  });
});

describe("queue order", () => {
  it("nearest week first, riskier first within a week, then date; unresolved last", () => {
    const item = (name: string, start: string, risk: "higher" | "lower", unresolved = false) => ({ name, start, risk, unresolved });
    const items = [
      item("left", "2026-12-30T20:00:00Z", "higher", true),
      item("later-risky", "2027-01-10T20:00:00Z", "higher"),
      item("tonight-safe", "2026-12-30T20:00:00Z", "lower"),
      item("nye-risky", "2026-12-31T20:00:00Z", "higher"),
      item("later-safe", "2027-01-08T20:00:00Z", "lower"),
    ];
    expect(items.sort(compareForReview(NOW)).map((i) => i.name)).toEqual(["nye-risky", "tonight-safe", "later-risky", "later-safe", "left"]);
  });
  it("trusts the channel id, not a channel that only has the name", () => {
    expect(videoRisk(BOILER.channelId, "Boiler Room")).toBe("lower");
    expect(videoRisk("someone", "Boiler Room")).toBe("higher");
    expect(videoRisk(null, "X Act")).toBe("higher");
  });
});
