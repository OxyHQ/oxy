/**
 * What rendition work a file needs: none ahead of time, a light pass (image
 * renditions, a header probe) or an encoder (video ladder, audio).
 */

import type { FileRecord } from '../types/file.types';
import { skipsVideoLadder } from './federatedVideoRenditions';
import { renditionLaneFor } from './renditionRequests';
import { hasCurrentVideoRenditions } from './video-renditions';

/**
 * Images that arrive in floods get no renditions ahead of time: only their
 * dimensions are recorded, and each size is rendered by its first read
 * (`VariantService.ensureImageVariant`, which every `?variant=` read reaches).
 *
 * Measured 2026-12-13 on a 2% sample of the requests older than 12 hours, still
 * unrendered and so read on demand: 2-6% of federated and imported images had
 * been asked for at any size, almost always exactly one (`w320` for federated
 * posts, `w1280`/`w640` for imports). Rendering all seven sizes of ~260k such
 * images a day made ~1.8M objects a day of which a few percent were ever read.
 */
export function skipsEagerImageRenditions(
  file: Pick<FileRecord, 'mime' | 'purpose' | 'metadata'>,
): boolean {
  return file.mime.startsWith('image/') && renditionLaneFor(file) === 'bulk';
}

/**
 * Whether a file's rendition work runs ffmpeg for minutes rather than reading a
 * header or resizing a picture. Those run in their own worker slots.
 */
export function renditionNeedsEncoder(
  file: Pick<FileRecord, 'mime' | 'status' | 'purpose' | 'metadata' | 'systemOwner' | 'variants'>,
): boolean {
  if (file.status === 'deleted' || file.status === 'lost') return false;
  if (file.mime.startsWith('audio/')) return true;
  if (!file.mime.startsWith('video/') || file.status !== 'active') return false;
  return !skipsVideoLadder(file) && !hasCurrentVideoRenditions(file);
}
