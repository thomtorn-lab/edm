// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import EventRow from "./EventRow";
import type { EventWithVenue } from "@/lib/queries";
import { GENRES, genrePagePath, type GenreSlug } from "@/lib/taxonomy";

const VENUE = {
  id: "v-test",
  slug: "test-venue",
  name: "Test Venue",
  aliases: [],
  address: "Test St 1",
  city: "Copenhagen" as const,
  postalCode: "1000",
  websiteUrl: null,
  description: "",
  shortDescription: null,
  venueProfile: null,
};

function makeEvent(overrides: Partial<EventWithVenue> = {}): EventWithVenue {
  return {
    id: "e-1",
    title: "Test Event",
    slug: "test-event",
    description: null,
    artists: [],
    startDatetime: "2026-08-10T20:00:00.000Z",
    endDatetime: null,
    timezone: "Europe/Copenhagen",
    venueId: VENUE.id,
    subVenue: null,
    primaryGenre: "drum-and-bass" as GenreSlug,
    subgenres: ["drum-and-bass"] as GenreSlug[],
    genreConfidence: "high",
    officialEventUrl: null,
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
    canonicalSourceId: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    lastSourceCheck: null,
    lastChanged: null,
    venue: VENUE,
    ...overrides,
  };
}

describe("EventRow — Source CTA visibility rule (public source-link visibility work package, 2026-09-07)", () => {
  afterEach(cleanup);

  it("shows the Source CTA as a fallback when it's the only usable link", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=1",
          canonicalSourceId: "src-kultunaut",
        })}
      />,
    );
    expect(screen.getByText(/^Source/)).toBeTruthy();
  });

  it("hides the Source CTA once an Official event link exists — Official event only", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://www.hangaren.dk/events/x",
          canonicalSourceId: "src-hangaren",
          otherSourceUrls: ["https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=2"],
        })}
      />,
    );
    expect(screen.getByText(/^Event ↗/)).toBeTruthy();
    expect(screen.queryByText(/^Source/)).toBeNull();
  });

  it("8. cards never gain the discreet provenance metadata line — CTA rule only, no 'Source:' caption", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://www.kultunaut.dk/perl/arrmore/type-nynaut?ArrNr=1",
          canonicalSourceId: "src-kultunaut",
        })}
      />,
    );
    expect(screen.queryByText(/^Source:/)).toBeNull();
  });
});

/**
 * The genre text span by its full visible text. The plain "Techno" label is a
 * link inside that span (genre landing page pilot, 2026-10-09), so the text
 * is split across elements and a plain string matcher can't see it whole.
 */
function genreSpan(text: string): HTMLElement {
  return screen.getByText((_, el) => el?.tagName === "SPAN" && el.textContent === text);
}

describe("EventRow — genre display and ticket/free CTA", () => {
  afterEach(cleanup);

  it("renders 'Drum & Bass' in full, never the abbreviation 'D&B'", () => {
    render(<EventRow event={makeEvent()} />);
    expect(screen.getByText("Drum & Bass")).toBeTruthy();
    expect(screen.queryByText(/D&B/)).toBeNull();
  });

  it("displays two genres in PRIMARY, SECONDARY order, joined by ' · ', plain text (max-two-genres-per-event, 2026-10-05)", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "techno", subgenres: ["techno", "progressive-house"] as GenreSlug[] })} />);
    expect(genreSpan("Techno · Progressive House")).toBeTruthy();
  });

  it("shows only one genre, unchanged, for an ordinary single-genre event", () => {
    render(<EventRow event={makeEvent()} />);
    expect(screen.getByText("Drum & Bass")).toBeTruthy();
    expect(screen.queryByText(/·.*Drum & Bass|Drum & Bass.*·/)).toBeNull();
  });

  it("never renders the same genre twice even if subgenres repeats a slug", () => {
    render(<EventRow event={makeEvent({ subgenres: ["drum-and-bass", "drum-and-bass"] as GenreSlug[] })} />);
    expect(screen.getAllByText("Drum & Bass")).toHaveLength(1);
  });

  it("caps the genre text at two even if a stored event somehow carries more than two subgenres", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "techno", subgenres: ["techno", "melodic-techno", "house"] as GenreSlug[] })} />);
    expect(genreSpan("Techno · Melodic Techno")).toBeTruthy();
  });

  it("renders no genre badges/pills — the two-genre text stays a plain inline span, same element type as the single-genre case", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "techno", subgenres: ["techno", "melodic-techno"] as GenreSlug[] })} />);
    const genreText = genreSpan("Techno · Melodic Techno");
    expect(genreText.tagName).toBe("SPAN");
    expect(genreText.className).not.toContain("rounded-full");
    expect(genreText.className).not.toContain("border");
  });

  it("links the plain Techno label to /genres/techno, as a sibling of the title link (genre landing page pilot)", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "techno", subgenres: ["techno", "melodic-techno"] as GenreSlug[] })} />);
    const technoLink = screen.getByRole("link", { name: "Techno" });
    expect(technoLink.getAttribute("href")).toBe("/genres/techno");
    expect(technoLink.closest("a")).toBe(technoLink);
    expect(screen.getByRole("link", { name: /Test Event/ }).contains(technoLink)).toBe(false);
  });

  it("keeps subgenre and other-genre labels as plain text — only labels of genres with their own page link", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "melodic-techno", subgenres: ["melodic-techno", "industrial"] as GenreSlug[] })} />);
    expect(genreSpan("Melodic Techno · Industrial")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Melodic Techno|Industrial/ })).toBeNull();
    cleanup();
    render(<EventRow event={makeEvent({ primaryGenre: "hard-techno", subgenres: ["hard-techno", "psytrance"] as GenreSlug[] })} />);
    expect(screen.queryByRole("link", { name: /Hard Techno|Psytrance/ })).toBeNull();
    expect(document.querySelector('a[href^="/genres/"]')).toBeNull();
  });

  it("links each badge whose genre has a page, in either position: House + Techno link to their own pages (2026-10-31)", () => {
    render(<EventRow event={makeEvent({ primaryGenre: "house", subgenres: ["house", "techno"] as GenreSlug[] })} />);
    expect(screen.getByRole("link", { name: "Techno" }).getAttribute("href")).toBe("/genres/techno");
    expect(screen.getByRole("link", { name: "House" }).getAttribute("href")).toBe("/genres/house");
    cleanup();
    render(<EventRow event={makeEvent({ primaryGenre: "trance", subgenres: ["trance"] as GenreSlug[] })} />);
    expect(screen.getByRole("link", { name: "Trance" }).getAttribute("href")).toBe("/genres/trance");
  });

  it("for every one of the 22 genres, the badge links only when that exact genre has a page", () => {
    for (const g of GENRES) {
      render(<EventRow event={makeEvent({ primaryGenre: g.slug, subgenres: [g.slug] })} />);
      const link = document.querySelector('a[href^="/genres/"]');
      expect(link?.getAttribute("href") ?? null, g.slug).toBe(genrePagePath(g.slug));
      cleanup();
    }
  });

  it("long two-genre combinations sit in the same flex-wrap metadata row and never force extra markup", () => {
    // Mobile UX check (long genre labels + long title/venue, 2026-09-26 task
    // section 7): the metadata row is already a flex-wrap container shared
    // with venue/sub-venue/VIDEO/status badges, so a long genre pair simply
    // wraps onto its own line like any other overflowing sibling — no new
    // row element, no fixed width, nothing that would clip or overflow.
    render(
      <EventRow
        event={makeEvent({
          title: "An Unusually Long Event Title That Runs On For A While At This Venue",
          venue: { ...VENUE, name: "An Unusually Long Venue Name That Also Runs On" },
          primaryGenre: "progressive-house",
          subgenres: ["progressive-house", "melodic-techno"] as GenreSlug[],
        })}
      />,
    );
    const genreText = screen.getByText("Progressive House · Melodic Techno");
    const metadataRow = genreText.parentElement as HTMLElement;
    expect(metadataRow.className).toContain("flex-wrap");
    const venueLink = screen.getByRole("link", { name: /An Unusually Long Venue Name/ });
    // Mobile-only venue group wrapper is display:contents at sm, so on desktop
    // the venue still lays out as an item of this same metadata row.
    const venueGroup = venueLink.parentElement as HTMLElement;
    expect(venueGroup.className).toContain("sm:contents");
    expect(venueGroup.parentElement).toBe(metadataRow);
  });

  it("shows a FREE badge when there is no ticket link but free-admission evidence exists", () => {
    render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null })} />);
    expect(screen.getByText("Free")).toBeTruthy();
  });

  it("never shows FREE merely because a ticket link is missing — priceFrom null is not evidence", () => {
    render(<EventRow event={makeEvent({ priceFrom: null, ticketUrl: null, residentAdvisorUrl: null })} />);
    expect(screen.queryByText("Free")).toBeNull();
  });

  it("shows TICKETS (not FREE) when a ticket link exists, even if priceFrom happens to be 0", () => {
    render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: "https://billetto.dk/e/x" })} />);
    expect(screen.getByText(/Tickets/)).toBeTruthy();
    expect(screen.queryByText("Free")).toBeNull();
  });

  it("shows FREE in SOLD OUT's place (under the time), keeping OFFICIAL EVENT as its own action", () => {
    render(
      <EventRow
        event={makeEvent({
          priceFrom: 0,
          ticketUrl: null,
          residentAdvisorUrl: null,
          officialEventUrl: "https://venue.example.com/event",
        })}
      />,
    );
    const free = screen.getByText("Free");
    expect(screen.getByText(/^Event ↗/)).toBeTruthy();
    expect(free.closest("a")).toBeNull();
    expect(screen.getByText(/^\d{2}:\d{2}/).parentElement?.contains(free)).toBe(true);
  });

  it("renders FREE as a discreet purple status: purple frame, muted background, no arrow", () => {
    render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null })} />);
    const free = screen.getByText("Free");
    expect(free.className.split(/\s+/)).toEqual(expect.arrayContaining(["border-accent-dim", "bg-accent/10", "text-accent-strong", "font-semibold"]));
    expect(free.textContent).toBe("Free");
  });
});

