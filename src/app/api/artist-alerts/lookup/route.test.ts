import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listFollowableArtists = vi.fn();
vi.mock("@/db/artistAppearances", () => ({ listFollowableArtists }));

const get = (q: string, ip = "198.51.100.1") =>
  new NextRequest(`https://x.test/api/artist-alerts/lookup?q=${encodeURIComponent(q)}`, { headers: { "x-forwarded-for": ip } });
const route = () => import("./route");

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  delete process.env.ARTIST_ALERTS_MODE;
});

describe("GET /api/artist-alerts/lookup", () => {
  it("does not exist while signups are closed", async () => {
    for (const mode of [undefined, "observe"]) {
      if (mode) process.env.ARTIST_ALERTS_MODE = mode;
      expect((await (await route()).GET(get("Ben Klock"))).status).toBe(404);
    }
    expect(listFollowableArtists).not.toHaveBeenCalled();
  });

  it("looks the search text up by identity key and returns the one followable artist", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    listFollowableArtists.mockResolvedValue([{ id: "art_1", displayName: "Ben Klock", disambiguation: null, upcomingEvents: 0 }]);
    const res = await (await route()).GET(get("  BEN   Klock "));
    expect(await res.json()).toEqual({ match: { id: "art_1", displayName: "Ben Klock", upcomingEvents: 0 } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(listFollowableArtists).toHaveBeenCalledWith(expect.any(Date), { nameKey: "ben klock" });
  });

  it("same-named artists or none are no match", async () => {
    process.env.ARTIST_ALERTS_MODE = "test";
    const { GET } = await route();
    listFollowableArtists.mockResolvedValue([
      { id: "art_1", displayName: "Ayla", disambiguation: "DE, trance", upcomingEvents: 0 },
      { id: "art_2", displayName: "Ayla", disambiguation: "DK, house", upcomingEvents: 0 },
    ]);
    expect(await (await GET(get("ayla", "198.51.100.2"))).json()).toEqual({ match: null });
    listFollowableArtists.mockResolvedValue([]);
    expect(await (await GET(get("nobody", "198.51.100.2"))).json()).toEqual({ match: null });
  });

  it("answers no match for a too-short search without touching the database", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    expect(await (await (await route()).GET(get(" a "))).json()).toEqual({ match: null });
    expect(listFollowableArtists).not.toHaveBeenCalled();
  });

  it("rate-limits per address and reports a failed lookup", async () => {
    process.env.ARTIST_ALERTS_MODE = "live";
    const { GET } = await route();
    listFollowableArtists.mockResolvedValue([]);
    for (let i = 0; i < 60; i++) expect((await GET(get(`artist ${i}`, "198.51.100.3"))).status).toBe(200);
    expect((await GET(get("one more", "198.51.100.3"))).status).toBe(429);

    listFollowableArtists.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await GET(get("ben klock", "198.51.100.4"))).status).toBe(502);
  });
});
