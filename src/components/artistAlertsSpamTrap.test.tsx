// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ArtistAlertsFocusedForm from "./ArtistAlertsFocusedForm";
import ArtistAlertsForm from "./ArtistAlertsForm";
import ManageLinkForm from "./ManageLinkForm";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The spam trap is not rendered (inside a `hidden` container), so browsers and password managers don't autofill it. */
function trapOf(container: HTMLElement): HTMLInputElement {
  const trap = container.querySelector<HTMLInputElement>('input[name="company"]');
  expect(trap).not.toBeNull();
  expect(trap!.closest("[hidden]")).not.toBeNull();
  expect(trap!.tabIndex).toBe(-1);
  return trap!;
}

describe("Artist Alerts spam trap", () => {
  it("is hidden from autofill in all three forms", () => {
    const artist = { id: "art_00000000-0001", displayName: "Ayla", disambiguation: null };
    for (const ui of [
      <ArtistAlertsForm key="s" mode="signup" artists={[]} />,
      <ArtistAlertsFocusedForm key="f" kind="follow" artist={artist} />,
      <ArtistAlertsFocusedForm key="r" kind="request" name="Kefir" />,
      <ManageLinkForm key="m" />,
    ]) {
      const { container } = render(ui);
      trapOf(container);
      cleanup();
    }
  });

  it("is still sent when a bot fills it", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const { container, getByLabelText, getByRole } = render(<ArtistAlertsFocusedForm kind="request" name="Kefir" />);
    fireEvent.change(trapOf(container), { target: { value: "Acme" } });
    fireEvent.change(getByLabelText("Your email address"), { target: { value: "a@example.test" } });
    fireEvent.click(getByRole("button", { name: "Request artist" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).company).toBe("Acme");
  });
});
