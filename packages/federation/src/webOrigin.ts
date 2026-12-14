/**
 * The origin of the pages PEOPLE open for this instance's accounts, which an app
 * may serve on another host than its federation domain (the one in every actor
 * and object id). Shared by the actor document's `url` and the WebFinger
 * `profile-page` link so the two are spelled by one rule.
 */

/** `webOrigin` as a bare origin, or `https://<domain>` when the app names none. Throws on a value that is no URL. */
export function resolveWebOrigin(domain: string, webOrigin?: string): string {
  return webOrigin === undefined ? `https://${domain}` : new URL(webOrigin).origin;
}
