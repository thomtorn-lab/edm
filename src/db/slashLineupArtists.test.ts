import { describe, expect, it } from "vitest";
import { buildSlashArtistsReport, SLASH_ARTISTS_SQL, SLASH_LINEUP_EVENTS_SQL, type SlashArtistRow } from "./slashLineupArtists";

const row = (o: Partial<SlashArtistRow>): SlashArtistRow => ({
  id: "art_x",
  display_name: "X",
  status: "auto",
  merged_into_id: null,
  appearances: 1,
  current_appearances: 0,
  upcoming_events: 0,
  follows: 0,
  follows_confirmed: 0,
  follows_unconfirmed: 0,
  follows_by_unconfirmed_subscribers: 0,
  deliveries: 0,
  deliveries_emailed: 0,
  ...o,
});

describe("slash-lineup-artists read-only check (2026-12-20)", () => {
  it("separates combined lineups from real names with a slash, and totals follows and deliveries of the combined ones only", () => {
    const report = buildSlashArtistsReport(
      [
        row({ id: "art_4be04308-93a3-4c19-bfbc-2f76eaf9ee0a", display_name: "GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX", upcoming_events: 1, follows: 2, follows_confirmed: 1, follows_unconfirmed: 1, follows_by_unconfirmed_subscribers: 1 }),
        row({ id: "art_78d1c492-71f2-46fa-9f04-75123efc7747", display_name: "Chlär / Fadi Mohem / Kallax / Kameliia / Vera Grace", status: "rejected", deliveries: 1, deliveries_emailed: 1 }),
        row({ id: "art_e3e0028e-d851-4ca7-96f3-fadc1cb98d53", display_name: "VE/RA", follows: 5, follows_confirmed: 5 }),
        row({ id: "art_ir", display_name: "Naghib Shanbehzadeh live IR/FR" }),
      ],
      [
        {
          id: "e-6402c2d0",
          title: "Origin of Trance - RAW",
          start_datetime: "2027-04-23T20:00:00.000Z",
          canonical_source_id: "src-pumpehuset",
          artists: ["GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX"],
          artists_locked: false,
        },
        { id: "e-vera", title: "VE/RA live", start_datetime: "2027-01-01T20:00:00.000Z", canonical_source_id: "src-x", artists: ["VE/RA"], artists_locked: false },
      ],
    );
    expect(report.combined.map((r) => r.display_name)).toEqual([
      "GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX",
      "Chlär / Fadi Mohem / Kallax / Kameliia / Vera Grace",
    ]);
    expect(report.kept.map((r) => r.display_name)).toEqual(["VE/RA", "Naghib Shanbehzadeh live IR/FR"]);
    expect(report.listed).toBe(1); // the rejected one is no longer listed
    expect(report.totals).toEqual({ follows: 2, followsConfirmed: 1, followsUnconfirmed: 1, followsByUnconfirmedSubscribers: 1, deliveries: 1, deliveriesEmailed: 1 });
    expect(report.events).toEqual([
      {
        id: "e-6402c2d0",
        title: "Origin of Trance - RAW",
        start: "2027-04-23T20:00:00.000Z",
        sourceId: "src-pumpehuset",
        artistsLocked: false,
        combinedEntries: ["GOALIEN / JARALUCA / AUTOFLOW / BECKMANTRA / AMØUR / NOS / KRYPTONIX"],
      },
    ]);
  });

  it("is SELECT-only and never selects anything that identifies a subscriber", () => {
    for (const sql of [SLASH_ARTISTS_SQL, SLASH_LINEUP_EVENTS_SQL]) {
      expect(sql.trim()).toMatch(/^SELECT\b/i);
      expect(sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|GRANT|CREATE)\b/i);
      expect(sql).not.toMatch(/\bemail\b|token|subscriber_id\s*(?:,|AS|FROM)/i);
    }
  });
});
