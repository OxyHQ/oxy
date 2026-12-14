/**
 * Where a first-party application's content lives on the web, so a claim that
 * names a PAGE (a Mention post) is locatable without a person.
 *
 * A DMCA notice must identify the infringing material "with information
 * reasonably sufficient to permit the service provider to locate" it
 * (17 U.S.C. § 512(c)(3)(A)(iii)). For a file on Oxy Files that is its URL
 * (`contentClaimUrls.ts`); for a post it is the post's page. Oxy never fetches a
 * claimant's URL (an intake that did would be an SSRF probe): it reads the host
 * and the path, and the application is told to restrict the entity they name.
 *
 * The table is DATA a first-party application owns the shape of. When an
 * application changes a route it changes its row here in the same change.
 * Mention's routes are `https://mention.org/p/<postId>`
 * (docs/moderation/legal-flows-design.md §3.1.1).
 */

export interface FirstPartyContentRoute {
  /** What the entity is called in the application (`directive.entity_type`). */
  entityType: string;
  /** The path with one `:id` segment, e.g. `/p/:id`. */
  path: string;
}

export interface FirstPartyContentSite {
  applicationId: string;
  hosts: readonly string[];
  routes: readonly FirstPartyContentRoute[];
}

/** Mention's application id (`MENTION_SERVICE_APPLICATION_ID` in its contracts). */
export const MENTION_APPLICATION_ID = '6a2f851751b784a86fd0e916';

export const FIRST_PARTY_CONTENT_SITES: readonly FirstPartyContentSite[] = [
  {
    applicationId: MENTION_APPLICATION_ID,
    hosts: ['mention.org', 'www.mention.org', 'mention.earth', 'www.mention.earth'],
    routes: [{ entityType: 'post', path: '/p/:id' }],
  },
];

export interface FirstPartyContentMatch {
  applicationId: string;
  entityType: string;
  entityId: string;
}

/** An entity id in a path: opaque, but bounded and free of anything that is not an id. */
const ENTITY_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** What a page URL names in a first-party application, or null. Reads the host and path only. */
export function matchFirstPartyContentUrl(rawUrl: string): FirstPartyContentMatch | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);
  for (const site of FIRST_PARTY_CONTENT_SITES) {
    if (!site.hosts.includes(host)) continue;
    for (const route of site.routes) {
      const pattern = route.path.split('/').filter(Boolean);
      if (pattern.length !== segments.length) continue;
      let id: string | null = null;
      const matches = pattern.every((part, index) => {
        if (part === ':id') {
          id = segments[index] ?? null;
          return id !== null && ENTITY_ID.test(id);
        }
        return part === segments[index];
      });
      if (matches && id) {
        return { applicationId: site.applicationId, entityType: route.entityType, entityId: id };
      }
    }
  }
  return null;
}
