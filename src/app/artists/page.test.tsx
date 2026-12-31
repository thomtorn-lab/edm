// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }) }));
vi.mock("@/db/artistAppearances", () => ({ listFollowableArtists: vi.fn() }));

const { listFollowableArtists } = await import("@/db/artistAppearances");
const { default: ArtistsPage } = await import("./page");

const ARTISTS = [
  { id: "art_00000000-0001", displayName: "Ayla", disambiguation: "DE, trance", upcomingEvents: 0 },
  { id: "art_00000000-0002", displayName: "Ayla", disambiguation: "DK, house", upcomingEvents: 2 },
  { id: "art_00000000-0003", displayName: "Adrenalize", disambiguation: null, upcomingEvents: 0 },
];

async function renderPage(params: Record<string, string>) {
  return render(await ArtistsPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  process.env.ARTIST_ALERTS_MODE = "live";
  vi.mocked(listFollowableArtists).mockResolvedValue(ARTISTS);
});
afterEach(() => {
  cleanup();
  delete process.env.ARTIST_ALERTS_MODE;
});

describe("/artists", () => {
  it("without parameters (the homepage banner): the Artists page as before", async () => {
    await renderPage({});
    expect(screen.getByRole("heading", { level: 1, name: "Artists" })).toBeTruthy();
    expect(screen.getByText("Follow your favourite artists and get an email whenever a new event featuring them is listed.")).toBeTruthy();
    expect((screen.getByLabelText("Find artists") as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText("Email address")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Get alerts/ })).toBeTruthy();
  });

  it("?follow=<id>: the focused signup for that artist, without the artist search", async () => {
    await renderPage({ follow: "art_00000000-0003" });
    expect(screen.getByRole("heading", { level: 1, name: "Adrenalize" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get notified" })).toBeTruthy();
    expect(screen.queryByLabelText("Find artists")).toBeNull();
  });

  it("an unknown ?follow= id is ignored", async () => {
    await renderPage({ follow: "art_unknown-000000" });
    expect(screen.getByRole("heading", { level: 1, name: "Artists" })).toBeTruthy();
  });

  it("?q= that finds no artist: the focused request with the text prefilled", async () => {
    await renderPage({ q: " Klockwerk " });
    expect(screen.getByRole("heading", { level: 1, name: "Klockwerk" })).toBeTruthy();
    expect((screen.getByLabelText("Artist name") as HTMLInputElement).value).toBe("Klockwerk");
    expect(screen.getByRole("button", { name: "Request artist" })).toBeTruthy();
  });

  it("?q= with partial or same-named matches: the artist search keeps the text, and Follow opens the focused signup", async () => {
    await renderPage({ q: "ayl" });
    expect(screen.getByRole("heading", { level: 1, name: "Artists" })).toBeTruthy();
    expect((screen.getByLabelText("Find artists") as HTMLInputElement).value).toBe("ayl");
    expect(screen.getByText("(DE, trance)")).toBeTruthy();
    expect(screen.getByText("(DK, house)")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Follow" }).map((l) => l.getAttribute("href"))).toEqual([
      "/artists?follow=art_00000000-0001",
      "/artists?follow=art_00000000-0002",
    ]);
    expect(screen.queryByLabelText("Artist name")).toBeNull();
    expect(screen.queryByLabelText("Email address")).toBeNull();
    expect(screen.queryByRole("button", { name: /Get alerts/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Request an artist/ }).getAttribute("href")).toBe("/artists?request=ayl");
  });

  it("?request=<name>: the focused request with the name prefilled, even when artists match", async () => {
    await renderPage({ request: "Ayla" });
    expect(screen.getByRole("heading", { level: 1, name: "Ayla" })).toBeTruthy();
    expect((screen.getByLabelText("Artist name") as HTMLInputElement).value).toBe("Ayla");
    expect(screen.getByRole("button", { name: "Request artist" })).toBeTruthy();
    expect(screen.queryByLabelText("Find artists")).toBeNull();
  });

  it("the focused signup for one of several same-named artists says which one", async () => {
    await renderPage({ follow: "art_00000000-0002" });
    expect(screen.getByRole("heading", { level: 1, name: "Ayla" })).toBeTruthy();
    expect(screen.getByText("DK, house")).toBeTruthy();
  });

  it("is not there while signups are closed", async () => {
    delete process.env.ARTIST_ALERTS_MODE;
    await expect(ArtistsPage({ searchParams: Promise.resolve({ q: "x" }) })).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
