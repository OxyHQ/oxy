/**
 * `file_media_changes` — when a file's playable media last changed, one row per
 * file: what `GET /assets/service/media-changes` is read from.
 *
 * A relying app copies a video's facts (ladder stamp, dimensions, duration,
 * size, captions, poster) from `POST /assets/service/by-ids`. A ladder is
 * published rung by rung, hours after the upload, and may be replaced long
 * after; without a change feed the app can only re-read every file it has.
 * Written IN THE TRANSACTION that changes the file, so a change is never
 * committed without it (`services/fileRepository.ts`). Also touched when an
 * application first references the file, so what was published before the
 * reference reaches it too.
 *
 * Its own table, not a column on `files`: the index it needs is built with it,
 * and the hot table is not altered.
 */

import { sql } from '@oxy.so/db/drizzle';
import { index, pgTable, text } from '@oxy.so/db/drizzle/pg-core';
import { timestamptz } from '@oxy.so/db';
import { files } from './files';

export const fileMediaChanges = pgTable(
  'file_media_changes',
  {
    fileId: text()
      .primaryKey()
      .references(() => files.id, { onDelete: 'cascade' }),
    /** Millisecond precision: it is a keyset cursor read back as a JS `Date`. */
    changedAt: timestamptz().notNull().default(sql`date_trunc('milliseconds', now())`),
  },
  (t) => [index('file_media_changes_changed_at_file_id_idx').on(t.changedAt, t.fileId)],
);
