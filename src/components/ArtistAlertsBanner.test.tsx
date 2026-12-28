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

  it("keeps the desktop layout (md+): label, explanation, FIND ARTISTS → at the right", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const desktop = container.querySelector("a > span.md\\:flex") as HTMLElement;
    expect(desktop.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "md:flex", "md:min-h-[36px]", "md:py-0"]));
    expect(desktop.textContent).toBe("Artist AlertsFind artists Get email alerts for new events with artists you follow.");
  });

  it("shows heading, short text and arrow on one line below md (2026-12-25)", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const mobile = container.querySelector("a > span.md\\:hidden") as HTMLElement;
    expect(mobile.className.split(/\s+/)).toContain("flex");
    const [heading, text, arrow] = Array.from(mobile.children) as HTMLElement[];
    expect(mobile.children).toHaveLength(3);
    expect(heading.textContent).toBe("Artist Alerts");
    expect(text.textContent).toBe("Follow artists. Get alerts.");
    expect(arrow.tagName.toLowerCase()).toBe("svg");
    expect(arrow.getAttribute("aria-hidden")).toBe("true");
  });

  it("is 30px high on mobile and 38px from sm, its two 1px lines included (2026-12-29)", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const mobile = container.querySelector("a > span.md\\:hidden") as HTMLElement;
    const desktop = container.querySelector("a > span.md\\:flex") as HTMLElement;
    expect(mobile.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-[28px]", "sm:min-h-[36px]", "items-center"]));
    expect(desktop.className.split(/\s+/)).toEqual(expect.arrayContaining(["md:min-h-[36px]", "items-center"]));
  });

  it("sets the label in the navigation's font, semibold, not the logo's display font (2026-12-28)", () => {
    render(<ArtistAlertsBanner />);
    const labels = screen.getAllByText("Artist Alerts");
    expect(labels).toHaveLength(2); // mobile and desktop layouts
    for (const label of labels) {
      const classes = label.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(["font-semibold", "uppercase", "text-accent"]));
      expect(classes).not.toContain("font-display");
    }
  });

  it("keeps its own top and bottom border, with no divider below it (2026-12-28)", () => {
    const { container } = render(<ArtistAlertsBanner />);
    const wrapper = container.querySelector("[data-header-banner]") as HTMLElement;
    expect(wrapper.className).not.toMatch(/\bborder/);
    const classes = wrapper.querySelector("a")!.className.split(/\s+/);
    expect(classes).toContain("border-y");
    expect(classes).not.toContain("border");
    const { container: header } = render(<Header />);
    expect(header.querySelector("header")!.className).toContain("[body:has([data-header-banner])_&]:border-transparent");
  });
});
