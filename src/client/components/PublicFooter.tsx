import { Link } from "../lib/router.js";
import { BrandMark } from "./BrandMark.js";

export function PublicFooter() {
  return (
    <footer className="site-footer">
      <div className="container site-footer-inner">
        <div className="stack-sm">
          <Link to="/" className="brand-link">
            <BrandMark />
            <span>Virality</span>
          </Link>
          <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
            One long video in. Ready-to-approve clips out.
          </p>
        </div>

        <nav className="footer-links" aria-label="Footer">
          <Link to="/pricing">Pricing</Link>
          <Link to="/faq">FAQ</Link>
          <Link to="/privacy">Privacy &amp; Retention</Link>
          <Link to="/signup">Start free trial</Link>
          <Link to="/login">Sign in</Link>
        </nav>
      </div>
    </footer>
  );
}
