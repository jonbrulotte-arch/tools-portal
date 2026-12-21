// Sign-in cookie names of our own. Browsers keep cookies per host name, not per port, so every platform served
// from the same server shares one cookie jar: with NextAuth's default names ("authjs.session-token"), signing in
// to another platform on another port replaced our session and signed people out here. Shared by the auth config
// and the proxy (no Node-only imports).

const DEFAULT_PREFIX = "tools-portal";

/** The cookie name prefix: AUTH_COOKIE_PREFIX (two copies of the portal on one host), else "tools-portal". */
export function cookiePrefix(env: Record<string, string | undefined> = process.env): string {
  const p = (env.AUTH_COOKIE_PREFIX ?? "").trim();
  return /^[A-Za-z0-9_-]{1,40}$/.test(p) ? p : DEFAULT_PREFIX;
}

/** Secure cookies (and their __Secure- name prefix) when the portal is served over HTTPS. */
export function secureCookies(env: Record<string, string | undefined> = process.env): boolean {
  return (env.AUTH_URL ?? env.APP_URL ?? "").trim().toLowerCase().startsWith("https:");
}

export function sessionCookieName(env: Record<string, string | undefined> = process.env): string {
  return `${secureCookies(env) ? "__Secure-" : ""}${cookiePrefix(env)}.session-token`;
}

/** NextAuth's `cookies` option: our names for the cookies a credentials sign-in uses (options stay NextAuth's). */
export function authCookies(env: Record<string, string | undefined> = process.env) {
  const secure = secureCookies(env);
  const p = cookiePrefix(env);
  return {
    sessionToken: { name: sessionCookieName(env) },
    callbackUrl: { name: `${secure ? "__Secure-" : ""}${p}.callback-url` },
    csrfToken: { name: `${secure ? "__Host-" : ""}${p}.csrf-token` },
  };
}

/** Whether the request carries our session cookie (NextAuth splits a large one into name.0, name.1, …). */
export function hasSessionCookie(names: string[], env: Record<string, string | undefined> = process.env): boolean {
  const name = sessionCookieName(env);
  return names.some((n) => n === name || (n.startsWith(`${name}.`) && /^\d+$/.test(n.slice(name.length + 1))));
}
