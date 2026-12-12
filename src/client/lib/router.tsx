import { useCallback, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

import { canonicalDashboardUrl } from "../../shared/dashboard-path.js";

export interface RouteLocation {
  pathname: string;
  search: string;
  hash: string;
}

function readLocation(): RouteLocation {
  if (typeof window === "undefined") {
    return { pathname: "/", search: "", hash: "" };
  }
  return {
    pathname: canonicalDashboardUrl(window.location.pathname || "/"),
    search: window.location.search || "",
    hash: window.location.hash || ""
  };
}

const listeners = new Set<() => void>();

function replaceLegacyDashboardUrl(): void {
  const { pathname, search, hash } = window.location;
  const canonical = canonicalDashboardUrl(pathname);
  if (canonical !== pathname) window.history.replaceState(window.history.state, "", canonical + search + hash);
}

export function navigate(to: string, options?: { replace?: boolean }): void {
  to = canonicalDashboardUrl(to);
  if (options?.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(null, "", to);
  }
  for (const listener of listeners) {
    listener();
  }
}

export function useLocation(): RouteLocation {
  const [loc, setLoc] = useState<RouteLocation>(() => readLocation());

  useEffect(() => {
    const sync = () => {
      replaceLegacyDashboardUrl();
      setLoc(readLocation());
    };
    listeners.add(sync);
    replaceLegacyDashboardUrl();
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      listeners.delete(sync);
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  return loc;
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
}

export function Link({ to, onClick, ...rest }: LinkProps) {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      ) {
        return;
      }
      event.preventDefault();
      navigate(to);
    },
    [onClick, to]
  );

  return <a href={canonicalDashboardUrl(to)} onClick={handleClick} {...rest} />;
}
