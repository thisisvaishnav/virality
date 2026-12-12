const pageTitles: Readonly<Record<string, string>> = {
  "/": "Virality — One long video in. Ready-to-approve clips out.",
  "/pricing": "Pricing",
  "/faq": "FAQ",
  "/privacy": "Privacy",
  "/signup": "Create account",
  "/login": "Sign in",
  "/verify-email": "Verify email",
  "/auth/callback": "Verify email",
  "/reset-password": "Reset password",
  "/accept-invite": "Accept invite",
  "/dashboard": "Dashboard",
  "/dashboard/configure": "Configure clips",
  "/dashboard/library": "All Clips",
  "/dashboard/library/favorites": "Favorites",
  "/dashboard/calendar": "Calendar",
  "/dashboard/board": "Approval Board",
  "/dashboard/workspaces": "Workspaces",
  "/dashboard/billing": "Billing",
  "/dashboard/settings": "Settings",
  "/dashboard/help": "Get Help",
  "/dashboard/shortcuts": "Shortcuts",
  "/dashboard/report-issue": "Report Issue"
};

export function browserRouteId(pathname: string, type: "jobs" | "projects"): string | undefined {
  const prefix = `/dashboard/${type}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const segment = pathname.slice(prefix.length);
  if (!segment || segment.includes("/")) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

export function browserRouteTitle(pathname: string): string | undefined {
  const title = Object.hasOwn(pageTitles, pathname) ? pageTitles[pathname] : undefined;
  if (title) return pathname === "/" ? title : `${title} | Virality`;
  if (browserRouteId(pathname, "jobs")) return "Processing clips | Virality";
  if (browserRouteId(pathname, "projects")) return "Moment Review | Virality";
  return undefined;
}
