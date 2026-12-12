/** Canonicalize only first-party legacy studio URLs; leave API and public routes alone. */
export function canonicalDashboardUrl(url: string): string {
  return url.replace(/^\/app(?=\/|\?|#|$)/, "/dashboard");
}
