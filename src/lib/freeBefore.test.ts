import { describe, expect, it } from "vitest";
import { admissionStatus, detectFreeBefore } from "./freeBefore";

const detect = (description: string | null) => detectFreeBefore({ description });

describe("detectFreeBefore — accepts explicit free-before phrasing", () => {
  it("reads the phrasings seen in real descriptions", () => {
    expect(detect("Sigurdsgade 39, 2200 22:00 to 04:00 Free till 23:00 · 120 DKK after 21+ · Free wardrobe")).toBe("23:00");
    expect(detect("20/11/26 21+  Free until 23, 75kr (After 23) @Baggen")).toBe("23:00");
    expect(detect("Music all night. Free entrance if you arrive before 23:00")).toBe("23:00");
    expect(detect("COME EARLY. STAY LATE. Free before 21:00 | 70 DKK after")).toBe("21:00");
    expect(detect("COME EARLY: Entrance is free from 22:00 to 23:00. TICKET PRICES")).toBe("23:00");
  });

  it("states it whatever the listed start time (doors often open before the programme)", () => {
    expect(detect("Sat 05.12 23.00–05.00 Free entry until 22.00, 75kr after 22.00")).toBe("22:00");
    expect(detect("Jake McKay 22:30-05:00 75 DKK (free entry before 22:00)")).toBe("22:00");
  });

  it("reads the agreed English and Danish forms", () => {
    expect(detect("Free before 23:00")).toBe("23:00");
    expect(detect("Free entry before 23:30")).toBe("23:30");
    expect(detect("Free entry until 23:00")).toBe("23:00");
    expect(detect("Gratis entré før kl. 23.00")).toBe("23:00");
    expect(detect("Fri entré indtil kl. 23")).toBe("23:00");
    expect(detect("Free before 24:00")).toBe("00:00");
  });
});

describe("detectFreeBefore — leaves out anything that isn't clearly free admission before a time", () => {
  it("discounts, early-bird tiers and priced 'before' tickets", () => {
    expect(detect("Presale 170 DKK Door sale 180 DKK 2 for 1 before 23:59 80 DKK after 05:30")).toBeNull();
    expect(detect("Early bird (entry before 1AM) - 70,00 kr. Dancer (entry all night) - 150 kr.")).toBeNull();
    expect(detect("Early entrance* (enter before 24:00): 125kr incl. fee")).toBeNull();
    expect(detect("TICKETS: BEFORE 22:00 100 KR AFTER 22:00 150 KR")).toBeNull();
  });

  it("free things that aren't admission, or a free separate activity", () => {
    expect(detect("Presale 170 DKK Free before 22:00 (Vernissage) 2 for 1 before 23:59")).toBeNull();
    expect(detect("First drink/beer for free the first open hour.")).toBeNull();
    expect(detect("Free drinks before 23:00")).toBeNull();
    expect(detect("Free classic Danish mulled wine (gløgg) if you arrive early!")).toBeNull();
    expect(detect("a space free from harassment, discrimination, and exclusion")).toBeNull();
  });

  it("guest list, invitation and membership conditions", () => {
    expect(detect("Free entry before 23:00 for guest list")).toBeNull();
    expect(detect("Free before 23:00 with invitation")).toBeNull();
    expect(detect("Members: free entry until 23:00")).toBeNull();
    expect(detect("Gratis entré før kl. 23 for medlemmer")).toBeNull();
  });

  it("ambiguous text", () => {
    // Two different free-before times.
    expect(detect("Free before 23:00. Saturday: free before 22:00")).toBeNull();
    // A date, not a time; and the bare Danish weekday "Fri".
    expect(detect("Free until 12 December")).toBeNull();
    expect(detect("Fri til 23:00")).toBeNull();
    expect(detect(null)).toBeNull();
  });
});

describe("admissionStatus", () => {
  it("prefers Free Before over a bare FREE price and never reports both", () => {
    expect(admissionStatus({ description: "Free till 23:00", priceFrom: 0 })).toEqual({ kind: "free-before", time: "23:00" });
    expect(admissionStatus({ description: null, priceFrom: 0 })).toEqual({ kind: "free" });
    expect(admissionStatus({ description: "Tickets 120 DKK", priceFrom: null })).toBeNull();
  });

  it("has no venue defaults: only what the event itself states counts (Jolene's was removed 2026-12-25)", () => {
    const jolene = { slug: "jolene" };
    const at = (description: string | null, priceFrom: number | null = null) => admissionStatus({ description, priceFrom, ...{ venue: jolene } });
    expect(at("Techno all night")).toBeNull();
    expect(at(null)).toBeNull();
    // Our House NYE Party, 31 Dec 2026: ticketed by arrival time.
    expect(at("We open at 21:00 on the 31st\n- Before midnight · arrive 21:00–00:00 · 200 kr\n- Night · arrive 00:00–07:00 · 275 kr")).toBeNull();
    // A regular night states it itself.
    expect(at("23.00–05.00\nFree entry until 22.00, 75kr after 22.00\n20+")).toEqual({ kind: "free-before", time: "22:00" });
  });
});

