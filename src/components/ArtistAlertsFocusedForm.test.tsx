// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ArtistAlertsFocusedForm from "./ArtistAlertsFocusedForm";

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);
const texts = () => document.body.textContent ?? "";

async function submit(button: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: button }));
  });
}

describe("ArtistAlertsFocusedForm: known artist", () => {
  const artist = { id: "art_00000000-0042", displayName: "Adrenalize" };

  it("shows the agreed content in order, with no artist search and no way to add more artists", () => {
    render(<ArtistAlertsFocusedForm kind="follow" artist={artist} />);
    const order = [
      "Artist Alerts",
      "Adrenalize",
      "Get notified by email when a new Copenhagen event featuring Adrenalize is added.",
      "Your email address",
      "Get notified",
      "Every email includes a link to manage your artists or unsubscribe.",
      "Already getting Artist Alerts? Manage your artists.",
    ];
    const t = texts();
    order.reduce((at, part) => {
      const i = t.indexOf(part, at);
      expect(i, part).toBeGreaterThanOrEqual(at);
      return i + part.length;
    }, 0);
    expect(screen.getByRole("heading", { level: 1, name: "Adrenalize" })).toBeTruthy();
    expect((screen.getByLabelText("Your email address") as HTMLInputElement).placeholder).toBe("you@example.com");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Manage your artists" }).getAttribute("href")).toBe("/artists/manage");
    expect(screen.queryByText(/Find more artists/)).toBeNull();
    expect(screen.queryByText(/Check your spam folder/)).toBeNull();
  });

  it("subscribes through the existing signup and only then shows the confirmation and Find more artists", async () => {
    render(<ArtistAlertsFocusedForm kind="follow" artist={artist} />);
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "a@example.test" } });
    await submit("Get notified");
    expect(fetchMock).toHaveBeenCalledWith("/api/artist-alerts/subscribe", expect.objectContaining({ method: "POST" }));
    expect(sentBody()).toEqual({ email: "a@example.test", company: "", artistIds: [artist.id], requests: [] });
    expect(screen.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeTruthy();
    expect(screen.getByText("Your artist is saved, and we’ve sent you an email. Follow the link to get started.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Find more artists/ }).getAttribute("href")).toBe("/artists");
    const hint = screen.getByText("Can’t find the email? Check your spam folder.");
    expect(hint.className).toBe("text-xs text-text-tertiary");
    const all = document.body.textContent ?? "";
    expect(all.indexOf("Follow the link to get started.")).toBeLessThan(all.indexOf("Can’t find the email?"));
    expect(all.indexOf("Can’t find the email?")).toBeLessThan(all.indexOf("Find more artists"));
    expect(screen.queryByLabelText("Your email address")).toBeNull();
  });

  it("checks the email address first and shows the server's error without a confirmation", async () => {
    render(<ArtistAlertsFocusedForm kind="follow" artist={artist} />);
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "nope" } });
    await submit("Get notified");
    expect(screen.getByRole("alert").textContent).toBe("Enter a valid email address.");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Artist Alerts is in a closed test, and this email address can't sign up yet." }), { status: 403 }));
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "a@example.test" } });
    await submit("Get notified");
    expect(screen.getByRole("alert").textContent).toContain("closed test");
    expect(screen.queryByText("Check your inbox")).toBeNull();
    expect(screen.queryByText(/Find more artists/)).toBeNull();
  });
});

describe("ArtistAlertsFocusedForm: unknown artist", () => {
  it("shows the agreed content in order: one action, the name prefilled and editable, the email clearly the visitor's", () => {
    render(<ArtistAlertsFocusedForm kind="request" name="Klockwerk" />);
    const order = [
      "Artist Alerts",
      "Klockwerk",
      "This artist isn’t in our database yet. Help us identify the artist and we’ll email you once the artist has been added.",
      "Artist name",
      "Spotify or SoundCloud URL (optional)",
      "Your email address",
      "Request artist",
    ];
    const t = texts();
    order.reduce((at, part) => {
      const i = t.indexOf(part, at);
      expect(i, part).toBeGreaterThanOrEqual(at);
      return i + part.length;
    }, 0);
    expect((screen.getByLabelText("Artist name") as HTMLInputElement).value).toBe("Klockwerk");
    expect((screen.getByLabelText("Your email address") as HTMLInputElement).placeholder).toBe("you@example.com");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Request artist"]);
    expect(t).not.toContain("Every email includes");
    expect(t).not.toContain("Get alerts");
  });

  it("sends the edited name and the link as one request through the existing signup, then confirms", async () => {
    render(<ArtistAlertsFocusedForm kind="request" name="klockwerk" />);
    fireEvent.change(screen.getByLabelText("Artist name"), { target: { value: "Klockwerk DK" } });
    expect(screen.getByRole("heading", { level: 1, name: "Klockwerk DK" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Spotify or SoundCloud URL (optional)"), { target: { value: "https://soundcloud.com/klockwerk" } });
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "a@example.test" } });
    await submit("Request artist");
    expect(sentBody()).toEqual({
      email: "a@example.test",
      company: "",
      artistIds: [],
      requests: [{ name: "Klockwerk DK", profileUrl: "https://soundcloud.com/klockwerk" }],
    });
    expect(screen.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeTruthy();
    expect(screen.getByText("Your artist is saved, and we’ve sent you an email. Follow the link to get started.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Find more artists/ }).getAttribute("href")).toBe("/artists");
    const hint = screen.getByText("Can’t find the email? Check your spam folder.");
    expect(hint.className).toBe("text-xs text-text-tertiary");
    const all = document.body.textContent ?? "";
    expect(all.indexOf("Follow the link to get started.")).toBeLessThan(all.indexOf("Can’t find the email?"));
    expect(all.indexOf("Can’t find the email?")).toBeLessThan(all.indexOf("Find more artists"));
  });

  it("needs an artist name", async () => {
    render(<ArtistAlertsFocusedForm kind="request" name="Klockwerk" />);
    fireEvent.change(screen.getByLabelText("Artist name"), { target: { value: " " } });
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "a@example.test" } });
    await submit("Request artist");
    expect(screen.getByRole("alert").textContent).toBe("Enter the artist's name.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