describe("EventRow — clickability affordance (Round 13: brighten-only title, non-purple; superseded 2026-09-13 — brighten alone was imperceptible against the near-white --text-primary token, so an underline-reveal affordance was added to match the venue link below it)", () => {
  afterEach(cleanup);

  it("still links the event title to the correct individual event URL", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.getAttribute("href")).toBe("/events/test-event");
  });

  it("gives the event title link a brighten + underline-reveal affordance on hover/focus, no purple color change, and a pointer cursor", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const classes = titleLink.className.split(/\s+/);
    expect(classes).toContain("hover:brightness-110");
    expect(classes).toContain("focus-visible:brightness-110");
    expect(classes).toContain("cursor-pointer");
    expect(classes).toContain("underline");
    expect(classes).toContain("decoration-transparent");
    expect(classes).toContain("hover:decoration-current");
    expect(classes).toContain("focus-visible:decoration-current");
    expect(classes).not.toContain("hover:text-accent");
    expect(classes).not.toContain("focus-visible:text-accent");
    expect(classes).not.toContain("hover:text-accent-strong");
    expect(classes).not.toContain("focus-visible:text-accent-strong");
  });

  it("gives a subtle tap/active affordance for touch devices, where :hover never fires", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.className.split(/\s+/)).toContain("active:decoration-current");
  });

  it("the title link's clickable area is not reduced — still a block-level element spanning its column, still allowed up to two lines on desktop", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const classes = titleLink.className.split(/\s+/);
    expect(classes).toContain("block");
    expect(classes).toContain("sm:line-clamp-2");
    expect(classes).not.toContain("inline");
    expect(classes).not.toContain("truncate");
  });

  it("gives the venue name link a brighten + subtle underline on hover/focus, no purple color change, linking to the venue page", () => {
    render(<EventRow event={makeEvent()} />);
    const venueLink = screen.getByRole("link", { name: "Test Venue" });
    const classes = venueLink.className.split(/\s+/);
    expect(venueLink.getAttribute("href")).toBe("/venues/test-venue");
    expect(classes).toContain("hover:text-text-primary");
    expect(classes).toContain("focus-visible:text-text-primary");
    expect(classes).toContain("hover:decoration-current");
    expect(classes).toContain("focus-visible:decoration-current");
    expect(classes).not.toContain("hover:text-accent");
    expect(classes).not.toContain("focus-visible:text-accent");
    expect(classes).not.toContain("hover:text-accent-strong");
    expect(classes).not.toContain("focus-visible:text-accent-strong");
  });
});

describe("EventRow — mobile internal-navigation arrow on the event title (2026-09-13)", () => {
  afterEach(cleanup);

  it("includes a plain → (never the external ↗) inside the title link", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.textContent).toContain("→");
    expect(titleLink.textContent).not.toContain("↗");
  });

  it("the arrow is decorative — aria-hidden, and excluded from the link's accessible name", () => {
    render(<EventRow event={makeEvent()} />);
    // Exact match: if the arrow leaked into the accessible name computation,
    // this exact-string query would fail to find the link at all.
    const titleLink = screen.getByRole("link", { name: "Test Event" });
    const arrow = titleLink.querySelector('[aria-hidden="true"]');
    expect(arrow).not.toBeNull();
    expect(arrow?.textContent).toBe("→");
  });

  it("the arrow is hidden at sm: and above — desktop keeps the underline as its only affordance", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: "Test Event" });
    const arrow = titleLink.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(arrow.className.split(/\s+/)).toContain("sm:hidden");
  });

  it("uses a muted secondary tone, not the bright primary title color — never visually dominant", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: "Test Event" });
    const arrow = titleLink.querySelector('[aria-hidden="true"]') as HTMLElement;
    const classes = arrow.className.split(/\s+/);
    expect(classes).toContain("text-text-secondary-strong");
    expect(classes).not.toContain("text-text-primary");
  });

  it("still resolves to the correct event-detail URL with the arrow present", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.getAttribute("href")).toBe("/events/test-event");
  });

  it("does not add a second link or button — the arrow is part of the single title link, not a separate control", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.querySelector("a")).toBeNull();
    expect(titleLink.querySelector("button")).toBeNull();
  });
});

describe("EventRow — hover color actually reaches the visible text (Round 11)", () => {
  afterEach(cleanup);

  it("the title's own text is a direct child of the hover-colored link, not nested in a differently-colored span", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    // The visible title text must be a direct text node of the element that
    // carries hover:text-accent, so the color change actually reaches it —
    // a child <span> with its own text-* class would silently win instead.
    const directTextNodes = Array.from(titleLink.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE);
    expect(directTextNodes.some((n) => n.textContent === "Test Event")).toBe(true);
  });

  it("the venue name text is a direct child of the hover-colored venue link", () => {
    render(<EventRow event={makeEvent()} />);
    const venueLink = screen.getByRole("link", { name: "Test Venue" });
    expect(venueLink.children.length).toBe(0);
    expect(venueLink.textContent).toBe("Test Venue");
  });
});

describe("EventRow — no whole-row hover affordance (Round 10)", () => {
  afterEach(cleanup);

  it("does not change the row background on hover — the row itself is not clickable", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    const li = container.querySelector("li");
    expect(li?.className).not.toContain("group");
    const row = li?.firstElementChild as HTMLElement;
    expect(row.className).not.toContain("group-hover");
    expect(row.className).not.toContain("bg-surface-1");
  });
});

describe("EventRow — title-link affordance change introduces no nested-interactive ambiguity (2026-09-13)", () => {
  afterEach(cleanup);

  it("the title link contains no nested link or button — no interactive elements inside an interactive element", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    expect(titleLink.querySelector("a")).toBeNull();
    expect(titleLink.querySelector("button")).toBeNull();
  });

  it("Official event / Tickets CTAs remain separate elements from the title link, opening in a new tab independently", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://venue.example.com/event",
          ticketUrl: "https://billetto.dk/e/x",
        })}
      />,
    );
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const officialEvent = screen.getByRole("link", { name: /^Event\b/ });
    const tickets = screen.getByRole("link", { name: /Tickets/i });

    expect(titleLink.contains(officialEvent)).toBe(false);
    expect(officialEvent.contains(titleLink)).toBe(false);
    expect(titleLink.contains(tickets)).toBe(false);
    expect(officialEvent.getAttribute("href")).toBe("https://venue.example.com/event");
    expect(officialEvent.getAttribute("target")).toBe("_blank");
    expect(tickets.getAttribute("href")).toBe("https://billetto.dk/e/x");
    expect(tickets.getAttribute("target")).toBe("_blank");
  });

  it("the Add to calendar control remains a separate button, independent of the title link", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const calendarButton = screen.getByRole("button", { name: /Add to calendar/i });
    expect(titleLink.contains(calendarButton)).toBe(false);
    expect(calendarButton.contains(titleLink)).toBe(false);
  });
});

describe("EventRow — Apple Calendar / ICS uses a real HTTP endpoint, not a data: URL (mobile fix, 2026-09-13)", () => {
  afterEach(cleanup);

  it("Apple Calendar / ICS points at the real per-event ICS route", () => {
    render(<EventRow event={makeEvent({ slug: "test-event" })} />);
    fireEvent.click(screen.getByRole("button", { name: /Add to calendar/i }));
    const icsLink = screen.getByRole("menuitem", { name: /Apple Calendar/i });
    expect(icsLink.getAttribute("href")).toBe("/events/test-event/calendar.ics");
    expect(icsLink.getAttribute("href")).not.toMatch(/^data:/);
  });

  it("Google Calendar and Outlook links remain unchanged by the ICS fix", () => {
    render(<EventRow event={makeEvent()} />);
    fireEvent.click(screen.getByRole("button", { name: /Add to calendar/i }));
    const google = screen.getByRole("menuitem", { name: /Google Calendar/i });
    const outlook = screen.getByRole("menuitem", { name: /Outlook/i });
    expect(google.getAttribute("href")).toContain("https://calendar.google.com/calendar/render");
    expect(outlook.getAttribute("href")).toContain("https://outlook.live.com/calendar/0/deeplink/compose");
  });
});

describe("EventRow — redundant artist preview suppression (Round 12)", () => {
  afterEach(cleanup);

  it("hides the lineup when a per-room lineup title already names every artist (2026-11-22)", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Black Box: TIMO MAAS, RYAN DANK, BALTZA · Red Box: KARINA LIN, ASLI",
          artists: ["TIMO MAAS", "RYAN DANK", "BALTZA", "KARINA LIN", "ASLI"],
        })}
      />,
    );
    expect(screen.queryByText("Lineup:")).toBeNull();
    expect(screen.getByText(/Black Box: TIMO MAAS/)).toBeTruthy();
  });

  it("keeps the grey artist preview when the title is a distinct showcase name", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "HYGGELIT SHOWCASE",
          artists: ["SOPHIE VAN HAYDEN", "NAIVA", "ONSBERG"],
        })}
      />,
    );
    expect(screen.getByText(/Sophie Van Hayden \/ Naiva \/ Onsberg/)).toBeTruthy();
  });

  it("renders no lineup text at all when the event has no artists", () => {
    render(<EventRow event={makeEvent({ title: "HYGGELIT SHOWCASE", artists: [] })} />);
    // Accessible-name match still excludes the decorative mobile arrow (see
    // the "mobile internal-navigation arrow" describe block) — only the
    // lineup itself is under test here.
    const titleLink = screen.getByRole("link", { name: "HYGGELIT SHOWCASE" });
    expect(titleLink.textContent).not.toContain("/");
    expect(titleLink.textContent?.startsWith("HYGGELIT SHOWCASE")).toBe(true);
  });
});

