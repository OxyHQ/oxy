/**
 * `file_rendition_requests` — the rendition queue: a file whose rendition work
 * still has to be done. Workers claim rows straight from it
 * (`services/renditionRequests.ts`); there is no queue in front of it. One in
 * Redis was tried twice over: unbounded, it filled the queue node
 * (2026-10-20, 398,416 jobs, ~380 MB of 384 MB); bounded to a window over this
 * table, it admitted one background job at a time fleet-wide and 1.6M requests
 * waited behind it (2026-12-13).
 *
 * - `requested_at` — when the newest request was made, at millisecond
 *   precision (it comes back as a JS `Date`). The worker that settles a request
 *   deletes the row only if it still holds THIS value, so a file re-requested
 *   while it was being built (its content replaced) keeps its row.
 * - `enqueued_until` — a worker holds the row until then. NULL or past means
 *   due. The worker renews it while it works, so a killed task's work is
 *   claimed again within minutes.
 * - `heavy` — the work needs an encoder, and has its own worker slots.
 * - `attempts` — claims so far; work that keeps failing is given up on.
 *
 * Rows are deleted when their work ends — built, or given up — so the table is
 * exactly the backlog.
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, check, index, integer, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { timestamptz } from '@oxy.so/db';
import { files } from './files';

export const fileRenditionRequests = pgTable(
  'file_rendition_requests',
  {
    /** One request per file: a newer request replaces the older one. */
    fileId: text()
      .primaryKey()
      .references(() => files.id, { onDelete: 'cascade' }),
    requestedAt: timestamptz().notNull(),
    enqueuedUntil: timestamptz(),
    // Existing requests migrate to bulk. Writers explicitly select fresh or
    // repair; neither timestamps nor request identity are changed for priority.
    lane: text({ enum: ['fresh', 'repair', 'bulk'] })
      .notNull()
      .default('bulk'),
    heavy: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
  },
  (t) => [
    // The age of the backlog's head.
    index('file_rendition_requests_requested_at_idx').on(t.requestedAt, t.fileId),
    // A claim: one lane's due requests, oldest first, `file_id` making the
    // order total.
    index('file_rendition_requests_lane_requested_at_idx').on(t.lane, t.requestedAt, t.fileId),
    // The encoder slot's claim: a handful of rows among a lane's millions.
    index('file_rendition_requests_heavy_idx')
      .on(t.lane, t.requestedAt, t.fileId)
      .where(sql`${t.heavy}`),
    check('file_rendition_requests_lane_check', sql`${t.lane} in ('fresh', 'repair', 'bulk')`),
  ],
);
