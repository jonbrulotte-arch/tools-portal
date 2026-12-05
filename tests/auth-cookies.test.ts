import { describe, expect, it } from "vitest";
import { authCookies, cookiePrefix, hasSessionCookie, sessionCookieName } from "@/lib/auth-cookies";

describe("sign-in cookie names", () => {
  const http = { AUTH_URL: "http://10.0.10.106:8016" };

  it("uses names of its own, not NextAuth's shared defaults", () => {
    expect(authCookies(http)).toEqual({
      sessionToken: { name: "tools-portal.session-token" },
      callbackUrl: { name: "tools-portal.callback-url" },
      csrfToken: { name: "tools-portal.csrf-token" },
    });
  });

  it("takes a prefix from AUTH_COOKIE_PREFIX, ignoring unsafe ones", () => {
    expect(cookiePrefix({ AUTH_COOKIE_PREFIX: "tools-portal-2" })).toBe("tools-portal-2");
    expect(cookiePrefix({ AUTH_COOKIE_PREFIX: "bad name;" })).toBe("tools-portal");
    expect(cookiePrefix({})).toBe("tools-portal");
  });

  it("adds the secure prefixes over HTTPS", () => {
    const https = { AUTH_URL: "https://tools.example.com" };
    expect(sessionCookieName(https)).toBe("__Secure-tools-portal.session-token");
    expect(authCookies(https).csrfToken.name).toBe("__Host-tools-portal.csrf-token");
  });

  it("sees only its own session cookie, whole or in chunks", () => {
    expect(hasSessionCookie(["tools-portal.session-token"], http)).toBe(true);
    expect(hasSessionCookie(["tools-portal.session-token.0", "tools-portal.session-token.1"], http)).toBe(true);
    // another platform on another port of the same server
    expect(hasSessionCookie(["authjs.session-token", "other.session-token"], http)).toBe(false);
    expect(hasSessionCookie(["tools-portal.session-token.x"], http)).toBe(false);
  });
});
