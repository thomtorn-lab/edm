import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const adminDenied = vi.fn();
const decideVideoReview = vi.fn();
class VideoReviewError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
vi.mock("@/lib/adminAuth/guard", () => ({ adminDenied }));
vi.mock("@/db/youtubeVideoReviews", () => ({ decideVideoReview, VideoReviewError }));
const { POST } = await import("./route");
const post = (body: unknown) => POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body) }));
const valid = { action: "approve", artistName: "X Act", videoId: "aaaaaaaaaaa" };

beforeEach(() => {
  adminDenied.mockReset().mockResolvedValue(null);
  decideVideoReview.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/admin/video-reviews", () => {
  it("requires the admin login", async () => {
    adminDenied.mockResolvedValue(Response.json({}, { status: 401 }));
    expect((await post(valid)).status).toBe(401);
    expect(decideVideoReview).not.toHaveBeenCalled();
  });
  it("passes a valid decision on", async () => {
    expect((await post(valid)).status).toBe(200);
    expect(decideVideoReview).toHaveBeenCalledWith("approve", "X Act", "aaaaaaaaaaa");
  });
  it.each([null, { ...valid, action: "delete" }, { ...valid, artistName: " " }, { ...valid, videoId: "https://youtu.be/x" }])("refuses %j", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(decideVideoReview).not.toHaveBeenCalled();
  });
  it("answers a refusal with its own status and message, and hides an unexpected error", async () => {
    decideVideoReview.mockRejectedValueOnce(new VideoReviewError("Reload", 409));
    const refused = await post(valid);
    expect([refused.status, (await refused.json()).error]).toEqual([409, "Reload"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    decideVideoReview.mockRejectedValueOnce(new Error("secret detail"));
    const failed = await post(valid);
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain("secret");
  });
});
