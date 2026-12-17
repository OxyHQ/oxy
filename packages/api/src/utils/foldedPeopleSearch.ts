/**
 * People search over the folded documents (`db/schema/peopleSearch.ts`), which
 * ignores accents and letter forms. `services/peopleSearchMode.service.ts` says
 * when it is served; `profileQuery.ts` holds the previous query over `users`,
 * whose results this one keeps.
 *
 * ## One table answers a search
 *
 * The match, who may be listed, the filters, the order and the page are all read
 * from `people_search_documents`; `users` is read for the accounts of the page
 * alone. A broad term matches hundreds of thousands of accounts, and visiting
 * each one's `users` row to test and rank it is what makes such a search slow.
 *
 * The page's accounts are still held to `peopleSearchPredicate()` as they are
 * read, so that a document that had somehow fallen behind could shorten a page,
 * never list somebody who asked not to be.
 */

import { qualified } from '@oxy.so/db';
import { federatedUsernameFromUpstreamUrl } from '@oxy.so/federation';
import { and, eq, type SQL, sql } from '@oxy.so/db/drizzle';
import { organizationProfiles } from '../db/schema/organizationProfiles';
import { peopleSearchDocuments, peopleSearchPlaces } from '../db/schema/peopleSearch';
import { PEOPLE_SEARCH_FOLD_FUNCTION } from '../db/schema/peopleSearchTriggers';
import { users } from '../db/schema/users';
import {
  canonicalExternalUserIdsQuery,
  identityGroupCandidatesQuery,
} from '../services/externalIdentityRegistry.service';
import { blueskyAcctFromHandle } from '../services/federation/handles';
import {
  MIN_FUZZY_TERM_LENGTH,
  type PeopleSearchFilters,
  peopleSearchPredicate,
  peopleSearchTierCase,
} from './profileQuery';

export interface FoldedPeopleSearch {
  /** The normalized term (`normalizePeopleSearchTerm`), raw: it is folded and escaped here. */
  term: string;
  /** Search the description too (default: true). */
  includeDescription?: boolean;
  /** Search the saved places' name, city and country (`GET /search`). */
  includeLocations?: boolean;
  /**
   * `GET /profiles/search`: answer with the canonical account of each matched
   * identity, and count the whole result.
   */
  canonical?: boolean;
  filters?: PeopleSearchFilters;
  offset?: number;
  limit: number;
}

/** Combining blocks the database fold removes (`db/schema/peopleSearchTriggers.ts`). */
const FOLDED_AWAY_MARKS = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]/g;

/**
 * A term as the database fold will leave it, as far as choosing a query shape
 * needs: how long it is. Never for comparing — the database folds what it
 * compares. A newline folds to a space; the stroked letters fold one for one.
 */
export function foldedTermLength(term: string): number {
  const shape = term
    .normalize('NFKD')
    .replace(FOLDED_AWAY_MARKS, '')
    .normalize('NFC')
    .replace(/\n/g, ' ')
    .replace(/^ +| +$/g, '');
  return Array.from(shape).length;
}

/** A term, folded in the database exactly as the stored documents were. */
function foldedTerm(term: string): SQL {
  return sql`btrim(${sql.raw(PEOPLE_SEARCH_FOLD_FUNCTION)}(${term}::text))`;
}

/**
 * {@link foldedTerm} as a LITERAL inside a LIKE pattern. Escaped AFTER folding,
 * in the database: folding turns the fullwidth and small forms of `%`, `_` and
 * the backslash into those characters, so a term escaped first would carry live
 * wildcards.
 */
function foldedLikeLiteral(term: string): SQL {
  return sql`replace(replace(replace(${foldedTerm(term)}, ${sql.raw(String.raw`'\', '\\'`)}), ${sql.raw(String.raw`'%', '\%'`)}), ${sql.raw(String.raw`'_', '\_'`)})`;
}

