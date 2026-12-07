import { useCallback, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

export interface RouteLocation {
  pathname: string;
  search: string;
}

function readLocation(): RouteLocation {
  if (typeof window === "undefined") {
    return { pathname: "/", search: "" };
  }
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search || ""
  };
}

const listeners = new Set<() => void>();

export function navigate(to: string, options?: { replace?: boolean }): void {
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
    const sync = () => setLoc(readLocation());
    listeners.add(sync);
    window.addEventListener("popstate", sync);
    return () => {
      listeners.delete(sync);
      window.removeEventListener("popstate", sync);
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

  return <a href={to} onClick={handleClick} {...rest} />;
}
