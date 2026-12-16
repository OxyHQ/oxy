/**
 * Users Controller
 *
 * Controller for user-related operations that require more complex logic
 * or don't fit into the standard service pattern.
 */

import type { OptionalUserOrServiceRequest } from '../middleware/optionalAuth';
import { showAsCallerApplication } from '../utils/callerAppProfile';
import type { Request, Response, NextFunction } from 'express';
import { and } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { users } from '../db/schema/users';
import { peopleSearchPlan, servePeopleSearch } from '../services/peopleSearchMode.service';
import { foldedPeopleSearchPage } from '../utils/foldedPeopleSearch';
import { logger } from '../utils/logger';
import { BadRequestError, InternalServerError } from '../utils/error';
import { sendSuccess } from '../utils/asyncHandler';
import {
  normalizePeopleSearchTerm,
  peopleSearchMatch,
  peopleSearchOrder,
  peopleSearchPredicate,
} from '../utils/profileQuery';
import { publicUserColumns, toPublicUserView } from '../utils/publicUserProjection';
import { formatUserResponse } from '../utils/userTransform';

export class UsersController {
  /**
   * POST /users/search
   *
   * Search for users by username or name
   *
   * @body {string} query - Search query string
   * @returns {User[]} Array of matching users (max 5)
   */
  async searchUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { query } = req.body;

      if (!query || typeof query !== 'string' || query.trim().length === 0) {
        throw new BadRequestError('Search query is required and must be a non-empty string');
      }

      // Strip a single leading `@` (and trim) BEFORE sanitizing so a handle-style
      // query matches the STORED username: an atproto handle
      // `@adamrbjack.bsky.social` finds `adamrbjack.bsky.social@bsky.social`, and
      // a Mastodon `@user@host` matches `user@host`. Only ONE leading `@` is
      // removed — a mid-string `@` (the `user@host` separator) is preserved.
      // The term is passed RAW: `peopleSearchMatch` escapes it for LIKE and
      // binds it as a parameter, so escaping it here as well would make `a+b`
      // search for a literal backslash.
      const term = normalizePeopleSearchTerm(query);

      // Both queries rank as `GET /profiles/search` does, so the five an
      // autocomplete shows are the five best, in the same order every time —
      // without an ORDER BY they were whichever five the scan reached first.
      const previous = () =>
        getDb()
          .select(publicUserColumns)
          .from(users)
          .where(and(peopleSearchPredicate(), peopleSearchMatch(term)))
          .orderBy(...peopleSearchOrder(term))
          .limit(5);
      const folded = () => {
        const found = foldedPeopleSearchPage({ term, limit: 5 });
        return getDb()
          .select(publicUserColumns)
          .from(found.page)
          .innerJoin(users, found.account)
          .orderBy(...found.order);
      };
      const rows = await servePeopleSearch({
        surface: 'users',
        term,
        plan: await peopleSearchPlan(),
        page: (isFolded) => (isFolded ? folded() : previous()),
      });

      const formattedUsers = (
        await Promise.all(rows.map(async (row) => formatUserResponse(await toPublicUserView(row))))
      ).filter((user): user is NonNullable<typeof user> => user !== null);

      logger.debug('User search performed', {
        query: term,
        resultsCount: formattedUsers.length,
      });

      sendSuccess(
        res,
        await showAsCallerApplication(req as OptionalUserOrServiceRequest, res, formattedUsers),
      );
    } catch (error) {
      // Re-throw known errors
      if (error instanceof BadRequestError || error instanceof InternalServerError) {
        throw error;
      }

      // Log and wrap unexpected errors
      logger.error('Error in searchUsers:', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      throw new InternalServerError('Failed to search users');
    }
  }
}

export default new UsersController();
