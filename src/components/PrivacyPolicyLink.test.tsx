// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ContactForm from "@/app/contact/ContactForm";
import SuggestEventForm from "@/app/suggest-event/SuggestEventForm";
import ArtistAlertsFocusedForm from "./ArtistAlertsFocusedForm";
import ArtistAlertsForm from "./ArtistAlertsForm";

afterEach(cleanup);

describe("Privacy Policy link at forms that collect personal data", () => {
  it.each([
    ["contact", <ContactForm key="c" />],
    ["suggest an event", <SuggestEventForm key="s" />],
    ["artist alerts", <ArtistAlertsForm key="a" mode="signup" artists={[]} />],
    ["artist alerts, one artist", <ArtistAlertsFocusedForm key="f" kind="follow" artist={{ id: "a1", displayName: "Kölsch" }} />],
    ["artist alerts, request", <ArtistAlertsFocusedForm key="r" kind="request" name="Klockwerk" />],
  ])("%s", (_name, form) => {
    render(form);
    expect(screen.getByRole("link", { name: /^Privacy Policy/ }).getAttribute("href")).toBe("/privacy");
  });

  it("the contact and suggestion forms no longer say that nothing is stored or shared", () => {
    render(<><ContactForm /><SuggestEventForm /></>);
    const text = document.body.textContent!;
    expect(text).not.toMatch(/not stored|not shared/);
    expect(text.match(/via Resend to our inbox at Simply\.com, and deleted from the inbox 6 months after our last exchange/g)).toHaveLength(2);
  });
});
