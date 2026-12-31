// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ManageLinkForm from "./ManageLinkForm";
import { MANAGE_LINK_SENT_MESSAGE } from "@/lib/artistAlerts/messages";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the agreed answer, one paragraph per line", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, message: MANAGE_LINK_SENT_MESSAGE }))));
  render(<ManageLinkForm />);
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "a@example.test" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send management link" })));
  expect([...screen.getByRole("status").querySelectorAll("p")].map((p) => p.textContent)).toEqual([
    "If this address has a confirmed Artist Alerts subscription and the email limit has not been reached, we'll send you a management link.",
    "We send up to 3 management emails per address within 24 hours. You can also use the link in an earlier event alert or management email.",
    "If you cannot access your subscription, contact hello@electroniccph.com.",
  ]);
});
