// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewItem, ReviewQueue } from "@/db/youtubeVideoReviews";
import VideoReview, { jumpPoints } from "./VideoReview";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const item = (over: Partial<ReviewItem> = {}): ReviewItem => ({
  artistName: "X Act", videoId: "aaaaaaaaaaa", videoTitle: "X Act live", channelTitle: "X Act", durationSeconds: 3600, risk: "higher", approved: false, unresolved: false, changed: false,
  kind: "shown", start: "2026-12-31T22:00:00Z", events: [{ id: "e-1", title: "Night", slug: "night-e-1", start: "2026-12-31T22:00:00Z" }], ...over,
});
const queue = (over: Partial<ReviewQueue> = {}): ReviewQueue => ({ waiting: [item()], approved: [], rejected: [], counts: { withVideo: 5, approved: 1, manual: 2 }, ...over });
const fetchMock = vi.fn();

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

describe("VideoReview", () => {
  it("loads nothing from YouTube until a jump button is pressed, then starts at that point", () => {
    const { container } = render(<VideoReview queue={queue()} />);
    expect(container.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Middle/ }));
    const src = container.querySelector("iframe")!.src;
    expect(src).toContain("youtube-nocookie.com/embed/aaaaaaaaaaa");
    expect(src).toContain("start=1800");
    fireEvent.click(screen.getByRole("button", { name: /End/ }));
    expect(container.querySelector("iframe")!.src).toContain("start=3240");
  });
  it("uses fixed points when the length is not stored", () => {
    expect(jumpPoints(null).map((p) => [p.label, p.seconds])).toEqual([["Start", 60], ["10 min", 600], ["18 min", 1080]]);
  });
  it.each([["Approve", "approve"], ["Reject video", "reject"], ["Unresolved", "unresolved"]])("%s saves the decision and reads the queue again", async (name, action) => {
    render(<VideoReview queue={queue()} />);
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ action, artistName: "X Act", videoId: "aaaaaaaaaaa" });
  });
  it("shows the server's refusal and keeps the queue", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: "No longer waiting" }, { status: 409 }));
    render(<VideoReview queue={queue()} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No longer waiting");
    expect(refresh).not.toHaveBeenCalled();
  });
  it("separates unresolved, approved and rejected, with undo for the last two", async () => {
    render(<VideoReview queue={queue({ waiting: [item({ unresolved: true })], approved: [item({ artistName: "Good", approved: true })], rejected: [{ artistName: "Bad", videoId: "bbbbbbbbbbb" }] })} />);
    expect(screen.getByText("Nothing to review.")).toBeTruthy();
    expect(within(screen.getByRole("listitem", { name: /X Act/ })).queryByRole("button", { name: "Unresolved" })).toBeNull();
    expect(screen.getByText(/not verified: 2/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo approval of Good" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo rejection of bbbbbbbbbbb" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sent()).toEqual({ action: "undo-reject", artistName: "Bad", videoId: "bbbbbbbbbbb" });
  });
});
