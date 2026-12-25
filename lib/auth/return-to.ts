const MAX_LENGTH = 2048;
// Backslashes and control characters are rewritten or dropped by URL parsers.
const UNSAFE_CHARACTER = /[\\\u0000-\u001f\u007f-\u009f]/;
// Encoded slashes, backslashes and control characters may be decoded by a later hop.
const UNSAFE_ENCODING = /%(?:2f|5c|[01][0-9a-f]|7f)/i;

/**
 * The only way to accept a user-supplied path to continue to (login, Google and Training sign-in).
 * Returns a path that stays on this origin, or the fallback when there is any doubt.
 */
export function safeLocalReturnTo(value: unknown, fallback = "/dashboard"): string {
  if (typeof value !== "string" || value.length > MAX_LENGTH) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || UNSAFE_CHARACTER.test(value)) return fallback;
  try {
    const base = new URL("https://flytally.local");
    const parsed = new URL(value, base);
    if (parsed.origin !== base.origin || UNSAFE_ENCODING.test(parsed.pathname)) return fallback;
    // Check the normalised path, not the input: dot segments disappear during parsing.
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
