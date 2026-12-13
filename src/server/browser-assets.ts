import { extname } from "node:path";
import { browserRouteTitle } from "../shared/browser-routes.js";
import { canonicalDashboardUrl } from "../shared/dashboard-path.js";

export interface AssetsFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

function isBrowserRead(request: Request): boolean {
  return request.method === "GET" || request.method === "HEAD";
}

export function isKnownBrowserNavigation(request: Request, pathname: string): boolean {
  if (!isBrowserRead(request) || pathname.includes("%")) return false;
  return browserRouteTitle(canonicalDashboardUrl(pathname)) !== undefined;
}

export async function serveBrowserAsset(
  request: Request,
  pathname: string,
  assets: AssetsFetcher
): Promise<Response> {
  const read = isBrowserRead(request);
  const canonical = canonicalDashboardUrl(pathname);
  if (read && canonical !== pathname) {
    const location = canonical + new URL(request.url).search;
    const safeLocation = /[^\x00-\xFF]/.test(location) ? encodeURI(location) : location;
    return new Response(null, { status: 308, headers: { location: safeLocation } });
  }
  const asset = await assets.fetch(request);
  if (!read || asset.status !== 404) return asset;
  const title = browserRouteTitle(pathname);
  if (!title && extname(pathname)) return asset;

  const shell = await assets.fetch(new URL("/", request.url), { method: request.method });
  if (!shell.ok) return asset;
  if (title) return shell;
  return new Response(shell.body, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
  });
}