describe("EventRow — desktop title gets up to two lines, CTAs top-align with it (Round 12)", () => {
  afterEach(cleanup);

  it("allows the title link up to two lines on desktop instead of single-line truncation", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const classes = titleLink.className.split(/\s+/);
    expect(classes).toContain("sm:line-clamp-2");
    expect(classes).not.toContain("sm:truncate");
  });

  it("top-aligns the row's columns (date, title/meta, CTAs) on desktop instead of vertically centering them", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    const row = container.querySelector("li > div") as HTMLElement;
    const classes = row.className.split(/\s+/);
    expect(classes).toContain("sm:items-start");
    expect(classes).not.toContain("sm:items-center");
  });
});

describe("EventRow — three-level text hierarchy (Round 18: new secondary-strong grey)", () => {
  afterEach(cleanup);

  it("puts the supplementary lineup on the new secondary-strong grey, not the old muted secondary", () => {
    render(<EventRow event={makeEvent({ title: "Byhaven: Anything Everything", artists: ["Clara Andreis", "Jesper Olsen"] })} />);
    const lineup = screen.getByText(/Clara Andreis \/ Jesper Olsen/);
    expect(lineup.className).toContain("text-text-secondary-strong");
    expect(lineup.className.split(/\s+/)).not.toContain("text-text-secondary");
  });

  it("puts the venue link on the new secondary-strong grey, brighter than metadata", () => {
    render(<EventRow event={makeEvent()} />);
    const venueLink = screen.getByRole("link", { name: "Test Venue" });
    const classes = venueLink.className.split(/\s+/);
    expect(classes).toContain("text-text-secondary-strong");
    expect(classes).not.toContain("text-text-secondary");
  });

  it("keeps genre and time on the unchanged, more-muted metadata grey (text-text-tertiary)", () => {
    render(<EventRow event={makeEvent()} />);
    const genre = screen.getByText("Drum & Bass");
    expect(genre.className).toContain("text-text-tertiary");
    expect(genre.className).not.toContain("text-text-secondary-strong");
  });

  it("puts OFFICIAL EVENT / TICKETS links on the new secondary-strong grey", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://venue.example.com/event",
          ticketUrl: "https://billetto.dk/e/x",
        })}
      />,
    );
    const officialEvent = screen.getByText(/^Event ↗/);
    const tickets = screen.getByText(/Tickets/i);
    expect(officialEvent.className).toContain("text-text-secondary-strong");
    expect(tickets.className).toContain("text-text-secondary-strong");
  });

  it("keeps FREE off the links' secondary-strong grey", () => {
    render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null })} />);
    expect(screen.getByText("Free").className).not.toContain("text-text-secondary-strong");
  });
});

describe("EventRow — sold-out hides Tickets (public link-integrity rule, 2026-09-26)", () => {
  afterEach(cleanup);

  it("normal event + ticket URL -> Tickets shown", () => {
    render(<EventRow event={makeEvent({ ticketUrl: "https://billetto.dk/e/x", soldOut: false })} />);
    expect(screen.getByText(/^Tickets/i)).toBeTruthy();
  });

  it("sold-out event + ticket URL -> Tickets hidden", () => {
    render(<EventRow event={makeEvent({ ticketUrl: "https://billetto.dk/e/x", soldOut: true })} />);
    expect(screen.queryByText(/^Tickets/i)).toBeNull();
  });

  it("sold-out + Official event -> Official event still shown (only Tickets is suppressed)", () => {
    render(
      <EventRow
        event={makeEvent({
          officialEventUrl: "https://venue.example.com/event",
          ticketUrl: "https://billetto.dk/e/x",
          soldOut: true,
        })}
      />,
    );
    expect(screen.queryByText(/^Tickets/i)).toBeNull();
    expect(screen.getByText(/^Event ↗/)).toBeTruthy();
  });

  it("sold-out + no Official event -> no CTA link at all (consistent with the event-detail page's 'no primary CTA' outcome)", () => {
    render(<EventRow event={makeEvent({ officialEventUrl: null, ticketUrl: "https://billetto.dk/e/x", facebookUrl: null, soldOut: true })} />);
    expect(screen.queryByText(/^Tickets/i)).toBeNull();
    expect(screen.queryByText(/^Event ↗/)).toBeNull();
  });

  it("sold-out does not mutate the stored event data", () => {
    const input = makeEvent({
      officialEventUrl: "https://venue.example.com/event",
      ticketUrl: "https://billetto.dk/e/x",
      soldOut: true,
    });
    const snapshot = JSON.parse(JSON.stringify(input));
    render(<EventRow event={input} />);
    expect(input).toEqual(snapshot);
  });
});

describe("EventRow — public/internal status separation (dateChanged and timeChanged are internal-only; no public Rescheduled badge since 2026-11-14)", () => {
  afterEach(cleanup);

  it("shows no status text for a normal event", () => {
    render(<EventRow event={makeEvent()} />);
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
    expect(screen.queryByText(/Sold out/i)).toBeNull();
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
    expect(screen.queryByText(/Postponed/i)).toBeNull();
  });

  it("dateChanged alone renders no public status", () => {
    render(<EventRow event={makeEvent({ dateChanged: true })} />);
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
    expect(screen.queryByText(/Sold out/i)).toBeNull();
  });

  it("timeChanged alone renders no public status — internal same-day correction only", () => {
    render(<EventRow event={makeEvent({ timeChanged: true })} />);
    expect(screen.queryByText(/Time changed/i)).toBeNull();
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
    expect(screen.queryByText(/Sold out/i)).toBeNull();
  });

  it("dateChanged + timeChanged together render no Rescheduled and no Time changed status", () => {
    render(<EventRow event={makeEvent({ dateChanged: true, timeChanged: true })} />);
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
    expect(screen.queryByText(/Time changed/i)).toBeNull();
  });

  it("cancelled renders no public badge (admin unpublish/cancellation safety, 2026-09-06) — a cancelled event is taken down entirely via admin unpublish, never shown live with a badge", () => {
    render(<EventRow event={makeEvent({ cancelled: true })} />);
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
  });

  it("soldOut still renders SOLD OUT", () => {
    render(<EventRow event={makeEvent({ soldOut: true })} />);
    expect(screen.getByText("Sold out")).toBeTruthy();
  });

  it("postponed renders POSTPONED", () => {
    render(<EventRow event={makeEvent({ postponed: true })} />);
    expect(screen.getByText("Postponed")).toBeTruthy();
  });

  it("cancelled + dateChanged: no Cancelled and no Rescheduled badge", () => {
    render(<EventRow event={makeEvent({ cancelled: true, dateChanged: true, timeChanged: true })} />);
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
  });

  it("cancelled + postponed: cancelled contributes no badge, Postponed still renders (cancelled no longer suppresses it)", () => {
    render(<EventRow event={makeEvent({ cancelled: true, postponed: true })} />);
    expect(screen.queryByText(/Cancelled/i)).toBeNull();
    expect(screen.getByText("Postponed")).toBeTruthy();
  });

  it("soldOut + dateChanged shows SOLD OUT only, no RESCHEDULED", () => {
    render(<EventRow event={makeEvent({ soldOut: true, dateChanged: true, timeChanged: true })} />);
    expect(screen.getByText("Sold out")).toBeTruthy();
    expect(screen.queryByText(/Rescheduled/i)).toBeNull();
  });

  it("FREE is unaffected by internal dateChanged/timeChanged noise", () => {
    render(
      <EventRow
        event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null, dateChanged: true, timeChanged: true })}
      />,
    );
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.queryByText(/Date changed/i)).toBeNull();
  });

  it("POSTPONED uses the existing status-bad red tone; SOLD OUT uses the shared purple access-status look", () => {
    render(<EventRow event={makeEvent({ postponed: true, soldOut: true })} />);
    const postponed = screen.getByText("Postponed");
    const soldOut = screen.getByText("Sold out");
    expect(postponed.className).toContain("text-status-bad");
    expect(soldOut.className).not.toContain("text-status-bad");
    expect(soldOut.className).not.toContain("text-status-warn");
    expect(soldOut.className).toContain("text-accent-strong");
  });
});

describe("EventRow — sub-venue title cleanup (Pumpehuset Byhaven / Culture Box rooms)", () => {
  afterEach(cleanup);

  it("strips the Byhaven prefix from a Pumpehuset event's displayed title", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Byhaven: Love.Rave",
          venue: { ...VENUE, name: "Pumpehuset" },
          artists: [],
        })}
      />,
    );
    expect(screen.getByRole("link", { name: "Love.Rave" })).toBeTruthy();
    expect(screen.queryByText(/Byhaven:/)).toBeNull();
  });

  it("strips Culture Box room prefixes from a two-room event's displayed title", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Black Box: TECHNO SPECIAL · Red Box: HOUSE SPECIAL",
          venue: { ...VENUE, name: "Culture Box" },
          artists: [],
        })}
      />,
    );
    expect(screen.getByText(/TECHNO SPECIAL, HOUSE SPECIAL/)).toBeTruthy();
    expect(screen.queryByText(/Black Box:/)).toBeNull();
    expect(screen.queryByText(/Red Box:/)).toBeNull();
  });

  it("leaves a title with the same wording unchanged at a venue the rule doesn't apply to", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Byhaven: Love.Rave",
          venue: { ...VENUE, name: "Test Venue" },
          artists: [],
        })}
      />,
    );
    expect(screen.getByText(/Byhaven: Love\.Rave/)).toBeTruthy();
  });
});

