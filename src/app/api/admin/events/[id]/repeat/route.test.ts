import { afterEach, describe, expect, it, vi } from "vitest";

/** Route-level test for the admin "repeat event" endpoint; the write is mocked, no database is touched. */

const createRecurringEventCopiesMock = vi.fn().mockResolvedValue({ created: ["e-2", "e-3"], skipped: [] });

vi.mock("@/db/writes", () => ({
  createRecurringEventCopies: (...args: unknown[]) => createRecurringEventCopiesMock(...args),
}));

import { POST } from "./route";

function callPost(id: string, body: unknown) {
  return POST(
    new Request(`http://localhost/api/admin/events/${id}/repeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

afterEach(() => {
  createRecurringEventCopiesMock.mockClear();
});

describe("POST /api/admin/events/[id]/repeat", () => {
  it("creates the copies and returns what was created", async () => {
    const res = await callPost("e-1", { frequency: "weekly", until: "2027-01-31", copyLinks: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, created: ["e-2", "e-3"], skipped: [] });
    expect(createRecurringEventCopiesMock).toHaveBeenCalledWith("e-1", { frequency: "weekly", until: "2027-01-31", copyLinks: true });
  });

  it("does not copy links unless asked to", async () => {
    await callPost("e-1", { frequency: "monthly", until: "2027-06-30" });
    expect(createRecurringEventCopiesMock).toHaveBeenCalledWith("e-1", { frequency: "monthly", until: "2027-06-30", copyLinks: false });
  });

  it("rejects an unknown frequency without writing", async () => {
    const res = await callPost("e-1", { frequency: "daily", until: "2027-01-31" });
    expect(res.status).toBe(400);
    expect(createRecurringEventCopiesMock).not.toHaveBeenCalled();
  });

  it("rejects a missing end date without writing", async () => {
    const res = await callPost("e-1", { frequency: "yearly" });
    expect(res.status).toBe(400);
    expect(createRecurringEventCopiesMock).not.toHaveBeenCalled();
  });

  it("returns a 400 with the error message when the write throws", async () => {
    createRecurringEventCopiesMock.mockRejectedValueOnce(new Error("Event e-missing not found"));
    const res = await callPost("e-missing", { frequency: "weekly", until: "2027-01-31" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Event e-missing not found" });
  });
});