/** The documents' columns, qualified: they are named inside nested queries. */
const document = {
  userId: qualified(peopleSearchDocuments.userId),
  username: qualified(peopleSearchDocuments.username),
  nameFirst: qualified(peopleSearchDocuments.nameFirst),
  nameLast: qualified(peopleSearchDocuments.nameLast),
  nameDisplay: qualified(peopleSearchDocuments.nameDisplay),
  searchText: qualified(peopleSearchDocuments.searchText),
  listable: qualified(peopleSearchDocuments.listable),
  type: qualified(peopleSearchDocuments.type),
  kind: qualified(peopleSearchDocuments.kind),
  rankWeight: qualified(peopleSearchDocuments.rankWeight),
  usernameLength: qualified(peopleSearchDocuments.usernameLength),
};

function nameLike(pattern: SQL): SQL {
  return sql`(${document.username} like ${pattern} or ${document.nameFirst} like ${pattern}
    or ${document.nameLast} like ${pattern} or ${document.nameDisplay} like ${pattern})`;
}

/** An account whose username is exactly this, on the index that keeps usernames unique. */
function accountNamed(username: string): SQL {
  return sql`select ${qualified(users.id)} from ${users} where lower(btrim(${qualified(users.username)})) = ${username}`;
}

/**
 * Whether the row of the documents matches the term. The same shapes as
 * `peopleSearchMatch` — a pasted profile URL names one account; below the trigram
 * floor a prefix of a name, above it a substring; a Bluesky handle's exact
 * account beside either — with both sides folded. The text is stored folded, so
 * it is compared as it is.
 *
 * `peopleSearchMatch` measures the floor on the term escaped for LIKE, where a
 * typed `\`, `%` or `_` counts twice, so `a_` is a substring search there. It
 * is one here too.
 *
 * `search_text` holds one field per line and no folded term holds a newline, so
 * one `LIKE` over it is exactly "some field contains the term", with nothing to
 * re-check.
 */
export function foldedPeopleSearchMatch(
  term: string,
  options: Pick<FoldedPeopleSearch, 'includeDescription' | 'includeLocations'> = {},
): SQL {
  const { includeDescription = true, includeLocations = false } = options;
  const upstream = federatedUsernameFromUpstreamUrl(term);
  if (upstream !== undefined) return sql`${document.userId} in (${accountNamed(upstream)})`;

  /** Queries of account ids found other than by their own document. */
  const others: SQL[] = [];
  const blueskyAcct = blueskyAcctFromHandle(term);
  if (blueskyAcct) others.push(accountNamed(blueskyAcct));

  const length = foldedTermLength(term);
  let own: SQL | undefined;
  // A term that folds to nothing would make the pattern `%%`, which is everybody.
  if (length > 0 || term === '') {
    const literal = foldedLikeLiteral(term);
    const typedEscapes = term.match(/[\\%_]/g)?.length ?? 0;
    if (length + typedEscapes < MIN_FUZZY_TERM_LENGTH) {
      own = nameLike(sql`(${literal} || '%')`);
    } else {
      const pattern = sql`('%' || ${literal} || '%')`;
      const text = sql`${document.searchText} like ${pattern}`;
      // Without the description, the trigram match narrows and the names decide.
      own = includeDescription ? text : and(text, nameLike(pattern));
      if (includeLocations) {
        others.push(
          sql`select ${qualified(peopleSearchPlaces.userId)} from ${peopleSearchPlaces}
            where ${qualified(peopleSearchPlaces.searchText)} like ${pattern}`,
        );
      }
    }
  }
  if (others.length === 0) return own ?? sql`false`;

  // One `union`, each side on its own index: OR-ing a second table into the
  // predicate would force a scan.
  const found = own
    ? [sql`select ${document.userId} from ${peopleSearchDocuments} where ${own}`, ...others]
    : others;
  return sql`${document.userId} in (${sql.join(found, sql` union `)})`;
}

/** `peopleSearchPredicate()` as the documents answer it. */
function listed(): SQL {
  // Few accounts are organizations, and only they look their directory profile up.
  return sql`${document.listable} and (${document.kind} <> 'organization' or exists (
    select 1 from ${organizationProfiles}
    where ${qualified(organizationProfiles.accountId)} = ${document.userId}
      and ${qualified(organizationProfiles.status)} in ('active', 'inactive')))`;
}