describe("EventRow — Byhaven sub-venue context in listing metadata (real Production examples)", () => {
  afterEach(cleanup);

  it("shows 'Pumpehuset · Byhaven · Techno' exactly once for a genuine Byhaven event", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Byhaven: Anything Everything Sensommerfest",
          artists: ["Blikfang"],
          subgenres: ["techno"] as GenreSlug[],
          venue: { ...VENUE, name: "Pumpehuset", slug: "pumpehuset" },
        })}
      />,
    );
    expect(screen.getByRole("link", { name: /^Anything Everything Sensommerfest/ })).toBeTruthy();
    expect(screen.queryByText(/Byhaven:/)).toBeNull();
    expect(screen.getByText(/Blikfang/)).toBeTruthy();
    const byhaven = screen.getByText("Byhaven");
    expect(screen.queryAllByText("Byhaven")).toHaveLength(1);
    const venueLink = screen.getByRole("link", { name: "Pumpehuset" });
    const genre = screen.getByText("Techno");
    // Byhaven sits between the venue link and the genre, same metadata row.
    expect(venueLink.compareDocumentPosition(byhaven) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(byhaven.compareDocumentPosition(genre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the same 'Byhaven' context for another real Byhaven title (Love.Rave)", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Byhaven: Love.Rave",
          venue: { ...VENUE, name: "Pumpehuset", slug: "pumpehuset" },
        })}
      />,
    );
    expect(screen.getByText("Byhaven")).toBeTruthy();
  });

  it("shows no Byhaven context for a normal Pumpehuset event (WITCHZ)", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "WITCHZ",
          subgenres: ["techno"] as GenreSlug[],
          venue: { ...VENUE, name: "Pumpehuset", slug: "pumpehuset" },
        })}
      />,
    );
    expect(screen.queryByText("Byhaven")).toBeNull();
    expect(screen.getByRole("link", { name: "Pumpehuset" })).toBeTruthy();
    expect(screen.getByText("Techno")).toBeTruthy();
  });

  it("never shows Byhaven for a non-Pumpehuset venue, even with matching title text (no regression)", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Byhaven: Love.Rave",
          venue: { ...VENUE, name: "Culture Box", slug: "culture-box" },
        })}
      />,
    );
    expect(screen.queryByText("Byhaven")).toBeNull();
  });
});

describe("EventRow — multi-day event date-range display", () => {
  afterEach(cleanup);

  it("shows a single date for a same-day event", () => {
    render(
      <EventRow
        event={makeEvent({ startDatetime: "2026-08-10T18:00:00.000Z", endDatetime: "2026-08-10T21:00:00.000Z" })}
      />,
    );
    expect(screen.getByText("MON 10 AUG")).toBeTruthy();
  });

  it("shows the start date only for a normal overnight event ending the next Copenhagen calendar day", () => {
    render(
      <EventRow
        event={makeEvent({ startDatetime: "2026-10-09T20:00:00.000Z", endDatetime: "2026-10-10T04:00:00.000Z" })}
      />,
    );
    expect(screen.getByText("FRI 9 OCT")).toBeTruthy();
    expect(screen.queryByText("FRI 9 OCT – SAT 10 OCT")).toBeNull();
  });

  it("shows the full date range for a true multi-day event (2+ Copenhagen calendar days later)", () => {
    render(
      <EventRow
        event={makeEvent({ startDatetime: "2026-10-09T20:00:00.000Z", endDatetime: "2026-10-11T03:00:00.000Z" })}
      />,
    );
    expect(screen.getByText("FRI 9 OCT – SUN 11 OCT")).toBeTruthy();
  });

  it("falls back to a single date when there is no end datetime", () => {
    render(<EventRow event={makeEvent({ startDatetime: "2026-10-09T20:00:00.000Z", endDatetime: null })} />);
    expect(screen.getByText("FRI 9 OCT")).toBeTruthy();
  });
});

describe("EventRow — homepage VIDEO indicator (event-detail CTA hierarchy + homepage video indicator work, 2026-09-26; made clickable, mobile/video affordance polish 2026-09-26; deep-links to the Artist Preview section, 2026-09-26)", () => {
  afterEach(cleanup);

  it("shows the VIDEO indicator when hasArtistPreview is true", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    expect(screen.getByText("Video")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to artist preview video for Test Event" })).toBeTruthy();
  });

  it("shows no VIDEO indicator when hasArtistPreview is false", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: false }} />);
    expect(screen.queryByText("Video")).toBeNull();
    expect(screen.queryByRole("link", { name: /Go to artist preview video for/ })).toBeNull();
  });

  it("shows no VIDEO indicator when hasArtistPreview is absent (e.g. the venue page, which doesn't compute it) — safe default, no regression", () => {
    render(<EventRow event={makeEvent()} />);
    expect(screen.queryByText("Video")).toBeNull();
  });

  it("deep-links to the event detail page's #video anchor, not the plain event URL, and navigates in the same tab", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(videoLink.tagName).toBe("A");
    expect(videoLink.getAttribute("href")).toBe("/events/test-event#video");
    // Same-tab navigation: no target attribute (unlike the external Official
    // event/Tickets/Source links, which always open in a new tab).
    expect(videoLink.getAttribute("target")).toBeNull();
    expect(videoLink.getAttribute("rel")).toBeNull();
  });

  it("normal event-title/event-row navigation still goes to the plain event URL, with no #video suffix — only the VIDEO indicator deep-links", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const titleLink = screen.getByRole("link", { name: "Test Event" });
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(titleLink.getAttribute("href")).toBe("/events/test-event");
    expect(videoLink.getAttribute("href")).toBe("/events/test-event#video");
    expect(videoLink.getAttribute("href")).not.toBe(titleLink.getAttribute("href"));
  });

  it("uses no external-link icon (↗) — it never leaves the site", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(videoLink.textContent).not.toContain("↗");
  });

  it("the accessible label uses the actual (cleaned) event title dynamically", () => {
    render(
      <EventRow
        event={{ ...makeEvent({ title: "Warehouse Night" }), hasArtistPreview: true }}
      />,
    );
    expect(screen.getByRole("link", { name: "Go to artist preview video for Warehouse Night" })).toBeTruthy();
  });

  it("is a sibling of the title link, not nested inside it — no nested-link markup, no duplicate/conflicting click handlers, and title navigation is unaffected", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const titleLink = screen.getByRole("link", { name: "Test Event" });
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(titleLink.contains(videoLink)).toBe(false);
    expect(videoLink.contains(titleLink)).toBe(false);
    expect(titleLink.getAttribute("href")).toBe("/events/test-event");
  });

  it("is a plain anchor with no click handler / no tabIndex override — ordinary keyboard/focus behavior, no JS-driven scrolling", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(videoLink.getAttribute("tabindex")).toBeNull();
    expect(videoLink.getAttribute("onclick")).toBeNull();
    expect(videoLink.getAttribute("role")).toBeNull();
  });

  it("renders no YouTube-branded element — no logo, no thumbnail image", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("sits in the same metadata row as venue/genre, not a separate new row element", () => {
    render(
      <EventRow
        event={{ ...makeEvent({ subgenres: ["drum-and-bass"] as GenreSlug[] }), hasArtistPreview: true }}
      />,
    );
    const venueLink = screen.getByRole("link", { name: "Test Venue" });
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    // Same flex-wrap metadata container, not a sibling block/new row (the
    // venue's mobile-only group wrapper is display:contents at sm).
    expect((venueLink.parentElement as HTMLElement).className).toContain("sm:contents");
    // VIDEO's own wrapper is the mobile Calendar unit, also display:contents at sm.
    expect((videoLink.parentElement as HTMLElement).className).toContain("sm:contents");
    expect(venueLink.parentElement?.parentElement).toBe(videoLink.parentElement?.parentElement);
  });

  it("preserves the badge's visual appearance as closely as possible — same outlined pill, accent play glyph, no new button styling", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    expect(videoLink.className).toContain("border");
    expect(videoLink.className).toContain("rounded-full");
    expect(videoLink.className).not.toContain("bg-accent");
    const glyph = videoLink.querySelector("span");
    expect(glyph?.className).toContain("text-accent");
  });
});

describe("EventRow — AUDIO indicator (venue-provided SoundCloud links)", () => {
  afterEach(cleanup);

  const PILOT_EVENT_ID = "e-bf9d6551";
  const PILOT_ARTISTS = ["TIM ANDRESEN", "REXIE LEX"];
  const withAudio = (overrides: Parameters<typeof makeEvent>[0] = {}) => ({ ...makeEvent(overrides), hasAudioLinks: true });

  it("shows the AUDIO indicator when the listing page says the event has links", () => {
    render(<EventRow event={withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS })} />);
    expect(screen.getByText("Audio")).toBeTruthy();
    expect(screen.queryByText("Soundcloud")).toBeNull();
    expect(screen.getByRole("link", { name: "Go to audio links for Test Event" })).toBeTruthy();
  });

  it("shows no AUDIO indicator when hasAudioLinks is false or unset", () => {
    render(<EventRow event={{ ...makeEvent({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS }), hasAudioLinks: false }} />);
    expect(screen.queryByText("Audio")).toBeNull();
    cleanup();
    render(<EventRow event={makeEvent({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS })} />);
    expect(screen.queryByText("Audio")).toBeNull();
  });

  it("deep-links to the event detail page's #soundcloud anchor, not the plain event URL, and navigates in the same tab", () => {
    render(<EventRow event={withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS })} />);
    const link = screen.getByRole("link", { name: "Go to audio links for Test Event" });
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/events/test-event#soundcloud");
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("rel")).toBeNull();
  });

  it("never links directly to soundcloud.com from the overview", () => {
    render(<EventRow event={withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS })} />);
    const link = screen.getByRole("link", { name: "Go to audio links for Test Event" });
    expect(link.getAttribute("href")).not.toContain("soundcloud.com");
  });

  it("keeps the music-note glyph", () => {
    render(<EventRow event={withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS })} />);
    const link = screen.getByRole("link", { name: "Go to audio links for Test Event" });
    expect(link.textContent).toContain("♫");
  });

  it("can render alongside the VIDEO indicator as siblings in the same metadata row", () => {
    render(
      <EventRow event={{ ...withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS }), hasArtistPreview: true }} />,
    );
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    const audioLink = screen.getByRole("link", { name: "Go to audio links for Test Event" });
    // VIDEO sits in the mobile Calendar unit (display:contents at sm), AUDIO directly in the row.
    expect((videoLink.parentElement as HTMLElement).className).toContain("sm:contents");
    expect(videoLink.parentElement?.parentElement).toBe(audioLink.parentElement);
  });

  it("matches the VIDEO badge's pill styling exactly (same border/rounded shape/size/spacing, no filled-accent treatment)", () => {
    render(<EventRow event={{ ...withAudio({ id: PILOT_EVENT_ID, artists: PILOT_ARTISTS }), hasArtistPreview: true }} />);
    const videoLink = screen.getByRole("link", { name: "Go to artist preview video for Test Event" });
    const audioLink = screen.getByRole("link", { name: "Go to audio links for Test Event" });
    expect(audioLink.className).toBe(videoLink.className);
  });
});

