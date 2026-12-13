// The theme a link from the lab carries (layout spec section 2.3). The tracker and the lab use two
// ports, so they are two browser origins and do not share localStorage.
export type Theme = 'dark' | 'light';

/** Where the other app lives. An env address wins. If not, it is the given port on the host name that
 *  the page uses (never "localhost": Sean opens the apps from other machines). */
export function peerUrl(port: number, envUrl: string | undefined, loc: { protocol: string; hostname: string }): string {
  const fromEnv = (envUrl ?? '').trim();
  return fromEnv ? fromEnv.replace(/\/+$/, '') + '/' : `${loc.protocol}//${loc.hostname}:${port}/`;
}

export function withTheme(url: string, theme: Theme): string {
  const u = new URL(url);
  u.searchParams.set('theme', theme);
  return u.toString();
}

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
