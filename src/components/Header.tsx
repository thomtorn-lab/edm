import { NavLink } from "./NavPendingHint";

// pulse: false → static click underline only, like the fast pages
// (Festivals, About), even though /venues renders per request.
const NAV = [
  { href: "/", label: "Events" },
  { href: "/venues", label: "Venues", pulse: false },
  { href: "/festivals", label: "Festivals" },
  { href: "/about", label: "About" },
];

export default function Header() {
  return (
    // When the homepage's Artist Alerts banner is shown, its own lines replace
    // the divider (see ArtistAlertsBanner); transparent, so the height is unchanged.
    <header className="border-b border-border [body:has([data-header-banner])_&]:border-transparent">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
        <NavLink href="/" className="relative flex items-baseline gap-2 shrink-0">
          <span className="font-display text-base font-bold uppercase tracking-tight text-text-primary sm:text-xl">
            Electronic CPH
          </span>
        </NavLink>

        <nav aria-label="Primary" className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.1em] text-text-secondary sm:gap-6 sm:text-xs sm:tracking-[0.14em]">
          {NAV.map((item) => (
            <NavLink
              key={item.href}
              href={item.href}
              pulse={item.pulse ?? true}
              className="relative transition-colors hover:text-text-primary"
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
}