describe("EventRow — lineup with a discreet LINEUP text label (2026-11-12)", () => {
  afterEach(cleanup);

  const SHOWCASE = { title: "HYGGELIT SHOWCASE", artists: ["SOPHIE VAN HAYDEN", "NAIVA", "ONSBERG"] };
  const LINEUP_TEXT = "Sophie Van Hayden / Naiva / Onsberg";
  const cls = (el: Element) => el.className.split(/\s+/);

  it("renders the lineup outside the title link, directly after the title row, so the link's name is the title alone", () => {
    render(<EventRow event={makeEvent(SHOWCASE)} />);
    const titleLink = screen.getByRole("link", { name: "HYGGELIT SHOWCASE" });
    const lineup = screen.getByText(LINEUP_TEXT);
    expect(titleLink.contains(lineup)).toBe(false);
    expect(titleLink.nextElementSibling).toBe(lineup);
    expect(lineup.tagName).toBe("P");
    expect(lineup.textContent).toBe(`Lineup: ${LINEUP_TEXT}`);
  });

  it("mobile: LINEUP: inherits the lineup's own size, weight and grey; desktop: inline purple semibold — colon on both", () => {
    render(<EventRow event={makeEvent(SHOWCASE)} />);
    const label = screen.getByText("Lineup:");
    const classes = cls(label);
    // Nothing un-prefixed besides uppercase, so on mobile it matches the artists exactly.
    expect(classes.filter((c) => !c.startsWith("sm:"))).toEqual(["uppercase"]);
    expect(classes).toEqual(expect.arrayContaining(["sm:text-accent", "sm:font-semibold", "sm:mr-1"]));
    expect(label.className).not.toMatch(/\b(bg-|border|rounded)/);
  });

  it("keeps the lineup's sizes and grey, and never clamps it", () => {
    render(<EventRow event={makeEvent(SHOWCASE)} />);
    const classes = cls(screen.getByText(LINEUP_TEXT));
    expect(classes).toEqual(expect.arrayContaining(["text-[12.5px]", "sm:text-[14px]", "leading-snug", "text-text-secondary-strong", "break-words"]));
    expect(classes.some((c) => c.includes("line-clamp") || c.includes("truncate"))).toBe(false);
  });

  it("renders no lineup line when there are no artists", () => {
    const { container } = render(<EventRow event={makeEvent({ title: "HYGGELIT SHOWCASE", artists: [] })} />);
    // Neither layout renders a lineup paragraph (the mobile layout's only <p> is its genre line).
    expect(container.querySelector("li > div:first-child p")).toBeNull();
    expect([...container.querySelectorAll("[data-mobile-only] p")].map((p) => p.textContent)).toEqual(["Drum & Bass"]);
    expect(screen.queryByText("Lineup:")).toBeNull();
  });

  it("hides the lineup line when it is the same as the event title (2026-11-22)", () => {
    render(<EventRow event={makeEvent({ title: "Blikfang", artists: ["Blikfang"] })} />);
    expect(screen.getByRole("link", { name: "Blikfang" })).toBeTruthy();
    expect(screen.queryByText("Lineup:")).toBeNull();
  });

  it("hides a multi-artist lineup that only repeats the title, ignoring case and separators", () => {
    render(<EventRow event={makeEvent({ title: "BEN KLOCK & MARCEL DETTMANN", artists: ["Ben Klock", "Marcel Dettmann"] })} />);
    expect(screen.queryByText("Lineup:")).toBeNull();
  });

  it("hides the lineup when the title names every artist among other words", () => {
    render(<EventRow event={makeEvent({ title: "Blikfang presents: Blikfang", artists: ["Blikfang"] })} />);
    expect(screen.queryByText("Lineup:")).toBeNull();
  });

  it("hides the lineup for the real Culture Box two-room event despite b2b notation, and shows the comma title", () => {
    render(
      <EventRow
        event={makeEvent({
          title: "Black Box: STEAMBOI, KARDINAL BERTRAM, LMN · Red Box: QWENTY, OOOPS, avoN, SANDY P, MADITATION, VALENTINA, SILK!",
          artists: ["STEAMBOI", "KARDINAL BERTRAM", "LMN", "QWENTY b2b OOOPS", "avoN", "SANDY P b2b MADITATION b2b VALENTINA", "SILK!"],
          venue: { ...VENUE, name: "Culture Box", slug: "culture-box" },
        })}
      />,
    );
    // Display casing (2026-11-25): verified spellings (steamboi, LMN, avoN), default casing for the rest.
    expect(screen.getByRole("link", { name: "steamboi, Kardinal Bertram, LMN, Qwenty, Ooops, avoN, Sandy P, Maditation, Valentina, Silk!" })).toBeTruthy();
    expect(screen.queryByText("Lineup:")).toBeNull();
  });

  it("desktop: tightens the title-to-venue gap only when no lineup is shown (2026-12-27)", () => {
    const metadataClasses = (overrides: Parameters<typeof makeEvent>[0]) => {
      const { container } = render(<EventRow event={{ ...makeEvent(overrides), hasAudioLinks: true }} />);
      const badge = container.querySelector('li > div:first-child a[href$="#soundcloud"]')!;
      const row = badge.closest("div")!;
      const result = { row: cls(row), badge: cls(badge) };
      cleanup();
      return result;
    };
    const withLineup = metadataClasses(SHOWCASE);
    expect(withLineup.row).toEqual(expect.arrayContaining(["sm:mt-1", "sm:items-center"]));
    expect(withLineup.badge).not.toContain("sm:-mt-[1.67px]");
    for (const overrides of [{ title: "Blikfang", artists: ["Blikfang"] }, { title: "Open Decks", artists: [] }]) {
      const without = metadataClasses(overrides);
      expect(without.row).toEqual(expect.arrayContaining(["sm:mt-[3px]", "sm:items-start"]));
      expect(without.row).not.toContain("sm:mt-1");
      expect(without.badge).toContain("sm:-mt-[1.67px]");
    }
  });

  it("keeps the lineup, in its official spelling, when one artist is missing from the title", () => {
    render(<EventRow event={makeEvent({ title: "QWENTY", artists: ["QWENTY b2b OOOPS", "avoN"] })} />);
    expect(screen.getByText("QWENTY b2b OOOPS / avoN", { exact: false })).toBeTruthy();
  });
});

