/**
 * The 301 for a profile URL whose username has a capital letter (ADR 0074).
 *
 * Every username is stored lowercase, so `/profiles/username/Alice` and
 * `/profiles/username/alice` are the same page and only the second is canonical. A
 * crawler, a cache or a link written by hand that still carries the capital is sent to
 * the lowercase URL, once, by whatever route serves the profile: nothing remembers the
 * old spelling, because it is not a name anybody holds, only a way of writing one.
 *
 * Only the path segment that names the account is rewritten; the rest of the URL (the
 * mount point, the query string) is what the caller sent, so the redirect is a path on
 * this origin and never a destination taken from the request.
 */
import type { Request, Response } from 'express';

/**
 * Answer a mixed-case username with a 301 to its lowercase URL; returns whether it did.
 *
 * `to` builds the lowercase URL's path from the lowercase username (the route knows where
 * its own segment sits). The query string is carried over untouched.
 */
export function redirectToLowercaseUsername(
  req: Request,
  res: Response,
  username: string,
  to: (lowercase: string) => string,
): boolean {
  const lowercase = username.toLowerCase();
  if (lowercase === username) return false;
  const queryStart = req.originalUrl.indexOf('?');
  const query = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);
  // A day: the mapping is a pure function of the URL, so it never goes stale, and a
  // crawler that follows it once need not ask again.
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.redirect(301, `${to(lowercase)}${query}`);
  return true;
}