describe("free time ranges", () => {
  // MODULE X DAY PEOPLE: Sat 30 Jan 2027, 17:00-23:59 Copenhagen.
  const event = { startDatetime: "2027-01-30T16:00:00.000Z", endDatetime: "2027-01-30T22:59:00.000Z", priceFrom: null };
  const status = (description: string, over = {}) => admissionStatus({ ...event, description, ...over });

  it("reads an unambiguous range as Free Before its end", () => {
    const want = { kind: "free-before", time: "19:00" };
    expect(status("More info soon\n\nFREE ENTRY 17.00-19.00\nAFTER 19.00 100kr\n\nDAY PEOPLE")).toEqual(want);
    expect(status("Free entry from 17:00 to 19:00")).toEqual(want);
    expect(status("Free admission 17–19, 100 kr after")).toEqual(want);
    expect(status("Gratis entré kl. 17-19")).toEqual(want);
    expect(status("Fri entré mellem kl. 17 og 19")).toEqual(want);
    expect(status("FREE ENTRY 17.00-19.00", { priceFrom: 0 })).toEqual(want);
  });

  it("reads a range over the whole event as FREE, also past midnight", () => {
    const night = { startDatetime: "2027-01-30T21:00:00.000Z", endDatetime: "2027-01-31T03:00:00.000Z" };
    expect(status("Free entry 22.00-04.00", night)).toEqual({ kind: "free" });
    expect(status("Free entry 22.00-01.00", night)).toEqual({ kind: "free-before", time: "01:00" });
  });

  it("leaves out late windows, conditions, dates, ages, am/pm and conflicting times", () => {
    for (const text of [
      "Free entry 20.00-22.00",
      "Free entry 17.00-19.00 for members",
      "Free entry 17.00-19.00 (vernissage)",
      "Members: free entry 17.00-19.00",
      "Free entry 17.01-19.01",
      "Free entry 17-19 June",
      "Free entry 17-19 år",
      "Free entry 5-7pm",
      "Free entry 17.00-19.00. Free before 21:00",
    ]) expect(status(text), text).toBeNull();
    expect(status("Entrance is free from 20:00 to 22:00")).toBeNull();
  });
});

describe("free entry for the whole event, stated in the description", () => {
  const status = (description: string, priceFrom: number | null = null) => admissionStatus({ description, priceFrom });

  it("reads the plain statements seen in real descriptions, without a stored price", () => {
    for (const text of [
      "We have free entrance all night, so come early to secure your spot on the floor!\n\n22-04\n21+\nFree entrance - ALL NIGHT",
      "Thu 17.12\n20.00–02.00\nFree entrance\n20+",
      "• Admission: Free entry",
      "Free entry. Limited capacity.",
      "Free entry all night baby",
      "Entrance: Free",
      "Som altid er der fri entré, vi åbner dørene for alle",
      "Entréen er gratis",
      "Gratis entré hele aftenen",
      "Free entry\nWardrobe 30 DKK",
    ]) expect(status(text), text).toEqual({ kind: "free" });
  });

  it("leaves out limited, conditional or priced admission", () => {
    for (const text of [
      "Free entry\n100 kr after 23",
      "Free entrance\nDoor: 120 DKK",
      "Free entry\nPresale via RA",
      "Free entry for members",
      "Free entry with guest list",
      "Free entry if you wear red",
      "Free entry to the exhibition",
      "Free entry in the courtyard",
      "Free entry (bar only)",
      "Free entry for the first 50 guests",
      "Members have free entry",
      "Early birds: free entry",
      "Under 18: free entry",
      "Efterfest med fri entré",
      "Efterfest: fri entré",
      "Win free entry",
      "No free entry",
      "Sorry, not free entry",
      "Free entry or donation",
      "Free entry until midnight",
      "Free entry all night. Free entry for members only on Friday",
      "Entry: Get a free RA ticket. It holds your spot in the queue, and you pay 100 kr at the door.",
      "First drink free the first open hour.",
      "a space free from harassment",
      "Admission: TBA",
    ]) expect(status(text), text).toBeNull();
  });

  it("a stored price above 0 rules it out; price 0 and unknown behave as before", () => {
    expect(status("Free entry", 100)).toBeNull();
    expect(status("Techno all night", 0)).toEqual({ kind: "free" });
    expect(status("Techno all night")).toBeNull();
  });

  it("the event's own admission terms outrank a stored price of 0", () => {
    for (const text of [
      "Door: 120 DKK",
      "00.00-06.00 120kr\n06.00-END. 100kr",
      "Entry: Get a free RA ticket. It holds your spot in the queue, and you pay 100 kr at the door.",
      "Presale via RA",
      "Sorry, not free entry",
      "Free entry for members",
      "Free entry with guest list",
      "Free entry for the first 50 guests",
      "Free entry before 23:00 for guest list",
      "Free before 23:00. Saturday: free before 22:00",
    ]) expect(status(text, 0), text).toBeNull();
    expect(status("Free entry until 22.00, 75kr after 22.00", 0)).toEqual({ kind: "free-before", time: "22:00" });
  });

  it("a stored price of 0 stays FREE when the description documents nothing else", () => {
    for (const text of [
      "Som altid er der fri entré, vi åbner kl. 15.00 og musikken starter kl. 15.00.",
      "Reasonable prices at the bar and free admission",
      "Free entry\nWardrobe 30 DKK",
      "Beer 40 kr",
      "Free entry, no tickets needed",
      "Free entry, first come first served",
      "DJ sets from 22 to 04, 21+",
      "We have free entrance all night, so come early to secure your spot on the floor!",
    ]) expect(status(text, 0), text).toEqual({ kind: "free" });
  });
});