describe("EventRow — mobile restructure, desktop unchanged (2026-11-12)", () => {
  afterEach(cleanup);

  const cls = (el: Element) => el.className.split(/\s+/);
  const orderOf = (el: Element) => cls(el).find((c) => /^-?order-/.test(c));

  it("orders mobile info as date (+ status) → title → genres → lineup → venue → actions → video/audio", () => {
    const { container } = render(
      <EventRow
        event={{
          ...makeEvent({ title: "HYGGELIT SHOWCASE", artists: ["NAIVA", "ONSBERG"], subgenres: ["techno"] as GenreSlug[] }),
          hasArtistPreview: true,
          hasAudioLinks: true,
          soldOut: true,
        }}
      />,
    );
    const row = container.querySelector("li > div") as HTMLElement;
    expect(orderOf(row.firstElementChild as Element)).toBe("-order-6");
    // SOLD OUT lives in the date column: beside the time on mobile, below it on desktop.
    const soldOutWrap = screen.getByText("Sold out").parentElement as HTMLElement;
    expect(soldOutWrap.parentElement).toBe(row.firstElementChild);
    expect(orderOf(screen.getByRole("link", { name: "HYGGELIT SHOWCASE" }))).toBe("-order-5");
    expect(orderOf(screen.getByText("Techno").closest("span") as Element)).toBe("-order-4");
    expect(orderOf(screen.getByText("Naiva / Onsberg"))).toBe("-order-3");
    expect(orderOf(screen.getByRole("link", { name: "Test Venue" }).parentElement as Element)).toBe("-order-1");
    expect(orderOf(screen.getByRole("link", { name: /artist preview video/ }))).toBe("order-1");
    expect(orderOf(screen.getByRole("link", { name: /audio links/ }))).toBe("order-1");
  });

  it("flattens the inner containers only below sm, so desktop keeps its three columns", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    const row = container.querySelector("li > div") as HTMLElement;
    expect(cls(row)).toEqual(expect.arrayContaining(["flex-wrap", "sm:flex-nowrap", "sm:items-start", "sm:gap-5"]));
    const [, middle, actions] = Array.from(row.children);
    expect(cls(middle)).toEqual(expect.arrayContaining(["contents", "sm:block", "sm:min-w-0", "sm:flex-1"]));
    expect(cls(actions)).toEqual(expect.arrayContaining(["contents", "sm:flex", "sm:shrink-0"]));
  });

  it("colours genres in the muted accent purple on mobile, keeping the tertiary grey on desktop", () => {
    render(<EventRow event={makeEvent({ subgenres: ["house"] as GenreSlug[] })} />);
    const classes = cls(screen.getByText("House").closest("span") as Element);
    expect(classes).toEqual(expect.arrayContaining(["text-accent-dim", "sm:text-text-tertiary", "uppercase"]));
    expect(classes.some((c) => c.startsWith("bg-") || c.startsWith("border"))).toBe(false);
  });

  it("draws no internal divider inside an event (2026-11-21)", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    expect(container.querySelector("[aria-hidden].h-px")).toBeNull();
  });

  it("hides the metadata · separators on mobile except between venue and sub-venue", () => {
    render(
      <EventRow
        event={{
          ...makeEvent({ title: "Byhaven: Anything Everything", subgenres: ["techno"] as GenreSlug[], venue: { ...VENUE, name: "Pumpehuset", slug: "pumpehuset" } }),
          hasArtistPreview: true,
        }}
      />,
    );
    const seps = screen.getAllByText("·", { selector: "span[aria-hidden]" });
    const mobileVisible = seps.filter((s) => !cls(s).includes("hidden"));
    expect(mobileVisible).toHaveLength(1);
    expect(mobileVisible[0].nextElementSibling?.textContent).toBe("Byhaven");
  });

  it("keeps the mobile → arrow a plain right arrow, never a diagonal one", () => {
    render(<EventRow event={makeEvent()} />);
    const titleLink = screen.getByRole("link", { name: /Test Event/ });
    const arrow = titleLink.querySelector("span[aria-hidden='true']");
    expect(arrow?.textContent?.trim()).toBe("\u2192");
  });
});

describe("EventRow — mobile bottom section: venue + actions (2026-11-12)", () => {
  afterEach(cleanup);
  const cls = (el: Element) => el.className.split(/\s+/);

  it("opens the venue with a discreet pin icon (mobile only) in the muted grey", () => {
    render(<EventRow event={makeEvent()} />);
    const group = screen.getByRole("link", { name: "Test Venue" }).parentElement as HTMLElement;
    const pin = group.querySelector("svg") as SVGElement;
    expect(pin.getAttribute("aria-hidden")).toBe("true");
    expect(pin.getAttribute("class")).toContain("text-text-tertiary");
    expect(pin.getAttribute("class")).toContain("sm:hidden");
    expect(group.firstElementChild).toBe(pin);
  });

  it("gives the venue its own mobile line, with the actions grouped below it", () => {
    render(<EventRow event={makeEvent({ ticketUrl: "https://example.com/t" })} />);
    const group = screen.getByRole("link", { name: "Test Venue" }).parentElement as Element;
    expect(cls(group)).toEqual(expect.arrayContaining(["-order-1", "min-w-0", "basis-full", "sm:contents"]));
    expect(cls(group)).not.toContain("grow");
  });

  it("flows venue → Official event → Tickets → Calendar → Video → Audio as separate, non-breaking units", () => {
    render(
      <EventRow
        event={{
          ...makeEvent({ officialEventUrl: "https://example.com/e", ticketUrl: "https://example.com/t" }),
          hasArtistPreview: true,
          hasAudioLinks: true,
        }}
      />,
    );
    const official = screen.getByRole("link", { name: /^Event\b/ });
    const tickets = screen.getByRole("link", { name: /Tickets/ });
    for (const link of [official, tickets]) {
      expect(cls(link)).toEqual(expect.arrayContaining(["-order-1", "whitespace-nowrap", "sm:order-none", "sm:whitespace-normal"]));
    }
    const group = official.parentElement as HTMLElement;
    expect(cls(group)).toContain("contents");
    expect(cls(group)).not.toContain("basis-full");
    // No line-break elements anywhere in the bottom section.
    expect(document.querySelectorAll("span.h-0.basis-full")).toHaveLength(0);
  });

  it("renders no link row at all when there are no external links", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    expect(screen.queryByRole("link", { name: /^Event\b|Tickets/ })).toBeNull();
    const calendar = screen.getAllByRole("button", { name: /calendar/i })[1].closest("div") as HTMLElement;
    expect(calendar.previousElementSibling).toBeNull();
  });

  it("keeps one discreet between-event line; the desktop row renders only from sm (2026-11-24)", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    const li = container.querySelector("li") as HTMLElement;
    expect(cls(li)).toEqual(["border-b", "border-border", "last:border-b-0"]);
    const row = li.firstElementChild as HTMLElement;
    expect(cls(row)).toEqual(expect.arrayContaining(["hidden", "sm:flex", "py-2.5", "sm:py-3.5"]));
    expect(cls(li.lastElementChild as HTMLElement)).toEqual(expect.arrayContaining(["sm:hidden"]));
  });

  it("de-emphasises Official event/Tickets on mobile with an enlarged tap area; desktop styling unchanged", () => {
    render(<EventRow event={makeEvent({ officialEventUrl: "https://example.com/e", ticketUrl: "https://example.com/t" })} />);
    for (const name of [/^Event\b/, /Tickets/]) {
      const c = cls(screen.getByRole("link", { name }));
      expect(c).toEqual(expect.arrayContaining(["text-[11px]", "sm:text-xs", "text-text-secondary", "sm:text-text-secondary-strong", "before:absolute", "sm:before:hidden"]));
    }
  });
});

describe("EventRow — SOLD OUT in the title's white (2026-11-12)", () => {
  afterEach(cleanup);
  const cls = (el: Element) => el.className.split(/\s+/);

  it("renders SOLD OUT, FREE and FREE BEFORE with one shared badge: centred 18px box, purple frame, muted background", () => {
    const shared = ["border", "border-accent-dim", "bg-accent/10", "text-accent-strong", "h-[18px]", "items-center", "justify-center", "leading-none", "text-[10px]", "rounded-[4px]"];
    const sold = render(<EventRow event={makeEvent({ soldOut: true })} />);
    expect(cls(screen.getByText("Sold out"))).toEqual(expect.arrayContaining(shared));
    sold.unmount();
    const free = render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null })} />);
    expect(cls(screen.getByText("Free"))).toEqual(expect.arrayContaining(shared));
    free.unmount();
    render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, description: "Free till 23:00" })} />);
    expect(cls(screen.getByRole("button", { name: "Free before" }))).toEqual(expect.arrayContaining(shared));
  });

  it("leaves other statuses' styling unchanged", () => {
    render(<EventRow event={makeEvent({ postponed: true })} />);
    expect(cls(screen.getByText("Postponed"))).toEqual(expect.arrayContaining(["border-status-bad/40", "text-status-bad"]));
  });

  it("puts every status badge in the date column, after the time", () => {
    const { container } = render(<EventRow event={makeEvent({ soldOut: true, postponed: true })} />);
    const dateCol = (container.querySelector("li > div") as HTMLElement).firstElementChild as HTMLElement;
    for (const label of ["Postponed", "Sold out"]) {
      const wrap = screen.getByText(label).parentElement as HTMLElement;
      expect(wrap.parentElement).toBe(dateCol);
      expect(cls(wrap)).toEqual(["sm:mt-1"]);
    }
    expect(dateCol.className).toContain("sm:flex-col");
  });
});

describe("EventRow — mobile calendar pill and grouping (2026-11-12)", () => {
  afterEach(cleanup);
  const cls = (el: Element) => el.className.split(/\s+/);

  it("styles the calendar button as the same outlined pill as VIDEO/AUDIO on mobile, original button at sm", () => {
    render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true }} />);
    // Two instances with media (mobile copy + desktop one; CSS shows one per breakpoint).
    const [button] = screen.getAllByRole("button", { name: "Add to calendar" });
    const video = screen.getByRole("link", { name: /artist preview video/ });
    const shared = ["inline-flex", "items-center", "gap-1", "rounded-full", "border", "border-border-strong", "px-1.5", "py-0.5", "text-[10px]", "font-semibold", "uppercase", "tracking-wide", "text-text-tertiary"];
    expect(cls(button)).toEqual(expect.arrayContaining(shared));
    expect(cls(video)).toEqual(expect.arrayContaining(shared));
    expect(cls(button)).toEqual(
      expect.arrayContaining(["sm:min-h-[2.25rem]", "sm:rounded", "sm:px-2.5", "sm:py-1", "sm:text-[11px]", "sm:font-medium", "sm:normal-case", "sm:tracking-normal"]),
    );
    // Short visible label on mobile only; the accessible name stays "Add to calendar".
    expect(screen.getAllByText("Calendar")[0].className).toBe("sm:hidden");
  });

  it("binds the last external link to Calendar in one non-wrapping unit", () => {
    render(<EventRow event={makeEvent({ officialEventUrl: "https://example.com/e", ticketUrl: "https://example.com/t" })} />);
    const tickets = screen.getByRole("link", { name: /Tickets/ });
    const official = screen.getByRole("link", { name: /^Event\b/ });
    const unit = tickets.parentElement as HTMLElement;
    expect(cls(unit)).toEqual(["inline-flex", "items-center", "gap-x-4", "sm:contents"]);
    expect(unit.contains(screen.getByRole("button", { name: "Add to calendar" }))).toBe(true);
    expect(unit.contains(official)).toBe(false);
    // Items outside the link group carry its typography themselves.
    expect(cls(tickets)).toEqual(expect.arrayContaining(["text-[11px]", "sm:text-xs", "font-medium", "uppercase", "tracking-wide"]));
  });

  it("does not bind when Video/Audio follow Calendar — links then fill the line by width alone", () => {
    render(
      <EventRow
        event={{ ...makeEvent({ officialEventUrl: "https://example.com/e", ticketUrl: "https://example.com/t" }), hasAudioLinks: true }}
      />,
    );
    const unit = screen.getByRole("link", { name: /Tickets/ }).parentElement as HTMLElement;
    expect(cls(unit)).toEqual(["contents", "sm:contents"]);
  });

  it("binds the last link (not FREE, which sits with the date) to Calendar", () => {
    render(<EventRow event={makeEvent({ priceFrom: 0, ticketUrl: null, residentAdvisorUrl: null, officialEventUrl: "https://example.com/e" })} />);
    const unit = screen.getByText(/^Event ↗/).parentElement as HTMLElement;
    expect(unit.contains(screen.getByRole("button", { name: "Add to calendar" }))).toBe(true);
    expect(unit.contains(screen.getByText("Free"))).toBe(false);
  });
});

