// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ArtistAlertsBanner from "./ArtistAlertsBanner";
import Header from "./Header";

afterEach(cleanup);

describe("ArtistAlertsBanner", () => {
  it("is one link to /artists, and no button or nested link", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/artists");
    expect(screen.getByRole("link", { name: /Artist Alerts/ })).toBeTruthy();
    expect(container.querySelector("button")).toBeNull();
  });

  it("keeps the desktop layout (md+) exactly as before: label, explanation, FIND ARTISTS → at the right", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const desktop = container.querySelector("a > span.md\\:flex") as HTMLElement;
    expect(desktop.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "md:flex", "md:min-h-[50px]", "md:py-0"]));
    expect(desktop.textContent).toBe("Artist AlertsFind artists →Get email alerts for new events with artists you follow.");
  });

  it("shows ARTIST ALERTS over the call-to-action text below md, with the arrow centred on both rows (2026-11-25)", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const mobile = container.querySelector("a > span.md\\:hidden") as HTMLElement;
    expect(mobile.textContent).toBe("Artist Alerts→Find artists to follow and get event alerts.");
    const [heading, arrow, text] = Array.from(mobile.children) as HTMLElement[];
    expect(heading.textContent).toBe("Artist Alerts");
    expect(arrow.getAttribute("aria-hidden")).toBe("true");
    expect(arrow.className.split(/\s+/)).toEqual(expect.arrayContaining(["row-span-2", "self-center"]));
    expect(text.textContent).toBe("Find artists to follow and get event alerts.");
    expect(mobile.textContent).not.toContain("·");
  });

  it("is a full-width band whose bottom border replaces the header divider (2026-12-25)", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const wrapper = container.querySelector("[data-header-banner]") as HTMLElement;
    expect(wrapper.className).toBe("");
    const classes = wrapper.querySelector("a")!.className.split(/\s+/);
    expect(classes).toContain("border-y");
    expect(classes).not.toContain("border");
    const { container: header } = render(<Header />);
    expect(header.querySelector("header")!.className).toContain("[body:has([data-header-banner])_&]:border-transparent");
  });
});