/** The tiers of `peopleSearchRelevance`, over the folded documents. */
function relevance(term: string): SQL {
  const rankTerm = federatedUsernameFromUpstreamUrl(term) ?? term;
  const literal = foldedLikeLiteral(rankTerm);
  return peopleSearchTierCase({
    username: document.username,
    display: document.nameDisplay,
    fullName: sql`concat_ws(' ', ${document.nameFirst}, ${document.nameLast})`,
    first: document.nameFirst,
    last: document.nameLast,
    exact: foldedTerm(rankTerm),
    blueskyAcct: foldedTerm(blueskyAcctFromHandle(term) ?? rankTerm),
    prefix: sql`(${literal} || '%')`,
    wordPrefix: sql`('% ' || ${literal} || '%')`,
    federated: sql`${document.type} = 'federated'`,
    substring: nameLike(sql`('%' || ${literal} || '%')`),
  });
}

/** The whole ranked, paged result, read from the documents. */
export function foldedPeopleSearchRanking(search: FoldedPeopleSearch): SQL {
  const { term, canonical = false, filters = {}, offset = 0, limit } = search;
  const match = foldedPeopleSearchMatch(term, search);
  const shown = and(
    listed(),
    filters.type ? sql`${document.type} = ${filters.type}` : undefined,
    filters.kind ? sql`${document.kind} = ${filters.kind}` : undefined,
  ) as SQL;
  const columns = sql`${document.userId} as user_id,
    ${relevance(term)} as tier,
    (${document.type} = 'federated') as federated,
    ${document.rankWeight} as rank_weight,
    ${document.usernameLength} as username_length`;
  // `peopleSearchOrder`, the strict total order paging depends on.
  const order = sql`order by tier asc, federated asc, rank_weight desc,
    username_length asc nulls last, user_id asc
    offset ${offset} limit ${limit}`;

  if (!canonical) {
    return sql`select ${columns} from ${peopleSearchDocuments}
      where ${and(shown, match)} ${order}`;
  }

  // An account with no linked identity is its own canonical account, so only the
  // matched ones that may be linked go through the identity graph; every account
  // that can come out of it is one of those candidates, so the halves never
  // share a row.
  const matchedCandidates = sql`select ${document.userId} from people_search_candidates
    join ${peopleSearchDocuments} on ${document.userId} = people_search_candidates.user_id
    where ${and(listed(), match)}`;
  // The one-time `exists` spares a search that matches nobody the candidates.
  return sql`with people_search_candidates as materialized (
      select candidate.user_id from (${identityGroupCandidatesQuery()}) as candidate(user_id)
      where exists (select 1 from ${peopleSearchDocuments} where ${and(listed(), match)})
    )
    select found.*, count(*) over ()::int as total from (
      select ${columns} from ${peopleSearchDocuments}
        where ${and(shown, match)} and not exists (
          select 1 from people_search_candidates
          where people_search_candidates.user_id = ${document.userId})
      union all
      select ${columns} from ${peopleSearchDocuments}
        where ${document.userId} in ${canonicalExternalUserIdsQuery(matchedCandidates)}
          and ${shown}
    ) as found ${order}`;
}

/**
 * One page of a folded people search, to select account rows through:
 *
 * ```ts
 * const found = foldedPeopleSearchPage(search);
 * db.select(columns).from(found.page).innerJoin(users, found.account).orderBy(...found.order);
 * ```
 *
 * The join is also where the accounts themselves have the last word on who is
 * listed, whatever chose the page.
 */
export function foldedPeopleSearchPage(search: FoldedPeopleSearch) {
  return {
    page: sql`(${foldedPeopleSearchRanking(search)}) as people_search_page`,
    account: and(eq(users.id, sql`people_search_page.user_id`), peopleSearchPredicate()) as SQL,
    order: [
      sql`people_search_page.tier asc`,
      sql`people_search_page.federated asc`,
      sql`people_search_page.rank_weight desc`,
      sql`people_search_page.username_length asc nulls last`,
      sql`people_search_page.user_id asc`,
    ],
    /** The size of the whole result; only a `canonical` search counts it. */
    total: sql<number>`people_search_page.total`,
  };
}