describe("EventRow — mobile Calendar wraps together with the first media badge (2026-11-13)", () => {
  afterEach(cleanup);
  const cls = (el: Element) => el.className.split(/\s+/);

  it("with VIDEO: a mobile-only Calendar is bound to VIDEO; the actions-column Calendar is desktop-only", () => {
    render(<EventRow event={{ ...makeEvent({ ticketUrl: "https://example.com/t" }), hasArtistPreview: true, hasAudioLinks: true }} />);
    const [mobileCal, desktopCal] = screen.getAllByRole("button", { name: "Add to calendar" });
    const video = screen.getByRole("link", { name: /artist preview video/ });
    const unit = video.parentElement as HTMLElement;
    expect(cls(unit)).toEqual(["order-1", "inline-flex", "items-center", "gap-x-4", "sm:contents"]);
    expect(unit.contains(mobileCal)).toBe(true);
    expect(cls(mobileCal.closest("div")?.parentElement as Element)).toEqual(["flex", "sm:hidden"]);
    expect(cls(desktopCal.closest("div")?.parentElement as Element)).toEqual(["hidden", "sm:contents"]);
    // AUDIO follows freely, outside the unit.
    expect(unit.contains(screen.getByRole("link", { name: /audio links/ }))).toBe(false);
    // Tickets is no longer bound to Calendar when media follow.
    expect(cls(screen.getByRole("link", { name: /Tickets/ }).parentElement as Element)).toEqual(["contents", "sm:contents"]);
  });

  it("with AUDIO only: the mobile Calendar is bound to AUDIO", () => {
    render(<EventRow event={{ ...makeEvent(), hasAudioLinks: true }} />);
    const [mobileCal] = screen.getAllByRole("button", { name: "Add to calendar" });
    const audio = screen.getByRole("link", { name: /audio links/ });
    expect((audio.parentElement as HTMLElement).contains(mobileCal)).toBe(true);
  });

  it("without media: a single Calendar, no mobile copy", () => {
    render(<EventRow event={makeEvent({ ticketUrl: "https://example.com/t" })} />);
    expect(screen.getAllByRole("button", { name: "Add to calendar" })).toHaveLength(1);
  });
});

describe("EventRow — mobile layout (2026-11-24 redesign)", () => {
  afterEach(cleanup);
  const cls = (el: Element) => el.className.split(/\s+/);
  const mobile = (c: HTMLElement) => c.querySelector("[data-mobile-only]") as HTMLElement;
  // The mobile layout is display:none in the desktop-viewport test setup; query it with hidden: true / ignore: false.
  const opts = { hidden: true } as const;

  const FULL = {
    ...makeEvent({
      title: "Module X Moodyverse",
      artists: ["Baime", "Fred Lenix", "Denes Toth"],
      subgenres: ["techno", "house"] as GenreSlug[],
      officialEventUrl: "https://venue.example.com/event",
      ticketUrl: "https://billetto.dk/e/x",
    }),
    hasArtistPreview: true,
    hasAudioLinks: true,
  };

  it("renders time + venue on one line, the 19px title, purple genre text and the full 17px lineup", () => {
    const { container } = render(<EventRow event={FULL} />);
    const m = mobile(container);
    const meta = m.firstElementChild as HTMLElement;
    expect(cls(meta)).toEqual(expect.arrayContaining(["flex", "font-mono", "text-[13px]"]));
    expect(within(meta).getByRole("link", { name: "Test Venue", ...opts }).getAttribute("href")).toBe("/venues/test-venue");
    const title = within(m).getByRole("link", { name: "Module X Moodyverse", ...opts });
    expect(title.getAttribute("href")).toBe("/events/test-event");
    expect(cls(title)).toEqual(expect.arrayContaining(["text-[19px]", "leading-[25px]", "font-bold"]));
    // The arrow is inline after the title's last word, bound to it (nowrap), not pinned to the margin.
    const tail = title.lastElementChild as HTMLElement;
    expect(cls(tail)).toContain("whitespace-nowrap");
    expect(tail.textContent).toBe("Moodyverse");
    expect(tail.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const [genre, lineup] = Array.from(m.querySelectorAll("p"));
    expect(genre.textContent).toBe("Techno · House");
    expect(cls(genre)).toEqual(expect.arrayContaining(["text-accent", "uppercase"]));
    expect(cls(genre).some((c) => c.startsWith("bg-") || c.startsWith("rounded"))).toBe(false);
    expect(cls(lineup)).toEqual(expect.arrayContaining(["text-[17px]", "break-words"]));
    expect(cls(lineup).some((c) => c.includes("clamp") || c === "truncate")).toBe(false);
  });

  it("separates artists with / (as on desktop), keeping every name whole and every / at the end of a line", () => {
    const { container } = render(<EventRow event={FULL} />);
    const lineup = Array.from(mobile(container).querySelectorAll("p"))[1];
    expect(lineup.textContent).toBe("Baime\u00a0/ Fred\u00a0Lenix\u00a0/ Denes\u00a0Toth");
  });

  it("shows date · time · venue on the line above the title, the date a shade lighter (2026-11-25)", () => {
    const { container } = render(<EventRow event={FULL} />);
    const meta = mobile(container).firstElementChild as HTMLElement;
    expect(meta.textContent).toBe("MON 10 AUG·22:00·Test Venue");
    const [date, time, venue] = Array.from(meta.children) as HTMLElement[];
    expect(cls(date)).toContain("whitespace-nowrap");
    expect(cls(date.firstElementChild as Element)).toEqual(expect.arrayContaining(["text-text-secondary-strong", "uppercase"]));
    expect(cls(time)).toContain("whitespace-nowrap");
    expect(cls(venue)).toEqual(expect.arrayContaining(["break-words", "uppercase"]));
    // Time and venue on text-secondary (7.6:1, was text-tertiary 5.1:1 —
    // mobile UX review 2026-12); the "·" separators stay the dimmer tertiary.
    expect(cls(meta)).toEqual(expect.arrayContaining(["flex-wrap", "text-text-secondary"]));
    // Each "·" ends the part before it, so a wrapped line never starts with one.
    for (const part of [date, time]) {
      expect(part.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
      expect(cls(part.lastElementChild as Element)).toContain("text-text-tertiary");
    }
  });

  it("orders actions Tickets (filled) → Official Event (text link), then Calendar / Video / Audio as a separate group", () => {
    const { container } = render(<EventRow event={FULL} />);
    const actions = mobile(container).lastElementChild as HTMLElement;
    expect(cls(actions)).toEqual(expect.arrayContaining(["flex", "flex-wrap", "justify-between"]));
    const [left, right] = Array.from(actions.children) as HTMLElement[];
    const links = within(left).getAllByRole("link", opts);
    expect(links.map((l) => l.textContent?.replace(" (opens in a new tab)", ""))).toEqual(["Tickets", "Event"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://billetto.dk/e/x", "https://venue.example.com/event"]);
    expect(cls(links[0].firstElementChild as Element)).toEqual(expect.arrayContaining(["bg-accent-strong"]));
    expect(cls(links[1].firstElementChild as Element)).toEqual(expect.arrayContaining(["text-accent-strong", "text-[15px]", "font-semibold"]));
    expect(cls(links[1].firstElementChild as Element).some((c) => c.startsWith("border") || c.startsWith("bg-"))).toBe(false);
    expect(within(right).getByRole("button", { name: "Add to calendar", ...opts })).toBeTruthy();
    expect(within(right).getByRole("link", { name: /artist preview video/, ...opts }).getAttribute("href")).toBe("/events/test-event#video");
    expect(within(right).getByRole("link", { name: /audio links/, ...opts }).getAttribute("href")).toBe("/events/test-event#soundcloud");
    expect(cls(right)).toContain("flex-none");
  });

  it("draws Official Event identically with or without Tickets, always labelled 'Official Event'", () => {
    const withTickets = render(<EventRow event={FULL} />);
    const a = within(mobile(withTickets.container)).getByRole("link", { name: /^Event\b/, ...opts });
    const aClasses = (a.firstElementChild as Element).className;
    withTickets.unmount();
    const without = render(<EventRow event={{ ...FULL, ticketUrl: null }} />);
    const b = within(mobile(without.container)).getByRole("link", { name: /^Event\b/, ...opts });
    expect((b.firstElementChild as Element).className).toBe(aClasses);
    expect(a.className).toBe(b.className);
    expect(b.textContent).toMatch(/^Event/);
    expect(within(mobile(without.container)).queryByRole("link", { name: /Tickets/, ...opts })).toBeNull();
  });

  it("shows no Official Event button without an official link", () => {
    const { container } = render(<EventRow event={{ ...FULL, officialEventUrl: null }} />);
    expect(within(mobile(container)).queryByRole("link", { name: /^Event\b/, ...opts })).toBeNull();
  });

  it("gives every action a touch target of at least 44×44px (h-11 / w-11)", () => {
    const { container } = render(<EventRow event={FULL} />);
    const actions = mobile(container).lastElementChild as HTMLElement;
    for (const el of Array.from(actions.querySelectorAll("a, button"))) expect(cls(el)).toContain("h-11");
    for (const el of Array.from((actions.lastElementChild as HTMLElement).querySelectorAll("a, button"))) expect(cls(el)).toContain("w-11");
  });

  it("shows SOLD OUT, FREE and FREE BEFORE first in the action row (Tickets' place), not on the time/venue line", () => {
    const sold = render(<EventRow event={{ ...FULL, soldOut: true }} />);
    expect((mobile(sold.container).firstElementChild as HTMLElement).textContent).not.toContain("Sold out");
    expect((mobile(sold.container).lastElementChild as HTMLElement).textContent).toMatch(/^Sold out/);
    expect(within(mobile(sold.container)).queryByRole("link", { name: /Tickets/, ...opts })).toBeNull();
    sold.unmount();
    const free = render(<EventRow event={makeEvent({ priceFrom: 0, officialEventUrl: "https://venue.example.com/e" })} />);
    expect((mobile(free.container).firstElementChild as HTMLElement).textContent).not.toContain("Free");
    expect((mobile(free.container).lastElementChild as HTMLElement).textContent).toMatch(/^FreeEvent/);
    free.unmount();
    const fb = render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, description: "Free till 23:00", officialEventUrl: "https://venue.example.com/e" })} />);
    expect((mobile(fb.container).firstElementChild as HTMLElement).textContent).not.toContain("Free before");
    expect((mobile(fb.container).lastElementChild as HTMLElement).textContent).toMatch(/^Free before/);
  });

  it("draws the mobile SOLD OUT / FREE / FREE BEFORE as a compact 28px status, text centred, inside a 44px action box", () => {
    const { container } = render(<EventRow event={{ ...FULL, soldOut: true }} />);
    const badge = within(mobile(container)).getByText("Sold out", { ignore: false });
    expect(cls(badge)).toEqual(expect.arrayContaining(["h-7", "leading-none", "items-center", "justify-center", "border-accent-dim", "bg-accent/10", "rounded-md"]));
    expect(cls(badge.parentElement as Element)).toEqual(["flex", "h-11", "items-center"]);
  });

  it("separates every row from the next with the same discreet line (no day groups)", () => {
    const { container } = render(<EventRow event={FULL} />);
    expect(cls(container.querySelector("li") as Element)).toEqual(["border-b", "border-border", "last:border-b-0"]);
  });

  it("spaces every block of the mobile row with one gap (8px), except genre, which sits 4px under the title", () => {
    const { container } = render(<EventRow event={FULL} />);
    expect(cls(mobile(container))).toEqual(expect.arrayContaining(["flex", "flex-col", "gap-2", "pt-4", "pb-3"]));
    const [, title, genre, ...rest] = Array.from(mobile(container).children);
    // Mobile UX review 2026-12: title + genre read as one unit.
    expect(cls(genre)).toContain("-mt-1");
    for (const child of [mobile(container).firstElementChild as Element, title, ...rest]) {
      expect(cls(child).some((c) => /^-?m[tby]-/.test(c))).toBe(false);
    }
  });

  it("prefixes a TBA-only lineup with \"Lineup:\" on mobile (2026-11-25)", () => {
    const tba = render(<EventRow event={makeEvent({ title: "All We Need", artists: ["TBA"] })} />);
    expect(Array.from(mobile(tba.container).querySelectorAll("p")).map((p) => p.textContent)).toContain("Lineup: TBA");
    tba.unmount();
    const named = render(<EventRow event={makeEvent({ title: "All We Need", artists: ["Baime"] })} />);
    expect(Array.from(mobile(named.container).querySelectorAll("p")).map((p) => p.textContent)).toContain("Baime");
  });
});

