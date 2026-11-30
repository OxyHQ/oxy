/**
 * The file retention pass's steps, defaults and bounds
 * (`fileRetention.service.ts`) — dependency-free, so the operator script can
 * validate its arguments before it loads anything that needs the database or
 * the object store.
 */

export const FILE_RETENTION_STEPS = [
  'federationCacheOrphans',
  'tombstoneRenditions',
  'unusedRenditions',
] as const;
export type FileRetentionStep = (typeof FILE_RETENTION_STEPS)[number];

/**
 * What runs when no step is named. `federationCacheOrphans` is opt-in: unlike
 * the other two it purges storage objects, not only rows.
 */
export const DEFAULT_FILE_RETENTION_STEPS: readonly FileRetentionStep[] = [
  'tombstoneRenditions',
  'unusedRenditions',
];

export const DEFAULT_UNUSED_DAYS = 30;
export const MIN_UNUSED_DAYS = 7;
/**
 * `federationCacheOrphans` leaves alone a cache entry Oxy handed out (created,
 * or returned again for the same bytes) within this: its holder may not have
 * recorded the id yet when it answers the holders query. Not an age rule —
 * Mention decides idleness — only the time an upload takes to be recorded.
 */
export const FEDERATION_CACHE_HANDED_OUT_SETTLE_MS = 60 * 60 * 1000;
export const DEFAULT_SCAN_WINDOW = 2000;
export const MIN_SCAN_WINDOW = 100;
export const DEFAULT_PAUSE_MS = 250;
export const DEFAULT_SLOW_BATCH_MS = 2000;
export const DEFAULT_MAX_SLOW_BATCHES = 5;
export const DEFAULT_OFF_PEAK_WINDOW: OffPeakWindow = { startHour: 1, endHour: 7 };

/** What `--apply` must be confirmed with. */
export const FILE_RETENTION_CONFIRMATION = 'delete-file-retention-rows';

/** Hours in UTC, `[startHour, endHour)`; a start after the end wraps midnight. */
export interface OffPeakWindow {
  startHour: number;
  endHour: number;
}

export function isInOffPeakWindow(now: Date, window: OffPeakWindow): boolean {
  const hour = now.getUTCHours();
  if (window.startHour === window.endHour) return true;
  return window.startHour < window.endHour
    ? hour >= window.startHour && hour < window.endHour
    : hour >= window.startHour || hour < window.endHour;
}
