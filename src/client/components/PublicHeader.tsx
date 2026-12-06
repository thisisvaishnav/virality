import { Link, useLocation } from "../lib/router.js";
import { BrandMark } from "./BrandMark.js";

export function PublicHeader() {
  const { pathname } = useLocation();

  return (
    <header className="site-header">
      <div className="container site-nav">
        <Link to="/" className="brand-link">
          <BrandMark />
          <span>Virality</span>
        </Link>
        <nav className="nav-links" aria-label="Primary">
          <Link to="/pricing" aria-current={pathname === "/pricing" ? "page" : undefined}>
            Pricing
          </Link>
          <Link to="/faq" aria-current={pathname === "/faq" ? "page" : undefined}>
            FAQ
          </Link>
          <Link to="/privacy" aria-current={pathname === "/privacy" ? "page" : undefined}>
            Privacy
          </Link>
        </nav>
        <div className="nav-actions">
          <Link to="/login" className="btn btn-sm">
            Sign in
          </Link>
          <Link to="/signup" className="btn btn-primary btn-sm">
            Get started
          </Link>
        </div>
      </div>
    </header>
  );
}
