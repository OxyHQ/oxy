import { optionalUserOrServiceAuth } from '../middleware/optionalAuth';
import express, { type Request, type Response } from 'express';
import { and } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { logger } from '../utils/logger';
import {
  normalizePeopleSearchTerm,
  peopleSearchMatch,
  peopleSearchOrder,
  peopleSearchPredicate,
} from '../utils/profileQuery';
import { peopleSearchPlan, servePeopleSearch } from '../services/peopleSearchMode.service';
import { foldedPeopleSearchPage } from '../utils/foldedPeopleSearch';
import { validate } from '../middleware/validate';
import { searchQuerySchema } from '../schemas/search.schemas';
import { publicUserColumns, toPublicUserView } from '../utils/publicUserProjection';
import { formatUserResponse } from '../utils/userTransform';
import { sendIfDatabaseReadOnly } from '../utils/databaseReadOnly';

const router = express.Router();
router.use(optionalUserOrServiceAuth);

type ValidatedSearchQuery = {
  query?: string;
  type?: 'all' | 'users';
  page: number;
  limit: number;
};

router.get('/', validate({ query: searchQuerySchema }), async (req: Request, res: Response) => {
  try {
    const { query, type = 'all', page, limit } = req.query as unknown as ValidatedSearchQuery;
    const skip = (page - 1) * limit;

    // Strip a single leading `@` so handle-style queries match stored usernames
    // (same rule as GET /profiles/search and POST /users/search). The term is
    // passed RAW from here: `peopleSearchMatch` escapes it for LIKE and binds it
    // as a parameter, so escaping it a second time on the way in would make
    // `a+b` search for a literal backslash.
    const term = normalizePeopleSearchTerm((query as string) || '');

    const results: {
      users: NonNullable<ReturnType<typeof formatUserResponse>>[];
      pagination: { page: number; limit: number; hasMore: boolean };
    } = { users: [], pagination: { page, limit, hasMore: false } };

    if (type === 'all' || type === 'users') {
      // Ordered BEFORE paging (`peopleSearchOrder` ends on the unique `id`) so
      // offset pagination is a strict total order and a row can never appear on
      // two pages or be skipped between them.
      const previous = () =>
        getDb()
          .select(publicUserColumns)
          .from(users)
          .where(and(peopleSearchPredicate(), peopleSearchMatch(term, { includeLocations: true })))
          .orderBy(...peopleSearchOrder(term))
          .offset(skip)
          .limit(limit);
      const folded = () => {
        const found = foldedPeopleSearchPage({ term, includeLocations: true, offset: skip, limit });
        return getDb()
          .select(publicUserColumns)
          .from(found.page)
          .innerJoin(users, found.account)
          .orderBy(...found.order);
      };
      const rows = await servePeopleSearch({
        surface: 'search',
        term,
        plan: await peopleSearchPlan(),
        page: (isFolded) => (isFolded ? folded() : previous()),
      });

      results.users = (
        await Promise.all(
          rows.map(async (row) => {
            const view = await toPublicUserView(row);
            return formatUserResponse({
              ...view,
              // This surface emits only the public consent leaf,
              // `privacySettings.fediverseSharing`, while `POST /users/search`
              // also emits the discoverability gate. The two differ on the wire
              // deliberately; keep each as it is.
              privacySettings: { fediverseSharing: view.privacySettings?.fediverseSharing },
            });
          }),
        )
      ).filter((user): user is NonNullable<typeof user> => user !== null);
      results.pagination.hasMore = rows.length === limit;
    }

    res.json(results);
  } catch (error) {
    if (sendIfDatabaseReadOnly(res, error)) return;
    logger.error('Search error:', error);
    res.status(500).json({
      message: 'Error performing search',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

export default router;
