// Google Translate's free web endpoint, the one the Python deep_translator package uses (no API key). Requests go
// one at a time, a few a second; busy answers are retried. Google can block the endpoint for a while if it's used
// heavily, so a translator that keeps failing stops the run instead of writing anything.

/** Translates text from one language to another (Google's language codes, e.g. "en" → "fr"). */
export interface Translator {
  translate(text: string, target: string): Promise<string>;
}

type Wait = (ms: number) => Promise<unknown>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ENDPOINT = "https://translate.google.com/m";
/** Google's limit for one request; longer text is split. */
export const MAX_CHARS = 4500;
/** At least this long between requests (about 3 a second). */
const MIN_INTERVAL_MS = 350;
const RETRY_MS = [2000, 10_000, 30_000];
const TIMEOUT_MS = 30_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", "#39": "'" };

/** Decodes the HTML entities in Google's answer. */
export function htmlUnescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The translation in Google's mobile page, or null when the page has none (e.g. a "blocked" page). */
export function parseTranslation(html: string): string | null {
  const m = /<div[^>]*class="(?:t0|result-container)"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  if (!m) return null;
  return htmlUnescape(m[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
}

/** Splits text into pieces of at most `max` characters, at line or sentence ends where possible. */
export function splitText(text: string, max = MAX_CHARS): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
    if (cut < max / 2) cut = window.lastIndexOf(" ");
    if (cut < max / 2) cut = max - 1;
    out.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
  }
  if (rest) out.push(rest);
  return out;
}

class Retryable extends Error {}

/** Google Translate (free endpoint) from `source` (default English). */
export function googleTranslator(opts: { source?: string; fetch?: Fetch; wait?: Wait; minIntervalMs?: number } = {}): Translator & { requests: () => number } {
  const source = opts.source ?? "en";
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const wait = opts.wait ?? sleep;
  const minInterval = opts.minIntervalMs ?? MIN_INTERVAL_MS;
  let last = 0;
  let count = 0;
  // one request at a time, in order
  let queue: Promise<unknown> = Promise.resolve();

  const once = async (text: string, target: string): Promise<string> => {
    const gap = last + minInterval - Date.now();
    if (gap > 0) await wait(gap);
    last = Date.now();
    count++;
    const q = new URLSearchParams({ sl: source, tl: target, q: text });
    let res: Response;
    try {
      res = await doFetch(`${ENDPOINT}?${q}`, { headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.8" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new Retryable(`Couldn't reach Google Translate (${err instanceof Error ? err.message : String(err)})`);
    }
    if (res.url.includes("/sorry/")) throw new Retryable(`Google Translate is blocking requests from this server ("unusual traffic", HTTP ${res.status})`);
    if (res.status === 429 || res.status >= 500) throw new Retryable(`Google Translate is refusing requests (HTTP ${res.status})`);
    if (!res.ok) throw new Error(`Google Translate answered HTTP ${res.status}`);
    const out = parseTranslation(await res.text());
    if (out == null) throw new Retryable("Google Translate didn't return a translation (it may be blocking requests)");
    return out;
  };

  const withRetry = async (text: string, target: string): Promise<string> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(text, target);
      } catch (err) {
        if (!(err instanceof Retryable) || attempt >= RETRY_MS.length) throw new Error(err instanceof Error ? err.message : String(err));
        await wait(RETRY_MS[attempt]);
      }
    }
  };

  return {
    requests: () => count,
    translate(text, target) {
      const run = async () => {
        const pieces = splitText(text);
        if (pieces.length === 1) return withRetry(text, target);
        // long text: each piece on its own, joined again with the line break or space it was split at
        let out = "";
        for (const piece of pieces) {
          if (piece.trim()) out += (await withRetry(piece.trim(), target)).trim();
          out += piece.endsWith("\n") ? "\n" : " ";
        }
        return out.trimEnd();
      };
      const p = queue.then(run, run);
      queue = p.catch(() => undefined);
      return p;
    },
  };
}
