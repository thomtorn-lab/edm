// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ArtistReview, { type ReviewAppearance } from "./ArtistReview";

afterEach(cleanup);

const appearance = (o: Partial<ReviewAppearance>): ReviewAppearance => ({
  eventId: "e1", nameKey: "arvy", displayName: "Arvy", lineupEntry: "Arvy", reason: "short_generic: identity not documented",
  eventTitle: "Night", eventSlug: "night", start: "2026-12-25T22:59:00.000Z", venueName: "MODULE", followers: 0, ...o,
});

describe("ArtistReview queue", () => {
  it("shows appearances with followers by default and the full queue on request", () => {
    render(<ArtistReview requests={[]} appearances={[appearance({ followers: 2 }), appearance({ nameKey: "lele", displayName: "lele" })]} />);
    expect(screen.getByText("Arvy")).toBeTruthy();
    expect(screen.getByText(/2 follower\(s\)/)).toBeTruthy();
    expect(screen.getByText(/MODULE/)).toBeTruthy();
    expect(screen.queryByText("lele")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All (2)" }));
    expect(screen.getByText("lele")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Confirm" })).toHaveLength(2);
  });

  it("says so when nothing in the queue has followers, and still offers the full queue", () => {
    render(<ArtistReview requests={[]} appearances={[appearance({})]} />);
    expect(screen.getByText("No appearances with followers to review.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All (1)" }));
    expect(screen.getByText("Arvy")).toBeTruthy();
  });
});
