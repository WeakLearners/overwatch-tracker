// The theme a link from the lab carries (layout spec section 2.3). The tracker and the lab use two
// ports, so they are two browser origins and do not share localStorage.
export type Theme = 'dark' | 'light';

/** The theme a link carries, or null when it carries none or something else. */
export function readThemeParam(search: string): Theme | null {
  const v = new URLSearchParams(search).get('theme');
  return v === 'dark' || v === 'light' ? v : null;
}

/** The theme to start with, and the address without `theme`. cleanUrl is null when the address stays. */
export function themeFromAddress(href: string, stored: string | null): { theme: Theme; cleanUrl: string | null } {
  const u = new URL(href);
  const fromLink = readThemeParam(u.search);
  if (!fromLink) return { theme: stored === 'dark' ? 'dark' : 'light', cleanUrl: null };
  u.searchParams.delete('theme');
  return { theme: fromLink, cleanUrl: u.toString() };
}
