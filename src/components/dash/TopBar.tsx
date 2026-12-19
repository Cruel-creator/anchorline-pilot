import { ThemeToggle } from "./ViewControls";
import Link from "next/link";
import { NavLinks } from "./NavLinks";

export function TopBar() {
  return <header className="al-header">
    <div className="al-bar">
      <Link href="/owner" className="al-brand">
        <svg width="32" height="30" viewBox="0 0 32 30" aria-hidden="true">
          <path fill="currentColor" d="M0 27 13 3h6L6 27zm10 0 8-15 8 15h-6l-2-4-2 4z"/>
          <path fill="#5c9877" d="M20 3 32 27h-5l-10-19z"/>
        </svg>Anchorline
      </Link>
      <NavLinks />
      <ThemeToggle/>
    </div>
  </header>;
}