describe("EventRow — one access status: SOLD OUT > FREE BEFORE (also beside Tickets) > FREE (only without Tickets) > nothing", () => {
  afterEach(cleanup);
  const FREE_BEFORE_TEXT = "22:00 to 04:00 Free till 23:00 · 120 DKK after";
  const START_22 = "2026-11-27T21:00:00.000Z"; // 22:00 Copenhagen
  const shown = () => ["Tickets", "Sold out", "Free", "Free before"].filter((t) =>
    t === "Tickets" ? screen.queryByRole("link", { name: /^Tickets/ }) : screen.queryByText(t, { exact: true }),
  );

  it("sold out wins, even with a ticket link and free text", () => {
    render(<EventRow event={makeEvent({ soldOut: true, ticketUrl: "https://billetto.dk/e/x", priceFrom: 0, description: FREE_BEFORE_TEXT, startDatetime: START_22 })} />);
    expect(shown()).toEqual(["Sold out"]);
  });

  it("FREE BEFORE is shown beside Tickets; FREE is not", () => {
    const fb = render(<EventRow event={makeEvent({ ticketUrl: "https://billetto.dk/e/x", priceFrom: 0, description: FREE_BEFORE_TEXT, startDatetime: START_22 })} />);
    expect(shown()).toEqual(["Tickets", "Free before"]);
    fb.unmount();
    render(<EventRow event={makeEvent({ ticketUrl: "https://billetto.dk/e/x", priceFrom: 0 })} />);
    expect(shown()).toEqual(["Tickets"]);
  });

  it("with FREE BEFORE and Tickets on one mobile line, Audio then Video only show where they fit; Calendar always", () => {
    const withAll = { ...makeEvent({ ticketUrl: "https://billetto.dk/e/x", officialEventUrl: "https://venue.example.com/e", description: FREE_BEFORE_TEXT, startDatetime: START_22 }), hasArtistPreview: true, hasAudioLinks: true };
    const crowded = render(<EventRow event={withAll} />);
    const m = crowded.container.querySelector("[data-mobile-only]") as HTMLElement;
    const video = within(m).getByRole("link", { name: /artist preview video/, hidden: true });
    const audio = within(m).getByRole("link", { name: /audio links/, hidden: true });
    expect(video.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "min-[412px]:flex"]));
    expect(audio.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "min-[456px]:flex"]));
    crowded.unmount();
    // Without FREE BEFORE the icons are never narrowed.
    const plain = render(<EventRow event={{ ...withAll, description: null }} />);
    const m2 = plain.container.querySelector("[data-mobile-only]") as HTMLElement;
    expect(within(m2).getByRole("link", { name: /audio links/, hidden: true }).className.split(/\s+/)).not.toContain("hidden");
  });

  it("without a ticket link: FREE, or FREE BEFORE (never both)", () => {
    const free = render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, priceFrom: 0 })} />);
    expect(shown()).toEqual(["Free"]);
    free.unmount();
    render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, priceFrom: 0, description: FREE_BEFORE_TEXT, startDatetime: START_22 })} />);
    expect(shown()).toEqual(["Free before"]);
  });

  it("nothing when there is no ticket link and no access status", () => {
    render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, priceFrom: null })} />);
    expect(shown()).toEqual([]);
  });

  it("FREE BEFORE is a short badge whose time is available on hover/focus and on tap — not a link", () => {
    render(<EventRow event={makeEvent({ ticketUrl: null, residentAdvisorUrl: null, description: FREE_BEFORE_TEXT, startDatetime: START_22 })} />);
    const badge = screen.getByRole("button", { name: "Free before" });
    expect(badge.closest("a")).toBeNull();
    expect(badge.textContent).toBe("Free before"); // the time is not part of the badge
    const tooltip = document.getElementById(badge.getAttribute("aria-describedby") as string) as HTMLElement;
    expect(tooltip.textContent).toBe("Free entry before 23:00");
    expect(tooltip.className).toContain("group-hover/tip:block");
    expect(tooltip.className).toContain("group-focus-within/tip:block");
    fireEvent.click(badge);
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    expect(tooltip.className.split(/\s+/)).toContain("block");
  });
});

describe("EventRow — title arrow and Video/Audio click feedback (2026-12-28)", () => {
  afterEach(cleanup);

  it("draws the mobile title arrow in the title's own colour at 16px", () => {
    const { container } = render(<EventRow event={makeEvent()} />);
    const arrow = container.querySelector('[data-mobile-only] a[href="/events/test-event"] svg')!;
    const classes = arrow.getAttribute("class")!.split(/\s+/);
    expect(arrow.getAttribute("stroke")).toBe("currentColor");
    expect(classes.some((c) => c.includes("text-"))).toBe(false);
    expect(classes).toEqual(expect.arrayContaining(["h-4", "w-4"]));
  });

  it.each(["#video", "#soundcloud"])("shows the shared underline at once on a plain click on %s, in both layouts", (hash) => {
    const { container } = render(<EventRow event={{ ...makeEvent(), hasArtistPreview: true, hasAudioLinks: true }} />);
    const links = container.querySelectorAll(`a[href$="${hash}"]`);
    expect(links).toHaveLength(2);
    links.forEach((link) => {
      expect(link.className.split(/\s+/)).toContain("relative");
      const hint = link.querySelector(".nav-pending-hint")!;
      expect(hint.getAttribute("data-pending")).toBeNull();
      // A new-tab click leaves this page alone, so it gives no feedback.
      fireEvent.click(link, { button: 0, ctrlKey: true });
      expect(hint.getAttribute("data-pending")).toBeNull();
      fireEvent.click(link, { button: 0 });
      expect(hint.getAttribute("data-pending")).toBe("true");
    });
  });
});
