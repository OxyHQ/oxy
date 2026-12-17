import {
  assertPhysicalStoragePathSupported,
  meteredOwnerId,
  storageAccountForOwner,
} from './storageQuota.service';
import {
  reserveStorageBytes,
  reserveStorageBytesWithinTransaction,
  assertStorageReservationWritable,
  releaseTerminalMultipartReservation,
  releaseUnwrittenStorageReservation,
} from './storageByteReservation.service';
import { createWriteStream, createReadStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { loadProductBillingCatalogue } from './productBillingCatalogue.service';
import crypto from 'crypto';
import { Readable, Transform } from 'stream';
import { and, eq, isNull, sql } from '@oxy.so/db/drizzle';
import { normalizeInlineText } from '@oxy.so/core';
import {
  readResponseBody,
  safeFetch,
  SsrfRejection,
  type SafeFetchResult,
} from '@oxy.so/core/server';
import type { S3Service } from './s3Service';
import { FEDERATION_MEDIA_CACHE_PURPOSE, isAllowedCacheMime } from '../constants/federationCache';
import { ImageNotRenderableError, VariantService } from './variantService';
import { getDb, type Transaction } from '../config/postgres';
import {
  FILE_LIVE_STATUSES,
  FILE_LIVE_STATUS_SQL_LIST,
  files as filesTable,
} from '../db/schema/files';
import { storageByteReservations } from '../db/schema/storageByteReservations';
import {
  recordFileStorageDeletion,
  recordFileStorageRelocation,
} from './accountStorageDeletion.service';
import {
  deleteObjectsNoLiveRowUses,
  runStorageDeletionBatch,
} from './accountStorageDeletion.worker';
import { withContentHashLock } from './contentHashLock';
import {
  ContentBlockedError,
  assertContentNotBlocked,
  isContentBlocked,
  refuseBlockedFile,
} from './contentClaims/contentBlocklist';
import { enqueueAssetVariantGeneration } from '../queue/assetVariants.queue';
import { renditionLaneFor } from './renditionRequests';
import { renditionNeedsEncoder } from './renditionPlan';
import {
  buildCdnUrl,
  cdnUrlForStorageKey,
  applyPublicPrefix,
  stripPublicPrefix,
  isPublicKey,
  isServedPublicly,
  storageKeyForVisibility,
  IMMUTABLE_ASSET_CACHE_CONTROL,
} from '../config/cdn';
import { getCdnInvalidationQueue } from './cdnInvalidation';
import { recordFileEvents } from './fileEvents.service';
import {
  invalidateDeletedApplicationFiles,
  type DeletedApplicationContent,
} from './applicationDeletion.service';
import { logger } from '../utils/logger';
import { ApiError, ForbiddenError, NotFoundError } from '../utils/error';
import type {
  AssetInitResponse,
  AssetCompleteRequest,
  AssetLinkRequest,
  AssetDeleteSummary,
} from '../types/asset.types';
import type {
  FileOwner,
  FilePurpose,
  FileRecord,
  FileVariantRecord,
  FileVisibility,
} from '../types/file.types';

import { mediaPrivacyService } from './mediaPrivacyService';
import type { SupervisedAssetPolicy } from './supervisionPolicy.service';
import type { MediaAccessContext } from '../types/mediaPrivacy.types';
import fileCache from '../utils/fileCache';
import { BadRequestError } from '../utils/error';
import { isDeclaredImageContentValid } from '../utils/imageContentSignature';
import { isSvgType, readBounded, sanitizeSvg, SVG_MAX_BYTES } from '../utils/svgSanitizer';
import { withoutServerOwnedMetadata } from '../utils/serverOwnedMetadata';
import {
  assertEncryptedVisibility,
  assertSameEncryption,
  ENCRYPTED_FILE_MIME,
  encryptedFileApplicationId,
  encryptedFileMetadata,
  isEncryptedFile,
} from '../utils/encryptedFiles';
import { freeableEncryptedFileIds } from './encryptedFileStorage.service';
import {
  deleteFileReference,
  deleteVariant,
  findFileById,
  findFilesByIds,
  findLiveFileBySha256ForOwner,
  findLiveFilesBySha256,
  findLiveStorageSourceBySha256,
  insertFile,
  isStorageKeyUsedByOtherLiveRow,
  insertFileReference,
  isUniqueViolation,
  listFilesByOwner,
  classifyApplicationFileDeleteRefusal,
  classifyAccountFileDeleteRefusal,
  classifyFederatedDeleteRefusal,
  listFilesByApplication,
  markFileLostRow,
  reactivateTrashedFile,
  tombstoneApplicationFile,
  tombstoneUnheldAccountFile,
  tombstoneFederatedFileForApp,
  tombstoneFile,
  tombstoneOrphanedFederationCacheFile,
  touchFederationCacheFileHandedOut,
  tombstoneFileIfDue,
  trashAccountFile,
  trashUnreferencedApplicationFile,
  type ApplicationFileCursor,
  type FileReferenceKey,
  type OwnerFileListing,
  updateFile,
  updateVariantKey,
} from './fileRepository';
import { isHlsRenditionVariant, playlistSiblingKey, playlistUris } from './hlsPlaylist';

/**
 * A readable stream that may also emit the HTTP `'aborted'` event. Express
 * requests (`IncomingMessage`) are `Readable` AND emit `'aborted'` when the
 * client disconnects; `Readable`'s own typings do not declare that event, so
 * we widen the listener overloads here instead of casting.
 */
/**
 * An uploaded SVG as it is stored: the sanitized document, with the server's
 * record of the sanitization (`metadata.svg`) replacing anything the caller sent
 * under that key (ADR 0043 stage 4c, `utils/svgSanitizer.ts`).
 */
function sanitizedSvgUpload(
  bytes: Buffer,
  metadata: Record<string, unknown> | undefined,
): { bytes: Buffer; metadata: Record<string, unknown> } {
  const sanitized = sanitizeSvg(bytes);
  return {
    bytes: sanitized.bytes,
    metadata: { ...(withoutServerOwnedMetadata(metadata) ?? {}), svg: sanitized.record },
  };
}

/** The presigned two-step upload never carries an SVG: the API must read it to sanitize it. */
export function svgRequiresSanitizationError(): ApiError {
  return new ApiError(
    415,
    "An SVG must be uploaded through POST /assets/upload (the SDK's assets.upload), which sanitizes it; the presigned upload stores bytes Oxy never reads",
    'SVG_UPLOAD_REQUIRES_SANITIZATION',
  );
}

/** {@link sanitizedSvgUpload} for a streamed upload: read it (bounded), then stream the sanitized bytes. */
async function sanitizedSvgStream(
  source: AbortableReadable,
  maxBytes: number,
  options: StreamedMediaOptions,
): Promise<{ source: AbortableReadable; maxBytes: number; options: StreamedMediaOptions }> {
  const raw = await readBounded(source, Math.min(maxBytes, SVG_MAX_BYTES));
  const { bytes, metadata } = sanitizedSvgUpload(raw, options.metadata);
  return {
    source: Readable.from([bytes]) as AbortableReadable,
    maxBytes: bytes.length,
    options: { ...options, metadata },
  };
}

type AbortableReadable = Readable & {
  on(event: 'aborted', listener: () => void): AbortableReadable;
  removeListener(event: 'aborted', listener: () => void): AbortableReadable;
};

interface StreamedMediaOptions {
  owner: FileOwner;
  purpose: FilePurpose;
  visibility: FileVisibility;
  metadata: Record<string, unknown>;
  tempPrefix: string;
  logLabel: string;
  /**
   * `federated`: the owner's existing row for these bytes is reused only when it
   * is ALREADY this owner's federated media from this app (idempotent re-upload);
   * any other row of the same owner is refused. Otherwise the owner's existing
   * row is simply reused.
   */
  dedupeScope?: 'federated';
  /** `federated` scope only: the application uploading. */
  uploaderAppId?: string;
}

/** A streamed upload's stored row, and whether an EXISTING row was reused. */
export interface StreamedMediaResult {
  file: FileRecord;
  /**
   * True when no new row was created: THIS owner already held a live row for
   * these bytes and it was returned. Rows are per owner, so a reused row is
   * always the uploader's own — never another owner's — but it may already be
   * referenced elsewhere, so a caller must reference-check it before deleting.
   */
  deduplicated: boolean;
}

/**
 * The existing row is already this owner's federated media, uploaded by this
 * application — the only shape a federated re-upload may reuse. Every term is
 * one the federated delete route also requires, so a reused id is exactly one
 * the same caller could already delete.
 */
function isSameFederatedUpload(file: FileRecord, options: StreamedMediaOptions): boolean {
  const appId = options.uploaderAppId;
  return (
    typeof appId === 'string' &&
    appId.length > 0 &&
    file.purpose === 'user' &&
    file.ownerUserId !== null &&
    file.ownerUserId === options.owner.ownerUserId &&
    file.metadata?.source === 'federation' &&
    file.metadata?.serviceAppId === appId
  );
}

/** Outcome of {@link AssetService.deleteApplicationFile}. */
export type ApplicationFileDeleteOutcome = 'deleted' | 'not_found' | 'in_use';

/**
 * Outcome of {@link AssetService.markFileLost}: `lost` — moved; `present` — an
 * object is there (or a federated copy was just re-fetched), nothing changed;
 * `not_live` — no live row by that id; `federation_cache` — refused, a cache
 * entry is evicted by its using service instead (ADR 0043 D5).
 */
export type MarkFileLostOutcome = 'lost' | 'present' | 'not_live' | 'federation_cache';

/** Outcome of {@link AssetService.deleteFederatedMediaForApp} for one id. */
export type FederatedMediaDeleteOutcome = 'deleted' | 'not_found' | 'in_use' | 'forbidden';

/** Lease owner for ledger rows a delete drains inline (the worker has its own). */
const STORAGE_DELETION_DRAIN_OWNER = `asset-delete:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;

/** How long a second upload of the same bytes waits for the first, below the 30 s request limit. */
const IDENTICAL_UPLOAD_WAIT_MS = 25_000;
/** How long a streamed original's hold shields its key while the PUT holds no lock. */
const STREAMED_PUT_LEASE_MS = 60 * 60_000;

const FEDERATION_REPAIR_MAX_BYTES = 10 * 1024 * 1024;
/** Headers deadline of a repair download, and its whole-request `AbortSignal`. */
const FEDERATION_REPAIR_FETCH_TIMEOUT_MS = 15_000;
/** Whole-body deadline of a repair download (≤ 10 MiB): the fetch's own budget. */
const FEDERATION_REPAIR_BODY_TIMEOUT_MS = 15_000;
const FEDERATION_REPAIR_MAX_REDIRECTS = 3;
const FEDERATION_REPAIR_USER_AGENT = 'OxyHQ/1.0 (Federation Asset Repair)';

/**
 * How long a repair whose remote bytes did not hash to the record's `sha256` is
 * refused without downloading again. The repair runs on public stream reads, so
 * without this every read of such an asset would re-download and re-hash a
 * source already known to be wrong. Bounded in time AND size: a mismatch is
 * never remembered as a success, and it expires so a remote that reverts to the
 * original bytes is repaired on a later read.
 */
const FEDERATION_REPAIR_MISMATCH_TTL_MS = 15 * 60 * 1000;
const FEDERATION_REPAIR_MISMATCH_MAX_ENTRIES = 1000;

/** fileId → the repair attempt in progress, shared by concurrent reads. */
const federationRepairsInFlight = new Map<string, Promise<boolean>>();

/** fileId → epoch ms until which a repair of that file is not re-attempted. */
const federationRepairMismatches = new Map<string, number>();

function isRecentFederationRepairMismatch(fileId: string): boolean {
  const until = federationRepairMismatches.get(fileId);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  federationRepairMismatches.delete(fileId);
  return false;
}

function recordFederationRepairMismatch(fileId: string): void {
  federationRepairMismatches.delete(fileId);
  if (federationRepairMismatches.size >= FEDERATION_REPAIR_MISMATCH_MAX_ENTRIES) {
    // Map iteration is insertion order, so the first key is the oldest entry.
    const oldest = federationRepairMismatches.keys().next().value;
    if (oldest !== undefined) federationRepairMismatches.delete(oldest);
  }
  federationRepairMismatches.set(fileId, Date.now() + FEDERATION_REPAIR_MISMATCH_TTL_MS);
}

/** Test seam: forget every remembered repair mismatch. */
export function clearFederationRepairMismatches(): void {
  federationRepairMismatches.clear();
}

/** The host of a repair URL, for logs: the full URL may carry credentials. */
function repairUrlHost(remoteUrl: string): string | null {
  try {
    return new URL(remoteUrl).host;
  } catch {
    return null;
  }
}

/**
 * Encrypted files one `freeEncryptedStorage` call deletes, each its own
 * commit: small enough to answer well inside the load balancer's 60 seconds;
 * the client calls again while `hasMore`.
 */
export const FREE_ENCRYPTED_STORAGE_BATCH = 200;

export class AssetService {
  private variantService: VariantService;

  constructor(private s3Service: S3Service) {
    this.variantService = new VariantService(s3Service);
  }

  /**
   * Batch reverse content-address lookup: resolve many content hashes to live
   * file records in a single query, used by the service-token
   * `POST /assets/service/by-sha256` route.
   *
   * With `ownerUserId`, only that account's own rows answer (at most one per
   * hash). Without it — the legacy form — the oldest live row of ANY owner
   * answers, which is a statement about the content, not a row the caller may
   * treat as its own. The result is unordered and may be shorter than the
   * input; unresolvable hashes are simply absent.
   */
  async findActiveFilesBySha256(
    sha256s: string[],
    options: { ownerUserId?: string } = {},
  ): Promise<FileRecord[]> {
    return findLiveFilesBySha256(sha256s, options);
  }

  /**
   * Where a NEW row for these bytes keeps them, decided under the content-hash
   * lock: the key of a live row (of any owner) already holding the bytes in the
   * spelling `visibility` needs, else such a row's key re-spelled, else a fresh
   * content-addressed key. Rows are per owner; storage is shared.
   *
   * The returned key may not hold the object yet (a re-spelled key, or a source
   * row whose object is missing): the caller has the verified bytes and writes
   * them when absent — identical bytes, so a write to a shared key is harmless.
   */
  private async sharedStorageKeyFor(
    tx: Transaction,
    sha256: string,
    mime: string,
    visibility: FileVisibility,
  ): Promise<string> {
    const source = await findLiveStorageSourceBySha256(sha256, visibility, tx);
    return source
      ? this.targetKeyForVisibility(source.storageKey, visibility)
      : this.generateStorageKey(sha256, mime, visibility);
  }

  /**
   * The remote URL a missing federation asset may be re-fetched from, or `null`
   * when this asset is not a federation asset and must not be repaired from the
   * network.
   *
   * The first two branches used to compare `ownerUserId` against a sentinel
   * STRING stored in the same column that holds user ids; the sentinel now lives
   * in `files.system_owner`, so the namespace check is a real column comparison
   * against a closed set instead of a string convention.
   */
  private getFederationRepairRemoteUrl(file: FileRecord): string | null {
    const metadata = file.metadata ?? {};
    const remoteUrl = metadata.remoteUrl;
    if (typeof remoteUrl !== 'string' || remoteUrl.length === 0) {
      return null;
    }

    const isFederationAvatar =
      file.systemOwner === '__federation__' &&
      metadata.source === 'federation' &&
      metadata.role === 'avatar';
    const isFederationCache =
      file.systemOwner === '__federation_media_cache__' &&
      file.purpose === FEDERATION_MEDIA_CACHE_PURPOSE;
    const isFederationMedia = metadata.source === 'federation' && file.visibility === 'public';

    return isFederationAvatar || isFederationCache || isFederationMedia ? remoteUrl : null;
  }

  /**
   * Fetch a remote federation image for storage repair through the shared,
   * DNS-pinned {@link safeFetch} (`@oxy.so/core/server`). safeFetch resolves the
   * host once, connects to the validated IP, re-validates every redirect hop,
   * and denies private/loopback/link-local/metadata IPs — closing the
   * DNS-rebinding TOCTOU window that a separate validate-then-`fetch` left open.
   * safeFetch does NOT bound the body; `readResponseBody` caps its bytes and time.
   */
  private async fetchFederationRepairImage(
    remoteUrl: string,
  ): Promise<{ buffer: Buffer; mime: string } | null> {
    let url: URL;
    try {
      url = new URL(remoteUrl);
    } catch {
      return null;
    }
    // Logs carry the host only: the full URL may hold credentials.
    const remoteHost = url.host;
    if (url.protocol !== 'https:') {
      logger.warn('Federation repair URL rejected: non-https protocol', { remoteHost });
      return null;
    }

    let result: SafeFetchResult;
    try {
      result = await safeFetch(remoteUrl, {
        method: 'GET',
        maxRedirects: FEDERATION_REPAIR_MAX_REDIRECTS,
        headersTimeoutMs: FEDERATION_REPAIR_FETCH_TIMEOUT_MS,
        signal: AbortSignal.timeout(FEDERATION_REPAIR_FETCH_TIMEOUT_MS),
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8',
          'User-Agent': FEDERATION_REPAIR_USER_AGENT,
        },
      });
    } catch (error) {
      if (error instanceof SsrfRejection) {
        logger.warn('Blocked unsafe federation repair URL', {
          remoteHost,
          reason: error.message,
        });
        return null;
      }
      logger.warn('Federation repair download failed', {
        remoteHost,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    const finalHost = repairUrlHost(result.finalUrl);
    try {
      if (result.status < 200 || result.status >= 300) {
        result.response.destroy();
        logger.warn('Federation repair download failed', {
          remoteHost: finalHost,
          status: result.status,
        });
        return null;
      }

      const rawContentTypeHeader = result.headers['content-type'];
      const rawContentType = Array.isArray(rawContentTypeHeader)
        ? (rawContentTypeHeader[0] ?? '')
        : (rawContentTypeHeader ?? '');
      const mime = rawContentType.split(';')[0].trim().toLowerCase();
      if (!mime.startsWith('image/') || !isAllowedCacheMime(mime)) {
        result.response.destroy();
        logger.warn('Federation repair rejected non-image content', {
          remoteHost: finalHost,
          contentType: rawContentType,
        });
        return null;
      }

      const declaredLengthHeader = result.headers['content-length'];
      const declaredLength = Number(
        Array.isArray(declaredLengthHeader) ? declaredLengthHeader[0] : declaredLengthHeader,
      );
      if (Number.isFinite(declaredLength) && declaredLength > FEDERATION_REPAIR_MAX_BYTES) {
        result.response.destroy();
        logger.warn('Federation repair image is too large', {
          remoteHost: finalHost,
          declaredLength,
        });
        return null;
      }

      const body = await readResponseBody(result.response, {
        maxBytes: FEDERATION_REPAIR_MAX_BYTES,
        timeoutMs: FEDERATION_REPAIR_BODY_TIMEOUT_MS,
      });
      if (body.kind === 'too_large') {
        logger.warn('Federation repair image is too large', {
          remoteHost: finalHost,
          maxBytes: FEDERATION_REPAIR_MAX_BYTES,
        });
        return null;
      }
      if (body.kind !== 'ok') {
        logger.warn('Federation repair download failed while reading body', {
          remoteHost: finalHost,
          error: body.kind === 'timeout' ? 'body timeout' : body.error.message,
        });
        return null;
      }
      if (body.body.length === 0) {
        logger.warn('Federation repair image has invalid size', { remoteHost: finalHost, size: 0 });
        return null;
      }

      return { buffer: body.body, mime };
    } catch (error) {
      result.response.destroy();
      logger.warn('Federation repair download failed while reading body', {
        remoteHost: finalHost,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** Publish a freshly-read record to the shared cache and hand it back. */
  private cacheFile(file: FileRecord): FileRecord {
    fileCache.invalidate(file.id);
    fileCache.set(file.id, file);
    return file;
  }

  private async restoreMissingDirectUploadContent(
    file: FileRecord,
    fileBuffer: Buffer,
    mimeType: string,
    logLabel: string,
  ): Promise<{ file: FileRecord; restored: boolean }> {
    if (await this.s3Service.fileExists(file.storageKey)) {
      return { file, restored: false };
    }

    logger.warn(
      'Active file metadata points to a missing storage object; restoring from direct upload bytes',
      {
        fileId: file.id,
        sha256: file.sha256,
        storageKey: file.storageKey,
        logLabel,
      },
    );

    if (file.ownerUserId && (await loadProductBillingCatalogue()).storageAdapter) {
      await reserveStorageBytes({
        accountId: file.ownerUserId,
        sha256: file.sha256,
        objectKey: file.storageKey,
        size: fileBuffer.length,
        kind: 'server',
      });
    }
    await this.s3Service.uploadBuffer(file.storageKey, fileBuffer, {
      contentType: file.mime || mimeType,
      cacheControl: IMMUTABLE_ASSET_CACHE_CONTROL,
    });

    if (file.size !== fileBuffer.length) {
      const updated = await updateFile(file.id, { size: fileBuffer.length });
      if (updated) {
        return { file: this.cacheFile(updated), restored: true };
      }
    }

    return { file: this.cacheFile(file), restored: true };
  }

  private async restoreMissingStreamedMediaContent(
    file: FileRecord,
    sourceKey: string,
    logLabel: string,
  ): Promise<boolean> {
    if (await this.s3Service.fileExists(file.storageKey)) {
      return false;
    }

    logger.warn(
      'Active file metadata points to a missing storage object; restoring from streamed upload bytes',
      {
        fileId: file.id,
        sha256: file.sha256,
        storageKey: file.storageKey,
        sourceKey,
        logLabel,
      },
    );

    await assertPhysicalStoragePathSupported(
      await meteredOwnerId(file),
      'stream key-spelling repair copy',
    );
    await this.s3Service.copyFile(sourceKey, file.storageKey);
    this.cacheFile(file);
    return true;
  }

  /**
   * The uploader already holds a live row for these bytes (`existing` is always
   * the SAME owner's row — lookups are owner-scoped). Every scope reuses it,
   * except the federated one, which reuses only this owner's federated media
   * from this application: the per-owner unique leaves no second row to create,
   * and that id is not one this app may treat as its own (the federated delete
   * route would refuse it).
   */
  private assertStreamedDedupeAllowed(file: FileRecord, options: StreamedMediaOptions): void {
    // The owner's existing row of taken-down bytes is blocked (ADR 0043 D10):
    // handing it back would answer an upload of blocked content with success.
    refuseBlockedFile(file);
    if (options.dedupeScope === 'federated' && !isSameFederatedUpload(file, options)) {
      throw new ApiError(
        409,
        'This owner already holds this content as media from another application or source',
        'FEDERATED_MEDIA_OWNED_ELSEWHERE',
      );
    }
  }

  /**
   * A reused row that had fallen to `trash` is in use again when its uploader
   * sends the same bytes back: a federated row from the same application (it
   * was unlinked), and an APPLICATION's own file (the lifecycle sweep trashed
   * it, ADR 0043 D5) — which also restarts its 24-hour clock, as a new upload
   * would. It is published again if it is public.
   */
  private async prepareExistingStreamedMediaFile(
    file: FileRecord,
    options: StreamedMediaOptions,
  ): Promise<FileRecord> {
    const ownApplicationFile =
      file.ownerApplicationId !== null &&
      file.ownerApplicationId === (options.owner.ownerApplicationId ?? null);
    if (file.status === 'trash' && (ownApplicationFile || isSameFederatedUpload(file, options))) {
      const reactivated = await reactivateTrashedFile(file.id, {
        restartUnreferencedClock: ownApplicationFile,
      });
      return reactivated ? this.enterServing(reactivated) : file;
    }
    return file;
  }

  async ensureVariant(
    fileId: string,
    variantType: string,
    file?: FileRecord,
  ): Promise<FileVariantRecord> {
    const fileObj = file ?? (await this.getFile(fileId));
    if (!fileObj) {
      throw new NotFoundError('File not found');
    }

    const existing = fileObj.variants.find((v) => v.type === variantType && v.readyAt);
    if (existing) {
      if (await this.s3Service.fileExists(existing.key)) {
        return existing;
      }

      logger.warn('Ready variant metadata points to a missing storage object; regenerating', {
        fileId: fileObj.id,
        variantType,
        key: existing.key,
      });
      await deleteVariant(fileObj.id, existing.type, existing.key);
      fileObj.variants = fileObj.variants.filter((v) => v.id !== existing.id);
      fileCache.invalidate(fileObj.id);
    }

    if (fileObj.mime.startsWith('image/')) {
      return this.variantService.ensureImageVariant(fileObj, variantType);
    }

    if (fileObj.mime.startsWith('video/')) {
      if (variantType === 'poster') {
        const variant = await this.variantService.ensureVideoPoster(fileObj);
        return variant;
      }
      if (this.variantService.isVideoMp4Rendition(variantType)) {
        // MP4 renditions are generated during the trusted upload pipeline. Do
        // not generate a missing rendition here: ensureVariant is also reached
        // from unauthenticated public media routes, where transcoding on demand
        // would let arbitrary callers consume unbounded FFmpeg CPU and memory.
        throw new NotFoundError(`Video rendition ${variantType} is not available`);
      }
      // A SIZE name (`thumb`, `w320`, …) asked of a video means "an image of
      // this asset at that size", which for a video is a render of its poster
      // frame. Callers hold a bare file id and cannot know the mime — the URL
      // builder they use is synchronous and lexical — so refusing a size name
      // here is what turned every video thumbnail into a 404. A name that is
      // not a real size still throws, preserving the 404 for a bogus variant.
      const variant = await this.variantService.ensureVideoImageVariant(fileObj, variantType);
      return variant;
    }

    if (fileObj.mime.startsWith('audio/')) {
      // Audio renditions (the HLS ladder, `waveform`, `preview`) are made by
      // the upload pipeline's queued job only (ADR 0043 stage 4c). Never here:
      // public routes reach this, and an on-demand encode would let any caller
      // spend FFmpeg CPU. A size name has no meaning for audio either.
      throw new NotFoundError(`Audio rendition ${variantType} is not available`);
    }

    throw new NotFoundError(`Variant ${variantType} not supported for mime ${fileObj.mime}`);
  }

  /** Store a caption track on a video (`videoCaptions.ts`). */
  setCaption(
    file: FileRecord,
    track: { lang: string; label?: string; vtt: string; auto: boolean },
  ): Promise<FileVariantRecord> {
    return this.variantService.setCaption(file, track);
  }

  /** Remove a video's caption track. False when there was none. */
  deleteCaption(file: FileRecord, lang: string): Promise<boolean> {
    return this.variantService.deleteCaption(file, lang);
  }

  /** Make the frame at `timeSec` the video's poster. */
  setPosterFromFrame(file: FileRecord, timeSec: number): Promise<FileVariantRecord> {
    return this.variantService.setPosterFromFrame(file, timeSec);
  }

  /** Make another of the owner's images the video's poster. */
  setPosterFromImage(file: FileRecord, image: FileRecord): Promise<FileVariantRecord> {
    return this.variantService.setPosterFromImage(file, image);
  }

  /** Go back to the video's automatic poster. */
  resetPoster(file: FileRecord): Promise<FileVariantRecord> {
    return this.variantService.resetPoster(file);
  }

  /**
   * List files owned by a user (excluding deleted)
   */
  async listFilesByUser(
    userId: string,
    limit = 50,
    offset = 0,
    options: { inUse?: boolean; listing?: OwnerFileListing } = {},
  ): Promise<{ files: FileRecord[]; total: number }> {
    try {
      return await listFilesByOwner(userId, limit, offset, options);
    } catch (error) {
      logger.error('Error listing files by user:', error);
      throw error;
    }
  }

  /**
   * Initialize a two-step upload: the caller's OWN row for these bytes and,
   * when the bytes still have to be written, a presigned PUT URL.
   *
   * - The caller already holds a live row for the hash → that row. A repair PUT
   *   URL is returned only when its object is missing AND no other live row
   *   stores its original at that key: a presigned PUT carries no content
   *   check, so signing a key other owners serve would let this caller replace
   *   their bytes.
   * - Another owner holds the bytes and the object exists → a NEW row for the
   *   caller pointing at the same object, and no upload URL: nothing to upload.
   * - Nobody holds them → a new row on a fresh content-addressed key and a PUT
   *   URL for it. When another owner's row holds the hash but its object is
   *   missing (e.g. its own PUT is still in flight), the caller gets a key of
   *   its own (`…/<sha>-<random>.<ext>`) rather than a PUT URL onto theirs.
   *
   * Never another owner's id: that handed their row, links and delete authority
   * to whoever uploaded the same bytes.
   */
  async initUpload(
    userId: string,
    expectedSha256: string,
    expectedSize: number,
    expectedMime: string,
  ): Promise<AssetInitResponse> {
    // The bytes go straight to storage, unread: never an SVG (stage 4c).
    if (expectedMime.toLowerCase().startsWith('image/svg')) throw svgRequiresSanitizationError();
    const owner: FileOwner = { ownerUserId: userId, systemOwner: null };
    try {
      // The declared hash IS the content: the presigned PUT carries it as a
      // checksum S3 enforces (`presignAdmittedUpload`), so refusing it here
      // refuses the bytes (ADR 0043 D10).
      await assertContentNotBlocked(expectedSha256);
      const own = await findLiveFileBySha256ForOwner(expectedSha256, owner);
      if (own) {
        return await this.initUploadForExistingOwnRow(own, userId, expectedMime);
      }

      const ext = this.getExtensionFromMime(expectedMime);
      let created: { file: FileRecord; needsUpload: boolean };
      try {
        // Under the content-hash lock: the choice of key, the copy that
        // re-spells a shared object, and the insert are one step against a
        // purge of the same bytes (`contentHashLock.ts`).
        created = await withContentHashLock(expectedSha256, async (tx) => {
          // Before the copy below writes anything for these bytes.
          await assertContentNotBlocked(expectedSha256, tx);
          const source = await findLiveStorageSourceBySha256(expectedSha256, 'private', tx);
          let storageKey = this.generateStorageKey(expectedSha256, expectedMime);
          let needsUpload = true;
          if (source) {
            const shared = this.targetKeyForVisibility(source.storageKey, 'private');
            if (await this.s3Service.fileExists(shared)) {
              storageKey = shared;
              needsUpload = false;
            } else if (
              !(await loadProductBillingCatalogue()).storageAdapter &&
              shared !== source.storageKey &&
              (await this.s3Service.fileExists(source.storageKey))
            ) {
              await this.s3Service.copyFile(source.storageKey, shared, {
                sizeHint: expectedSize,
              });
              storageKey = shared;
              needsUpload = false;
            } else {
              storageKey = this.generateStorageKey(
                expectedSha256,
                expectedMime,
                'private',
                crypto.randomBytes(8).toString('hex'),
              );
            }
          }
          const file = await insertFile(
            {
              sha256: expectedSha256,
              size: expectedSize,
              mime: expectedMime,
              ext,
              ...owner,
              status: 'active',
              storageKey,
            },
            tx,
          );
          return { file, needsUpload };
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // The same caller raced itself; its other request created the row.
        const raced = await findLiveFileBySha256ForOwner(expectedSha256, owner);
        if (!raced) throw error;
        return await this.initUploadForExistingOwnRow(raced, userId, expectedMime);
      }

      const upload = created.needsUpload
        ? await this.presignAdmittedUpload(created.file, expectedMime)
        : { uploadUrl: '' };

      logger.info('Asset upload initialized', {
        fileId: created.file.id,
        sha256: expectedSha256,
        storageKey: created.file.storageKey,
        sharedStorage: !created.needsUpload,
      });

      return {
        ...upload,
        fileId: created.file.id,
        sha256: expectedSha256,
      };
    } catch (error) {
      // A refusal the caller must see as such (a takedown's 451, a quota's
      // 413) is not an internal failure.
      if (error instanceof ApiError) throw error;
      logger.error('Error initializing asset upload:', error);
      throw new Error('Failed to initialize asset upload');
    }
  }

  private async presignAdmittedUpload(
    file: FileRecord,
    contentType: string,
  ): Promise<Pick<AssetInitResponse, 'uploadUrl' | 'requiredHeaders'>> {
    const configured = (await loadProductBillingCatalogue()).storageAdapter !== null;
    if (
      configured &&
      (!Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/i.test(file.sha256))
    )
      throw new BadRequestError('Exact size and SHA-256 are required for admitted uploads');
    if (configured && file.ownerUserId)
      await reserveStorageBytes({
        accountId: file.ownerUserId,
        sha256: file.sha256,
        objectKey: file.storageKey,
        size: file.size,
        kind: 'presigned',
        recoverAfter: new Date(Date.now() + 60_000),
      });
    const checksumSHA256 = Buffer.from(file.sha256, 'hex').toString('base64');
    const uploadUrl = await this.s3Service.getPresignedUploadUrl(file.storageKey, {
      contentType,
      expiresIn: configured ? 60 : 3600,
      // The declared SHA-256 is enforced on EVERY presigned PUT, not only an
      // admitted one: the row, its dedupe and the takedown blocklist (ADR 0043
      // D10) all trust it, so bytes that do not hash to it must not land.
      checksumSHA256,
      ...(configured
        ? {
            contentLength: file.size,
            ifNoneMatch: '*' as const,
          }
        : {}),
    });
    // The checksum is a SIGNED header (ADR 0047: R2 ignores it in the query
    // string), so the uploader must send it; the SDK sends every header named
    // here and nothing else.
    return {
      uploadUrl,
      requiredHeaders: {
        'x-amz-checksum-sha256': checksumSHA256,
        ...(configured ? { 'If-None-Match': '*' } : {}),
      },
    };
  }

  private async initUploadForExistingOwnRow(
    own: FileRecord,
    userId: string,
    expectedMime: string,
  ): Promise<AssetInitResponse> {
    refuseBlockedFile(own);
    let upload: Pick<AssetInitResponse, 'uploadUrl' | 'requiredHeaders'> = { uploadUrl: '' };
    if (!(await this.s3Service.fileExists(own.storageKey))) {
      if (await isStorageKeyUsedByOtherLiveRow(own.sha256, own.storageKey, own.id)) {
        logger.warn(
          'Own asset row has no storage object, but its key is shared; not returning a repair URL',
          {
            fileId: own.id,
            sha256: own.sha256,
            storageKey: own.storageKey,
            requesterUserId: userId,
          },
        );
      } else {
        logger.warn(
          'Existing asset record has no storage object; returning upload URL for the existing key',
          {
            fileId: own.id,
            sha256: own.sha256,
            storageKey: own.storageKey,
          },
        );
        upload = await this.presignAdmittedUpload(own, expectedMime);
      }
    }

    logger.info('File already exists for this owner, returning it', {
      sha256: own.sha256,
      fileId: own.id,
    });

    return { ...upload, fileId: own.id, sha256: own.sha256 };
  }

  /**
   * Upload file directly - calculates SHA256 on backend.
   *
   * Returns the caller's OWN row: the existing one when it already holds these
   * bytes, otherwise a new one. A new row shares the stored object of any other
   * owner's row for the same bytes instead of storing them again; the bytes
   * were hashed here, so writing them to a shared key when it is missing
   * restores it for everyone.
   */
  async uploadFileDirect(
    userId: string,
    uploadedBuffer: Buffer,
    mimeType: string,
    originalName: string,
    visibility?: FileVisibility,
    uploadedMetadata?: Record<string, unknown>,
    options: {
      svg?: 'sanitize' | 'preserve';
      encrypted?: boolean;
      /** The application an encrypted upload came from (`encryptedFileStorage.service.ts`). */
      encryptedApplicationId?: string | null;
    } = {},
  ): Promise<FileRecord> {
    // End-to-end encrypted ciphertext (`utils/encryptedFiles.ts`): private,
    // `application/octet-stream`, marked by the server, never processed.
    const encrypted = options.encrypted === true;
    if (encrypted) {
      assertEncryptedVisibility(visibility);
      mimeType = ENCRYPTED_FILE_MIME;
      visibility = 'private';
    }
    // An SVG a person uploads is stored only as its sanitized document (ADR
    // 0043 stage 4c); the hash below is the hash of THOSE bytes. `preserve`
    // keeps a mail attachment byte for byte — it is then served as a
    // download, never inline. Either way `metadata.svg` is the server's.
    const { bytes: fileBuffer, metadata } = encrypted
      ? {
          bytes: uploadedBuffer,
          metadata: encryptedFileMetadata(uploadedMetadata, options.encryptedApplicationId),
        }
      : options.svg === 'sanitize' && isSvgType(mimeType)
        ? sanitizedSvgUpload(uploadedBuffer, uploadedMetadata)
        : { bytes: uploadedBuffer, metadata: withoutServerOwnedMetadata(uploadedMetadata) };
    try {
      // Calculate SHA256 hash on backend
      const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
      const size = fileBuffer.length;

      // Defense-in-depth: never persist a 0-byte asset. Protects every caller of
      // uploadFileDirect, not just the route. Mirrors the federation stream
      // path's empty-buffer guard.
      if (size === 0) {
        throw new BadRequestError('Cannot store an empty file');
      }

      // Defense-in-depth: reject content declared as an image whose bytes are
      // not actually an image (e.g. a serialized {uri} descriptor from a broken
      // web client). Non-zero garbage slips past the 0-byte guard otherwise.
      if (!isDeclaredImageContentValid(fileBuffer, mimeType)) {
        throw new BadRequestError('Uploaded file content does not match the declared image type');
      }

      await assertContentNotBlocked(sha256);
      const owner: FileOwner = { ownerUserId: userId, systemOwner: null };
      const own = await findLiveFileBySha256ForOwner(sha256, owner);
      if (own) {
        if (encrypted) assertSameEncryption(own);
        return await this.returnExistingDirectUpload(own, fileBuffer, mimeType, 'direct upload');
      }

      const ext = this.getExtensionFromMime(mimeType);
      const resolvedVisibility: FileVisibility = visibility || 'private';

      let file: FileRecord;
      try {
        // Under the content-hash lock: the key is chosen and the row inserted
        // as one step; the object is written after the row, so a purge either
        // saw this row (and kept the key) or finished first.
        file = await withContentHashLock(sha256, async (tx) =>
          insertFile(
            {
              sha256,
              size,
              mime: mimeType,
              ext,
              ...owner,
              status: 'active',
              // Blocked bytes are refused before `sharedStorageKeyFor` may copy them.
              storageKey: await assertContentNotBlocked(sha256, tx).then(() =>
                this.sharedStorageKeyFor(tx, sha256, mimeType, resolvedVisibility),
              ),
              originalName: normalizeInlineText(originalName),
              visibility: resolvedVisibility,
              metadata: metadata ?? {},
            },
            tx,
          ),
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          // The same caller raced itself; its other request created the row.
          const raced = await findLiveFileBySha256ForOwner(sha256, owner);
          if (raced) {
            if (encrypted) assertSameEncryption(raced);
            return await this.returnExistingDirectUpload(
              raced,
              fileBuffer,
              mimeType,
              'direct upload duplicate race',
            );
          }
        }
        throw error;
      }

      if (!(await this.s3Service.fileExists(file.storageKey))) {
        if ((await loadProductBillingCatalogue()).storageAdapter)
          await reserveStorageBytes({
            accountId: userId,
            sha256: file.sha256,
            objectKey: file.storageKey,
            size: fileBuffer.length,
            kind: 'server',
          });
        await this.s3Service.uploadBuffer(file.storageKey, fileBuffer, {
          contentType: mimeType,
          cacheControl: IMMUTABLE_ASSET_CACHE_CONTROL,
        });
      }

      // Renditions: copied from a live twin of the same spelling when one has
      // them, generated otherwise (`variantService.generateVariants`).
      this.queueVariantGeneration(file);

      logger.info('File uploaded directly', {
        fileId: file.id,
        sha256,
        size,
        originalName,
      });

      return file;
    } catch (error) {
      logger.error('Error uploading file directly:', error);
      throw error;
    }
  }

  /** The caller's own existing row, with its object restored from these (hashed) bytes if missing. */
  private async returnExistingDirectUpload(
    own: FileRecord,
    fileBuffer: Buffer,
    mimeType: string,
    logLabel: string,
  ): Promise<FileRecord> {
    refuseBlockedFile(own);
    const { file, restored } = await this.restoreMissingDirectUploadContent(
      own,
      fileBuffer,
      mimeType,
      logLabel,
    );
    if (restored) {
      this.queueVariantGeneration(file);
    }
    logger.info('File already exists for this owner, returning it', {
      sha256: file.sha256,
      fileId: file.id,
      logLabel,
    });
    return file;
  }

  /**
   * Stream a remote/federated media file into the reserved cache namespace.
   *
   * Unlike {@link uploadFileDirect}, the bytes are never buffered in memory:
   * the source stream is piped to S3 via the multipart `Upload` manager while
   * a parallel hash computes the SHA-256 for content addressing and dedup.
   *
   * Hardening: the asset is force-owned by the `__federation_media_cache__`
   * system namespace and stamped with {@link FEDERATION_MEDIA_CACHE_PURPOSE};
   * callers cannot override the owner or purpose. Visibility is `public` so the
   * existing public download/stream routes can serve cached media without auth.
   *
   * Abort handling: when the client disconnects or the request times out the
   * source emits `'aborted'`/`'close'` before completion. We abort the in-flight
   * S3 multipart upload and delete the partial temp object so a cancelled
   * upload never leaks orphaned parts.
   *
   * @throws if more than `maxBytes` are streamed (the partial S3 object is
   *         cleaned up before the error propagates).
   */
  async uploadCachedMediaStream(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
  ): Promise<FileRecord> {
    const { file, deduplicated } = await this.uploadStreamedMediaDetailed(
      source,
      mimeType,
      originalName,
      maxBytes,
      {
        owner: { ownerUserId: null, systemOwner: '__federation_media_cache__' },
        purpose: FEDERATION_MEDIA_CACHE_PURPOSE,
        visibility: 'public',
        metadata: {},
        tempPrefix: 'cache/incoming',
        logLabel: 'Cached media',
      },
    );
    // The namespace already held these bytes and this row is handed out again:
    // stamp it, so the retention pass, which asked the holders before this,
    // cannot collect it (`federationCacheOrphanPredicate`). Not stamped means
    // the pass tombstoned it first; that id must not be handed out.
    if (deduplicated && !(await touchFederationCacheFileHandedOut(file.id))) {
      throw new Error('The cached media was collected while it was being cached again; retry');
    }
    return file;
  }

  /**
   * Stream a federated media file into normal, durable public asset storage owned
   * by the resolved federated Oxy user. This is intentionally NOT tagged as
   * federation-media-cache, so the cache eviction job can never delete post media
   * referenced by persisted Mention posts.
   */
  async uploadFederatedMediaStream(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    ownerUserId: string,
    uploaderAppId: string,
    metadata?: Record<string, unknown>,
  ): Promise<StreamedMediaResult> {
    return this.uploadStreamedMediaDetailed(source, mimeType, originalName, maxBytes, {
      owner: { ownerUserId, systemOwner: null },
      purpose: 'user',
      visibility: 'public',
      // `source` and `serviceAppId` come LAST so caller-supplied metadata cannot
      // replace them: they are what the idempotent re-upload and the federated
      // delete route both recognise this row by.
      metadata: {
        ...(metadata ?? {}),
        source: 'federation',
        serviceAppId: uploaderAppId,
      },
      tempPrefix: 'federation/incoming',
      logLabel: 'Federated media',
      dedupeScope: 'federated',
      uploaderAppId,
    });
  }

  /**
   * Stream-upload durable media owned by a local Oxy user. Used when a backend
   * service (e.g. Mention MCP intent-media) holds a service token but must
   * attribute the asset to the requesting user.
   */
  async uploadUserMediaStream(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    ownerUserId: string,
    metadata?: Record<string, unknown>,
  ): Promise<FileRecord> {
    return (
      await this.uploadUserMediaStreamDetailed(
        source,
        mimeType,
        originalName,
        maxBytes,
        ownerUserId,
        'public',
        { source: 'mention-service', ...(metadata ?? {}) },
      )
    ).file;
  }

  /**
   * {@link uploadUserMediaStream} with the visibility chosen by the caller and
   * whether the owner already held these bytes — the account-owned import by
   * URL (ADR 0043 D7). Rows are per owner: bytes the account already holds come
   * back as that file, `deduplicated: true`, its visibility unchanged.
   */
  async uploadUserMediaStreamDetailed(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    ownerUserId: string,
    visibility: FileVisibility,
    metadata: Record<string, unknown>,
  ): Promise<StreamedMediaResult> {
    return this.uploadStreamedMediaDetailed(source, mimeType, originalName, maxBytes, {
      owner: { ownerUserId, systemOwner: null },
      purpose: 'user',
      visibility,
      metadata,
      tempPrefix: 'user/incoming',
      logLabel: 'User media',
    });
  }

  /**
   * Stream-upload a file the calling APPLICATION owns (ADR 0043) — platform
   * artwork no person owns. The owner is the verified service token's `appId`
   * and nothing else; its bytes are metered against the application's owning
   * account.
   *
   * Idempotent per (application, bytes): the application's own live row for
   * these bytes comes back with `deduplicated: true`, AS IT IS — its
   * visibility is not rewritten by a re-upload asking for another one, because
   * a visibility change is a relocation with its own route and its own
   * consequences (`setApplicationFileVisibility`).
   */
  async uploadApplicationFileStream(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    applicationId: string,
    visibility: FileVisibility,
    metadata?: Record<string, unknown>,
  ): Promise<StreamedMediaResult> {
    return this.uploadStreamedMediaDetailed(source, mimeType, originalName, maxBytes, {
      owner: { ownerUserId: null, systemOwner: null, ownerApplicationId: applicationId },
      purpose: 'user',
      visibility,
      metadata: {
        ...(metadata ?? {}),
        serviceAppId: applicationId,
      },
      tempPrefix: 'application/incoming',
      logLabel: 'Application file',
    });
  }

  /** One page of an application's own live files, newest first. */
  async listApplicationFiles(
    applicationId: string,
    limit: number,
    after?: ApplicationFileCursor,
  ): Promise<FileRecord[]> {
    return listFilesByApplication(applicationId, limit, after);
  }

  /**
   * Change the visibility of one of `applicationId`'s own files. `null` when
   * the file is not that application's live file — another application's file
   * and no file answer the same, so an id is never an ownership oracle.
   */
  async setApplicationFileVisibility(
    fileId: string,
    applicationId: string,
    visibility: FileVisibility,
  ): Promise<FileRecord | null> {
    const file = await findFileById(fileId);
    if (!file || file.status === 'deleted' || file.ownerApplicationId !== applicationId) {
      return null;
    }
    return this.updateFileVisibility(fileId, visibility);
  }

  /**
   * Tombstone one of `applicationId`'s own files and owe its storage, through
   * the same durable, shared-content-guarded purge as every other delete
   * ({@link tombstoneAndOwePurge}). The authorization is the conditional write
   * itself ({@link tombstoneApplicationFile}).
   *
   * `not_found`: no such live file of THIS application (another application's
   * file included). `in_use`: somebody else holds it (a link, a mail
   * attachment, a listing screenshot) — kept, nothing owed.
   */
  /**
   * Delete one of `ownerUserId`'s own files for an Oxy service acting for that
   * account (`DELETE /assets/service/user-media/:id`): only a file nothing
   * holds ({@link tombstoneUnheldAccountFile}); its storage is owed in the same
   * transaction, as every delete's.
   */
  async deleteUnheldAccountFile(
    fileId: string,
    ownerUserId: string,
  ): Promise<'deleted' | 'not_found' | 'in_use'> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneUnheldAccountFile(tx, fileId, ownerUserId),
      { awaitPurge: true },
    );
    if (!tombstoned) return classifyAccountFileDeleteRefusal(fileId, ownerUserId);
    return 'deleted';
  }

  async deleteApplicationFile(
    fileId: string,
    applicationId: string,
  ): Promise<ApplicationFileDeleteOutcome> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneApplicationFile(tx, fileId, applicationId),
      { awaitPurge: true },
    );
    if (!tombstoned) return classifyApplicationFileDeleteRefusal(fileId, applicationId);
    return 'deleted';
  }

  /**
   * Where a large upload's parts are assembled (ADR 0043 stage 4b): a key of the
   * upload's own (`…/<sha>-<random><ext>`), ALWAYS in the private spelling —
   * bytes not yet verified are never under `public/`, which the CDN serves.
   */
  largeUploadStagingKey(sha256: string, ext: string): string {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    return `content/${now.getFullYear()}/${month}/${sha256.substring(0, 2)}/${sha256}-${crypto.randomBytes(8).toString('hex')}${ext}`;
  }

  /** The key a large upload's row ends at when it keeps its own object: the staging key, spelled for `visibility`. */
  largeUploadFinalKey(stagingKey: string, visibility: FileVisibility): string {
    return this.targetKeyForVisibility(stagingKey, visibility);
  }

  /**
   * An owner's existing live row for bytes it uploads or adopts again: refused
   * when blocked (ADR 0043 D10), and an application's own file in trash comes
   * back to `active` with a fresh 24-hour clock, as a re-upload does.
   */
  async reuseOwnLiveFile(file: FileRecord, owner: FileOwner): Promise<FileRecord> {
    refuseBlockedFile(file);
    return this.prepareExistingStreamedMediaFile(file, {
      owner,
      purpose: 'user',
      visibility: file.visibility,
      metadata: {},
      tempPrefix: '',
      logLabel: 'Existing file',
    });
  }

  /**
   * Turn a VERIFIED large upload into its owner's file (ADR 0043 stage 4b): the
   * assembled object at `stagingKey` hashed to `sha256` (the caller checked).
   *
   * Under the content-hash lock, with the blocklist re-checked there: the
   * owner's existing row for these bytes is returned (`deduplicated`); else the
   * row shares the object of another owner's live row in the spelling its
   * visibility needs, or keeps the upload's own object — copied to its
   * `public/` spelling for a public file, after verification, never before.
   * An object the row does not end up using is deleted (the staging key is the
   * upload's own: nobody else's row names it).
   *
   * `reservation` (storage admission on, a metered owner) was taken for
   * {@link largeUploadFinalKey}; when the row ends on another key — or is a
   * duplicate — it is released inside the same transaction, BEFORE the insert
   * is admitted, so the bytes are never counted twice.
   */
  async finalizeLargeUpload(upload: {
    owner: FileOwner;
    sha256: string;
    size: number;
    mime: string;
    ext: string;
    originalName: string | null;
    visibility: FileVisibility;
    metadata: Record<string, unknown>;
    stagingKey: string;
    reservationId: string | null;
  }): Promise<StreamedMediaResult> {
    const finalKey = this.largeUploadFinalKey(upload.stagingKey, upload.visibility);
    const objectsToDrop = new Set<string>();
    const releaseReservation = async (tx: Transaction) => {
      if (upload.reservationId) await releaseTerminalMultipartReservation(tx, upload.reservationId);
    };
    let outcome: { kind: 'existing'; file: FileRecord } | { kind: 'created'; file: FileRecord };
    try {
      outcome = await withContentHashLock(upload.sha256, async (tx) => {
        await assertContentNotBlocked(upload.sha256, tx);
        const own = await findLiveFileBySha256ForOwner(upload.sha256, upload.owner, tx);
        if (own) {
          await releaseReservation(tx);
          return { kind: 'existing' as const, file: own };
        }
        const source = await findLiveStorageSourceBySha256(upload.sha256, upload.visibility, tx);
        const shared = source
          ? this.targetKeyForVisibility(source.storageKey, upload.visibility)
          : null;
        let storageKey: string;
        if (shared && shared !== finalKey && (await this.s3Service.fileExists(shared))) {
          storageKey = shared;
          await releaseReservation(tx);
        } else {
          storageKey = finalKey;
          if (finalKey !== upload.stagingKey) {
            await this.s3Service.copyFile(upload.stagingKey, finalKey, { sizeHint: upload.size });
          }
        }
        const file = await insertFile(
          {
            sha256: upload.sha256,
            size: upload.size,
            mime: upload.mime,
            ext: upload.ext,
            ...upload.owner,
            purpose: 'user',
            status: 'active',
            storageKey,
            originalName: upload.originalName ? normalizeInlineText(upload.originalName) : null,
            visibility: upload.visibility,
            metadata: upload.metadata,
          },
          tx,
        );
        return { kind: 'created' as const, file };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // The same owner raced itself (an import or upload of the same bytes).
      const raced = await findLiveFileBySha256ForOwner(upload.sha256, upload.owner);
      if (!raced) throw error;
      if (upload.reservationId) {
        const reservationId = upload.reservationId;
        await withContentHashLock(upload.sha256, (tx) =>
          releaseTerminalMultipartReservation(tx, reservationId),
        );
      }
      outcome = { kind: 'existing', file: raced };
    }

    if (outcome.file.storageKey !== upload.stagingKey) objectsToDrop.add(upload.stagingKey);
    if (outcome.kind === 'existing' && finalKey !== upload.stagingKey) {
      // A copy this attempt may have made before losing a race is its own key too.
      if (outcome.file.storageKey !== finalKey) objectsToDrop.add(finalKey);
    }
    // Under the content-hash lock, like the insert that could make one of
    // them a live row's: never an object such a row uses, in either spelling.
    await deleteObjectsNoLiveRowUses(upload.sha256, [...objectsToDrop], {
      deleteObject: (key) => this.s3Service.deleteFile(key),
    }).catch((error: unknown) => {
      logger.warn('Large upload: failed to delete an object the file does not use', {
        keys: [...objectsToDrop],
        error: error instanceof Error ? error.message : String(error),
      });
    });

    if (outcome.kind === 'existing') {
      return { file: await this.reuseOwnLiveFile(outcome.file, upload.owner), deduplicated: true };
    }
    this.queueVariantGeneration(outcome.file);
    logger.info('Large upload stored', {
      fileId: outcome.file.id,
      sha256: upload.sha256,
      size: upload.size,
      mime: upload.mime,
      sharedStorage: outcome.file.storageKey !== finalKey,
    });
    return { file: outcome.file, deduplicated: false };
  }

  /**
   * Give `applicationId` its own row of the bytes `source` holds (ADR 0043
   * stage 4b), without moving a byte through the API: the row shares the
   * stored object (content-addressed), in the spelling `visibility` needs —
   * copied server-side when no object of that spelling exists yet. The CALLER
   * decided the application may read `source`.
   *
   * The application's existing live row of these bytes is returned instead
   * (`deduplicated`, visibility unchanged), as a re-upload would. Blocked
   * bytes are refused (451), under the content-hash lock. With storage
   * admission on and a metered (third-party) application, a copy is reserved
   * against its developer's plan first, as an upload is (D3).
   */
  async adoptFileForApplication(
    source: FileRecord,
    applicationId: string,
    visibility: FileVisibility,
  ): Promise<StreamedMediaResult> {
    const owner: FileOwner = {
      ownerUserId: null,
      systemOwner: null,
      ownerApplicationId: applicationId,
    };
    let outcome: { kind: 'existing' | 'created'; file: FileRecord };
    const resolveTarget = async (tx: Transaction) => {
      const holder = await findLiveStorageSourceBySha256(source.sha256, visibility, tx);
      const target = this.targetKeyForVisibility(
        holder?.storageKey ?? source.storageKey,
        visibility,
      );
      return { holder, target };
    };
    // The copy's hold commits on its own, so no usage row stays locked while S3 copies.
    const hold = await withContentHashLock(source.sha256, async (tx) => {
      await assertContentNotBlocked(source.sha256, tx);
      if (await findLiveFileBySha256ForOwner(source.sha256, owner, tx)) return null;
      const { target } = await resolveTarget(tx);
      if (await this.s3Service.fileExists(target)) return null;
      const accountId = (await loadProductBillingCatalogue()).storageAdapter
        ? await storageAccountForOwner(tx, owner)
        : null;
      if (!accountId) return null;
      return reserveStorageBytesWithinTransaction(tx, {
        accountId,
        sha256: source.sha256,
        objectKey: target,
        size: source.size,
        kind: 'server',
      });
    });
    const releaseHold = async (tx: Transaction) => {
      if (hold) await releaseUnwrittenStorageReservation(tx, hold.id);
    };
    try {
      outcome = await withContentHashLock(source.sha256, async (tx) => {
        await assertContentNotBlocked(source.sha256, tx);
        const own = await findLiveFileBySha256ForOwner(source.sha256, owner, tx);
        if (own) {
          // The winner's row stores its own key; this attempt copied nothing.
          if (hold && own.storageKey !== hold.objectKey) await releaseHold(tx);
          return { kind: 'existing' as const, file: own };
        }

        const { holder, target } = await resolveTarget(tx);
        if (!(await this.s3Service.fileExists(target))) {
          const from = (await this.s3Service.fileExists(source.storageKey))
            ? source.storageKey
            : holder && (await this.s3Service.fileExists(holder.storageKey))
              ? holder.storageKey
              : null;
          if (!from) {
            throw new ApiError(
              409,
              "The file's stored content is unavailable; it cannot be adopted",
              'FILE_CONTENT_UNAVAILABLE',
            );
          }
          await this.s3Service.copyFile(from, target, { sizeHint: source.size });
        }
        const file = await insertFile(
          {
            sha256: source.sha256,
            size: source.size,
            mime: source.mime,
            ext: source.ext,
            ...owner,
            purpose: 'user',
            status: 'active',
            storageKey: target,
            originalName: source.originalName,
            visibility,
            metadata: { serviceAppId: applicationId, adoptedFromFileId: source.id },
          },
          tx,
        );
        if (hold && target !== hold.objectKey) await releaseHold(tx);
        return { kind: 'created' as const, file };
      });
    } catch (error) {
      if (hold) {
        // Remove a copy no live row uses, then its hold.
        await deleteObjectsNoLiveRowUses(source.sha256, [hold.objectKey], {
          deleteObject: (key) => this.s3Service.deleteFile(key),
        });
        await withContentHashLock(source.sha256, releaseHold);
      }
      if (!isUniqueViolation(error)) throw error;
      const raced = await findLiveFileBySha256ForOwner(source.sha256, owner);
      if (!raced) throw error;
      outcome = { kind: 'existing', file: raced };
    }
    if (outcome.kind === 'existing') {
      return { file: await this.reuseOwnLiveFile(outcome.file, owner), deduplicated: true };
    }
    this.queueVariantGeneration(outcome.file);
    logger.info('Application adopted a file', {
      applicationId,
      fileId: outcome.file.id,
      sourceFileId: source.id,
      visibility,
    });
    return { file: outcome.file, deduplicated: false };
  }

  /**
   * Store one of a sticker's files — its Lottie animation or its static
   * fallback — in the `__stickers__` namespace. Public and content-addressed,
   * so the CDN serves it forever; the caller has already validated the bytes
   * (`stickerValidation.ts`), which is why this takes a buffer rather than a
   * stream.
   */
  async uploadStickerFile(
    buffer: Buffer,
    mimeType: string,
    originalName: string,
  ): Promise<FileRecord> {
    return this.uploadStreamedMedia(Readable.from(buffer), mimeType, originalName, buffer.length, {
      owner: { ownerUserId: null, systemOwner: '__stickers__' },
      purpose: 'sticker',
      visibility: 'public',
      metadata: {},
      tempPrefix: 'stickers/incoming',
      logLabel: 'Sticker file',
    });
  }

  private async uploadStreamedMedia(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    options: StreamedMediaOptions,
  ): Promise<FileRecord> {
    return (
      await this.uploadStreamedMediaDetailed(source, mimeType, originalName, maxBytes, options)
    ).file;
  }

  /** Stage owner streams on local disk; no bucket multipart bytes precede quota admission. */
  private async uploadAdmittedOwnerStream(
    source: AbortableReadable,
    mimeType: string,
    originalName: string,
    maxBytes: number,
    options: StreamedMediaOptions,
  ): Promise<StreamedMediaResult> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
      throw new BadRequestError('Stream size limit must be a positive safe integer');
    const directory = await mkdtemp(join(tmpdir(), 'oxy-admitted-media-'));
    const staged = join(directory, 'source');
    let size = 0;
    const hash = crypto.createHash('sha256');
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes)
          return callback(
            new ApiError(413, 'Stream exceeds its size limit', 'STORAGE_STREAM_TOO_LARGE'),
          );
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    let writtenKey: string | undefined;
    let unwrittenReservation: { id: string; sha256: string } | undefined;
    let putFinished = false;
    let committed = false;
    // The account the bytes are metered against: the owner itself, or a
    // third-party application's owning account (ADR 0043 D3). Only a metered
    // owner reaches this path.
    const accountId = await storageAccountForOwner(getDb(), options.owner);
    if (!accountId) throw new Error('A metered upload resolved to no storage account');
    try {
      await pipeline(source, meter, createWriteStream(staged, { flags: 'wx' }));
      if (!size) throw new BadRequestError('Cannot store an empty file');
      const sha256 = hash.digest('hex');
      await assertContentNotBlocked(sha256);
      const own = await findLiveFileBySha256ForOwner(sha256, options.owner);
      if (own) {
        this.assertStreamedDedupeAllowed(own, options);
        if (!(await this.s3Service.fileExists(own.storageKey)))
          throw new ApiError(
            409,
            'Existing stream object needs repair before reuse',
            'STORAGE_STREAM_REPAIR_REQUIRED',
          );
        return {
          file: await this.prepareExistingStreamedMediaFile(own, options),
          deduplicated: true,
        };
      }
      const ext = this.getExtensionFromMime(mimeType);
      const key = `${this.generateStorageKey(sha256, mimeType, options.visibility)}.${crypto.randomUUID()}`;
      const prepare = () =>
        withContentHashLock(sha256, async (tx) => {
          // Recheck BEFORE a second key spends quota; the optimistic pre-lock
          // miss may now be the winner that used this account's last bytes.
          const existing = await findLiveFileBySha256ForOwner(sha256, options.owner, tx);
          if (existing) return { kind: 'existing' as const, file: existing };
          const [pending] = await tx
            .select()
            .from(storageByteReservations)
            .where(
              and(
                eq(storageByteReservations.accountId, accountId),
                eq(storageByteReservations.sha256, sha256),
                eq(storageByteReservations.size, size),
                eq(storageByteReservations.kind, 'server'),
                isNull(storageByteReservations.cleanedAt),
                sql`(${storageByteReservations.objectKey} like 'content/%' or ${storageByteReservations.objectKey} like 'public/content/%')`,
                // In flight means no live row stores it yet. A written hold
                // stays uncleaned after its row commits, and one account now
                // meters several owners (itself and its applications), so
                // without this another owner's finished upload of the same
                // bytes would read as in progress until recovery swept it.
                sql`not exists (select 1 from "files" f where f.sha256 = ${storageByteReservations.sha256}
                  and f.storage_key = ${storageByteReservations.objectKey}
                  and f.status in (${sql.raw(FILE_LIVE_STATUS_SQL_LIST)}))`,
              ),
            )
            .limit(1);
          if (pending) return { kind: 'pending' as const };
          const reservation = await reserveStorageBytesWithinTransaction(tx, {
            accountId,
            sha256,
            objectKey: key,
            size,
            kind: 'server',
            // The PUT below holds no lock: recovery must not touch the key under it.
            recoverAfter: new Date(Date.now() + STREAMED_PUT_LEASE_MS),
          });
          return { kind: 'reserved' as const, reservation };
        }); // database-only critical section; no external I/O
      // A reservation may commit before its writer acquires the PUT transaction.
      // Coalesce that in-flight original outside locks instead of charging another
      // key (which could consume the winner's last available quota bytes).
      let prepared = await prepare();
      const waitUntil = Date.now() + IDENTICAL_UPLOAD_WAIT_MS;
      let pause = 20;
      while (prepared.kind === 'pending') {
        if (Date.now() >= waitUntil)
          throw new ApiError(
            409,
            'Identical upload is still in progress; retry after it finishes',
            'STORAGE_UPLOAD_IN_PROGRESS',
          );
        await new Promise((resolve) => setTimeout(resolve, pause));
        pause = Math.min(pause * 2, 500);
        prepared = await prepare();
      }
      if (prepared.kind === 'existing') {
        this.assertStreamedDedupeAllowed(prepared.file, options);
        if (!(await this.s3Service.fileExists(prepared.file.storageKey)))
          throw new ApiError(
            409,
            'Existing stream object needs repair before reuse',
            'STORAGE_STREAM_REPAIR_REQUIRED',
          );
        return {
          file: await this.prepareExistingStreamedMediaFile(prepared.file, options),
          deduplicated: true,
        };
      }
      const reservation = prepared.reservation;
      unwrittenReservation = { id: reservation.id, sha256 };
      // Outside every transaction and lock. The key is this attempt's own, so no
      // other row or purge can name it, and the committed hold counts its bytes
      // until the row below stores them.
      writtenKey = key;
      await this.s3Service.uploadStream(key, createReadStream(staged), {
        contentType: mimeType,
        cacheControl: IMMUTABLE_ASSET_CACHE_CONTROL,
      });
      putFinished = true;
      let deduplicated = false;
      const file = await withContentHashLock(sha256, async (tx) => {
        // The pre-lock read is only optimistic: another identical upload may
        // have committed while this request staged, reserved or wrote its own key.
        const raced = await findLiveFileBySha256ForOwner(sha256, options.owner, tx);
        if (raced) {
          this.assertStreamedDedupeAllowed(raced, options);
          if (!(await this.s3Service.fileExists(raced.storageKey)))
            throw new ApiError(
              409,
              'Existing stream object needs repair before reuse',
              'STORAGE_STREAM_REPAIR_REQUIRED',
            );
          deduplicated = true;
          return raced;
        }
        await assertStorageReservationWritable(tx, reservation.id);
        return insertFile(
          {
            sha256,
            size,
            mime: mimeType,
            ext,
            ...options.owner,
            purpose: options.purpose,
            status: 'active',
            storageKey: key,
            originalName: normalizeInlineText(originalName),
            visibility: options.visibility,
            metadata: options.metadata,
          },
          tx,
        );
      });
      if (deduplicated) {
        await this.s3Service.deleteFile(key);
        await withContentHashLock(sha256, (tx) =>
          releaseUnwrittenStorageReservation(tx, reservation.id),
        );
      }
      committed = true;
      if (deduplicated)
        return {
          file: await this.prepareExistingStreamedMediaFile(file, options),
          deduplicated: true,
        };
      this.queueVariantGeneration(file);
      return { file, deduplicated: false };
    } catch (error) {
      if (writtenKey && !committed) await this.s3Service.deleteFile(writtenKey);
      // Released only when nothing can still be writing the key: no PUT began, or
      // it finished and the object is gone. A failed PUT leaves it for recovery.
      if (unwrittenReservation && !committed && (!writtenKey || putFinished)) {
        const unused = unwrittenReservation;
        await withContentHashLock(unused.sha256, (tx) =>
          releaseUnwrittenStorageReservation(tx, unused.id),
        );
      }
      throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async uploadStreamedMediaDetailed(
    uploadedSource: AbortableReadable,
    mimeType: string,
    originalName: string,
    uploadedMaxBytes: number,
    uploadedOptions: StreamedMediaOptions,
  ): Promise<StreamedMediaResult> {
    // Every streamed path (service uploads, imports, the federation and media
    // caches, stickers) stores an SVG only as its sanitized document (ADR 0043
    // stage 4c): read it (bounded), sanitize, and store those bytes. The
    // metadata's `svg` key is the server's on every path.
    const { source, maxBytes, options } = isSvgType(mimeType)
      ? await sanitizedSvgStream(uploadedSource, uploadedMaxBytes, uploadedOptions)
      : {
          source: uploadedSource,
          maxBytes: uploadedMaxBytes,
          options: {
            ...uploadedOptions,
            metadata: withoutServerOwnedMetadata(uploadedOptions.metadata) ?? {},
          },
        };
    if (
      (await loadProductBillingCatalogue()).storageAdapter &&
      (await meteredOwnerId(options.owner))
    )
      return this.uploadAdmittedOwnerStream(source, mimeType, originalName, maxBytes, options);
    const hash = crypto.createHash('sha256');
    let size = 0;

    // Insert a hashing + byte-cap stage directly into the pipeline. Because it
    // is part of the pipe chain, S3 backpressure naturally throttles the
    // source, every byte is hashed exactly once in order, and exceeding the
    // cap destroys the chain so the upload aborts instead of buffering.
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) {
          const error = new Error('Cached media exceeds the maximum allowed size');
          error.name = 'CacheMediaTooLargeError';
          callback(error);
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    source.on('error', (err) => {
      meter.destroy(err instanceof Error ? err : new Error(String(err)));
    });
    const body = source.pipe(meter);

    // Stream first into a temporary key — the content-addressed key is only
    // known once the full SHA-256 is computed.
    const tempKey = `${options.tempPrefix}/${crypto.randomUUID()}`;

    // Wire client/timeout abort: cancel the S3 upload and drop the temp object
    // if the request is torn down before the upload finishes. `completed`
    // guards against the handlers firing cleanup after a successful upload.
    const abortController = new AbortController();
    let completed = false;
    const onSourceAbort = (): void => {
      // 'close' also fires on normal completion (after the body is fully read);
      // only treat it as a client/timeout abort if the stream did NOT end cleanly.
      if (!completed && !source.readableEnded) {
        abortController.abort();
      }
    };
    source.on('aborted', onSourceAbort);
    source.on('close', onSourceAbort);

    const deleteTempKey = async (reason: string): Promise<void> => {
      try {
        await this.s3Service.deleteFile(tempKey);
      } catch (cleanupError) {
        logger.warn(reason, {
          tempKey,
          error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        });
      }
    };

    try {
      // The temp key itself is a uuid and is deleted moments later, but the
      // promotion below is a server-side `CopyObject` with the default
      // `MetadataDirective: COPY` — so the content-addressed object inherits
      // whatever `Cache-Control` this PUT stored. Setting it here is what makes
      // the promoted object immutable to caches.
      await this.s3Service.uploadStream(tempKey, body, {
        contentType: mimeType,
        cacheControl: IMMUTABLE_ASSET_CACHE_CONTROL,
        abortSignal: abortController.signal,
      });
      completed = true;
    } catch (error) {
      // Best-effort cleanup of any partial multipart object (thrown error,
      // size-cap breach, or client/timeout abort all land here).
      await deleteTempKey('Failed to clean up partial cache upload');
      source.removeListener('aborted', onSourceAbort);
      source.removeListener('close', onSourceAbort);
      throw error;
    }

    source.removeListener('aborted', onSourceAbort);
    source.removeListener('close', onSourceAbort);

    const sha256 = hash.digest('hex');

    // Taken-down bytes (ADR 0043 D10): refused for every owner, and the temp
    // object they were streamed into goes.
    if (await isContentBlocked(sha256)) {
      await deleteTempKey('Failed to delete temp key of blocked content');
      throw new ContentBlockedError();
    }

    // Dedup, per OWNER: the uploader's own live row for these bytes is reused
    // and the temp object dropped. Another owner's row is never returned — the
    // uploader gets its own row below, sharing that row's stored object.
    const own = await findLiveFileBySha256ForOwner(sha256, options.owner);
    if (own) {
      return this.reuseOwnStreamedMedia(own, tempKey, options, deleteTempKey, '');
    }

    // Promote the temp object to the content-addressed key (server-side copy,
    // no RAM) unless a live row of another owner already stores these bytes in
    // the spelling this row needs — then the new row shares that object. The
    // key's spelling follows visibility (`generateStorageKey` /
    // `targetKeyForVisibility`): federation and cache media is `public`, so it
    // lands under the CDN-reachable `public/` prefix.
    const ext = this.getExtensionFromMime(mimeType);

    // `visibility: 'public'` is an app-level ACL meaning "served without a user
    // session via the presigned-redirect stream route (GET /:id/stream)". It is
    // NOT an S3 ACL: the underlying object stays bucket-private and is only
    // reachable through short-lived presigned URLs, exactly like every other
    // public asset. We deliberately do not set `publicRead` on the upload —
    // making the raw S3 object public would let it be fetched/listed directly,
    // bypassing the stream route's access checks.
    //
    // The key choice, the promotion and the insert run under the content-hash
    // lock, TOGETHER: this path writes the object BEFORE its row exists, so a
    // purge of a tombstone with the same bytes must not be able to check "no
    // live row", then delete the key this copy just wrote (`contentHashLock.ts`).
    let promoted: { kind: 'inserted' | 'raced'; file: FileRecord };
    try {
      promoted = await withContentHashLock(sha256, async (tx) => {
        // The pre-lock read is only optimistic: the same owner's concurrent
        // request for these bytes (an import batch, a retried import) may have
        // committed its row while this one streamed. Reuse it rather than copy
        // and insert into the owner's sha256 unique index.
        const raced = await findLiveFileBySha256ForOwner(sha256, options.owner, tx);
        if (raced) return { kind: 'raced' as const, file: raced };
        // Before the promotion writes a content-addressed object (ADR 0043 D10).
        await assertContentNotBlocked(sha256, tx);
        const storageKey = await this.sharedStorageKeyFor(tx, sha256, mimeType, options.visibility);
        if (!(await this.s3Service.fileExists(storageKey))) {
          await this.s3Service.copyFile(tempKey, storageKey);
        }
        const inserted = await insertFile(
          {
            sha256,
            size,
            mime: mimeType,
            ext,
            ...options.owner,
            purpose: options.purpose,
            status: 'active',
            storageKey,
            originalName: normalizeInlineText(originalName),
            visibility: options.visibility,
            metadata: options.metadata,
          },
          tx,
        );
        return { kind: 'inserted' as const, file: inserted };
      });
      if (promoted.kind === 'inserted')
        await deleteTempKey('Failed to delete temp key after cache promotion');
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Kept as the fallback for a race the in-lock read cannot see. The
        // object this attempt may have written is at a content-addressed key
        // that row (or a sharing one) also uses, so it is kept — never
        // deleted from under them.
        const raced = await findLiveFileBySha256ForOwner(sha256, options.owner);
        if (raced) {
          return this.reuseOwnStreamedMedia(
            raced,
            tempKey,
            options,
            deleteTempKey,
            ' duplicate race',
          );
        }
      }
      await deleteTempKey('Failed to delete temp key after cache promotion');
      throw error;
    }
    // Outside the lock: the reuse restores a missing object and drops the temp
    // one, both S3 round trips.
    if (promoted.kind === 'raced')
      return this.reuseOwnStreamedMedia(
        promoted.file,
        tempKey,
        options,
        deleteTempKey,
        ' duplicate race',
      );
    const { file } = promoted;

    logger.info(`${options.logLabel} uploaded via stream`, {
      fileId: file.id,
      sha256,
      size,
      mime: mimeType,
    });

    this.queueVariantGeneration(file);

    return { file, deduplicated: false };
  }

  /**
   * The uploader already holds these bytes: check the scope allows reusing its
   * row, restore the row's object from the temp upload if it is missing, drop
   * the temp object, and hand the row back as deduplicated.
   */
  private async reuseOwnStreamedMedia(
    own: FileRecord,
    tempKey: string,
    options: StreamedMediaOptions,
    deleteTempKey: (reason: string) => Promise<void>,
    logSuffix: string,
  ): Promise<StreamedMediaResult> {
    try {
      this.assertStreamedDedupeAllowed(own, options);
    } catch (error) {
      await deleteTempKey(`Failed to clean up rejected ${options.logLabel.toLowerCase()} upload`);
      throw error;
    }
    let restored = false;
    try {
      restored = await this.restoreMissingStreamedMediaContent(
        own,
        tempKey,
        `${options.logLabel}${logSuffix}`,
      );
    } finally {
      await deleteTempKey(
        `Failed to clean up deduplicated ${options.logLabel.toLowerCase()} upload`,
      );
    }
    const prepared = await this.prepareExistingStreamedMediaFile(own, options);
    if (restored) {
      this.queueVariantGeneration(prepared);
    }
    logger.info(`${options.logLabel} already exists for this owner, returning it${logSuffix}`, {
      sha256: prepared.sha256,
      fileId: prepared.id,
    });
    return { file: prepared, deduplicated: true };
  }

  /**
   * Evict a cached-media asset created via {@link uploadCachedMediaStream}.
   *
   * Hard scoping: the asset MUST sit in the `__federation_media_cache__` system
   * namespace AND carry the cache purpose, otherwise the call is rejected so a
   * service token can never delete user-owned media. The boolean return
   * distinguishes "not found" from "found but out of scope".
   *
   * The storage goes through the same durable, shared-content-guarded purge as
   * every other delete ({@link tombstoneAndOwePurge}), so a cached video's HLS
   * segments (in its variant directory) go too.
   */
  async deleteCachedMedia(fileId: string): Promise<{ deleted: boolean; outOfScope: boolean }> {
    const file = await findFileById(fileId);
    if (!file || file.status === 'deleted') {
      return { deleted: false, outOfScope: false };
    }

    const inCacheNamespace =
      file.purpose === FEDERATION_MEDIA_CACHE_PURPOSE &&
      file.systemOwner === '__federation_media_cache__';

    if (!inCacheNamespace) {
      logger.warn('Refusing to delete non-cache asset via cache endpoint', {
        fileId,
        purpose: file.purpose,
        ownerUserId: file.ownerUserId,
        systemOwner: file.systemOwner,
      });
      return { deleted: false, outOfScope: true };
    }

    const tombstoned = await this.tombstoneAndOwePurge((tx) => tombstoneFile(tx, fileId), {
      awaitPurge: true,
    });
    if (!tombstoned) {
      return { deleted: false, outOfScope: false };
    }

    logger.info('Cached media deleted', { fileId });

    return { deleted: true, outOfScope: false };
  }

  /**
   * Remove ONE federation media-cache entry that no holder application points
   * at any more and that was not handed out since `handedOutBefore` (the
   * retention pass, `fileRetention.service.ts`): tombstoned and purged through
   * the same ledger as {@link deleteCachedMedia}, and taken off the CDN.
   * `false`: it no longer qualifies (handed out again, referenced, evicted, or
   * not a cache entry at all), and nothing changed.
   */
  async removeOrphanedFederationCacheEntry(
    fileId: string,
    handedOutBefore: Date,
  ): Promise<boolean> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneOrphanedFederationCacheFile(tx, fileId, handedOutBefore),
      { awaitPurge: true },
    );
    if (!tombstoned) return false;
    this.invalidateServedPaths(tombstoned);
    logger.info('Orphaned federation media cache entry removed', { fileId });
    return true;
  }

  /**
   * Complete file upload - commit metadata and trigger variant generation
   */
  async completeUpload(
    request: AssetCompleteRequest,
    requestingUserId: string,
  ): Promise<FileRecord> {
    try {
      const existing = await findFileById(request.fileId);
      if (!existing || existing.status === 'deleted') {
        throw new Error('File not found');
      }
      // Only the row's owner commits its metadata and visibility. Before rows
      // were per owner this was unchecked, and any account could rename,
      // re-describe or re-publish anyone's upload by id.
      if (existing.ownerUserId !== requestingUserId) {
        throw new ForbiddenError('You do not own this file');
      }
      // The presigned PUT stores bytes the API never saw, so they cannot have
      // been sanitized: an SVG is stored only through a path that reads it
      // (ADR 0043 stage 4c).
      if (isSvgType(request.mime) || request.mime.toLowerCase().startsWith('image/svg')) {
        throw svgRequiresSanitizationError();
      }
      // An encrypted file stays one: private, ciphertext, marked by the server.
      const encrypted = isEncryptedFile(existing);
      if (encrypted) assertEncryptedVisibility(request.visibility);

      // Verify file exists in storage
      const exists = await this.s3Service.fileExists(existing.storageKey);
      if (!exists) {
        throw new Error('File not found in storage');
      }

      const catalogue = await loadProductBillingCatalogue();
      let admittedSize = request.size;
      if (catalogue.storageAdapter) {
        const object = await this.s3Service.headObject(existing.storageKey);
        if (!object || !Number.isSafeInteger(object.size) || object.size <= 0)
          throw new BadRequestError('Uploaded object size could not be verified');
        admittedSize = object.size;
        // Configured admission refuses unadmitted relocation copies. Refuse the
        // visibility change before persisting it, so a failed completion never
        // leaves a row that says public while its bytes stay under a private key.
        const visibility = request.visibility ?? existing.visibility;
        const keys = [
          existing.storageKey,
          ...(existing.variants ?? []).map((variant) => variant.key),
        ];
        if (keys.some((key) => this.targetKeyForVisibility(key, visibility) !== key))
          await assertPhysicalStoragePathSupported(
            await meteredOwnerId(existing),
            'visibility relocation copy',
          );
      }
      const file = await updateFile(request.fileId, {
        originalName: normalizeInlineText(request.originalName),
        size: admittedSize,
        mime: encrypted ? ENCRYPTED_FILE_MIME : request.mime,
        // The application it came from stays the one recorded at upload.
        metadata: encrypted
          ? encryptedFileMetadata(request.metadata, encryptedFileApplicationId(existing.metadata))
          : (withoutServerOwnedMetadata(request.metadata) ?? {}),
        ...(request.visibility && !encrypted ? { visibility: request.visibility } : {}),
      });
      if (!file) {
        throw new Error('File not found');
      }
      this.cacheFile(file);

      // Align the object's S3 prefix with its (now-known) visibility so public
      // uploads are immediately CDN-reachable. `initUpload` generated a private
      // key before visibility was known, so a public asset's bytes start under
      // the non-public prefix; relocate them under `public/` here.
      const relocated = await this.relocateAllForVisibility(file);

      // Variant generation reads `file.storageKey` (now relocated) and writes
      // variant keys under the prefix matching `file.visibility`.
      this.queueVariantGeneration(relocated);

      logger.info('Asset upload completed', {
        fileId: relocated.id,
        originalName: request.originalName,
        visibility: relocated.visibility,
      });

      return relocated;
    } catch (error) {
      logger.error('Error completing asset upload:', error);
      throw error;
    }
  }

  /**
   * Record that an application uses a file (`file_references`, ADR 0043 D4).
   *
   * A reference NEVER changes the file's visibility — it used to: linking
   * re-derived it from the entity type, so a non-avatar link silently made a
   * public file private (Mercaria's review media) and an avatar link made a
   * private one public. Only the owner changes visibility, explicitly
   * (`updateFileVisibility`). A trashed file is brought back to `active`, as a
   * link always did, and served again (`enterServing`); the reference clears
   * its `unreferenced_since` in the same transaction (D5).
   *
   * Authorization is the caller's: the session route admits only the file's
   * owner, the service route only what ADR 0043 D4 lets an application use.
   * `created` says whether a reference was added (false: it already existed).
   */
  async linkFile(
    fileId: string,
    request: AssetLinkRequest,
  ): Promise<{ file: FileRecord; created: boolean }> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }

      if (file.status === 'deleted') {
        throw new Error('Cannot link to deleted file');
      }

      // `(file_id, application_id, entity_type, entity_id)` is UNIQUE, so a
      // duplicate is refused by the database rather than by a read-then-write
      // two concurrent requests could both pass — which matters because a
      // duplicate would inflate the usage count that decides `trash`.
      const { created, restored, ownerRecorded } = await insertFileReference(fileId, {
        applicationId: request.applicationId,
        entityType: request.entityType,
        entityId: request.entityId,
        createdByUserId: request.createdByUserId,
      });

      if (!created) {
        logger.debug('Reference already exists', {
          fileId,
          applicationId: request.applicationId,
          ownerRecorded,
        });
        if (!ownerRecorded) return { file, created: false };
        // The application's own reference now records its owner as creator:
        // a cached copy would still show it creator-less.
        const reread = await findFileById(fileId);
        return { file: reread ? this.cacheFile(reread) : file, created: false };
      }

      const reread = await findFileById(fileId);
      if (!reread) {
        throw new Error('File not found');
      }
      const updated = restored ? await this.enterServing(reread) : this.cacheFile(reread);

      logger.info('File referenced', {
        fileId,
        applicationId: request.applicationId,
        entityType: request.entityType,
        totalReferences: updated.links.length,
      });

      return { file: updated, created: true };
    } catch (error) {
      logger.error('Error linking file:', error);
      throw error;
    }
  }

  /**
   * Remove one application's use of a file. `removed` says whether a
   * reference was actually there.
   *
   * `createdByUserIds` narrows the removal to a reference one of those people
   * created (a session that does not own the file).
   *
   * NEVER trashes or deletes the file, on any path (ADR 0043 D5). The last
   * reference going stamps `unreferenced_since` in the same transaction: an
   * account's file is then *not in use* for its person, who alone moves it to
   * trash or deletes it; an application's file is collected 24 hours later by
   * `fileLifecycle.worker.ts`. (Until stage 2 an owner's session removing the
   * last link moved the file to trash.)
   */
  async unlinkFile(
    fileId: string,
    key: FileReferenceKey,
    options: { createdByUserIds?: readonly string[] } = {},
  ): Promise<{ file: FileRecord; removed: boolean }> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }

      const removed = await deleteFileReference(fileId, key, options.createdByUserIds);

      const updated = await findFileById(fileId);
      if (!updated) {
        throw new Error('File not found');
      }
      this.cacheFile(updated);

      logger.info('File reference removed', {
        fileId,
        applicationId: key.applicationId,
        entityType: key.entityType,
        removed,
        remainingReferences: updated.links.length,
      });

      return { file: updated, removed };
    } catch (error) {
      logger.error('Error unlinking file:', error);
      throw error;
    }
  }

  /**
   * Get multiple files by ID.
   *
   * The result is unordered and may be shorter than the input — batch resolvers
   * are lenient and simply omit ids they cannot resolve.
   */
  async getFilesByIds(fileIds: string[]): Promise<FileRecord[]> {
    return findFilesByIds(fileIds);
  }

  /**
   * Get file by ID with full metadata
   */
  async getFile(fileId: string): Promise<FileRecord | null> {
    try {
      // A `temp-` id is a client-side placeholder for an upload that has not
      // been committed yet; it is never a stored row.
      if (fileId.startsWith('temp-')) {
        return null;
      }

      const cached = fileCache.get(fileId);
      if (cached) {
        return cached;
      }

      // An invalidation that arrives while this read is in flight (a write
      // committed on this or another task) wins: the record read may predate it.
      const readStartedAt = Date.now();
      const file = await findFileById(fileId);
      if (file) {
        fileCache.setIfFresh(fileId, file, readStartedAt);
        return file;
      }
      return null;
    } catch (error) {
      logger.error('Error getting file', error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  /**
   * Fetch the raw bytes of a file from the storage backend.
   * Returns null if the file does not exist or is not in active state.
   * Used by the outbound email transporter to attach blobs to RFC822 messages.
   */
  async getFileBuffer(fileId: string): Promise<Buffer | null> {
    const file = await this.getFile(fileId);
    if (!file || file.status === 'deleted') return null;
    return this.s3Service.downloadBuffer(file.storageKey);
  }

  async fileContentExists(fileId: string, file?: FileRecord): Promise<boolean> {
    const fileObj = file ?? (await this.getFile(fileId));
    if (!fileObj || fileObj.status === 'deleted') return false;
    return this.s3Service.fileExists(fileObj.storageKey);
  }

  /**
   * Re-fetch a federated asset's missing original from `metadata.remoteUrl`.
   * The remote may now serve different bytes, so they are stored only when
   * `sha256(downloaded) === file.sha256`; otherwise nothing is written (#1285).
   * Concurrent reads of one missing file share a single attempt.
   */
  repairMissingFederationFileContent(file: FileRecord): Promise<boolean> {
    if (!file || file.status === 'deleted') {
      return Promise.resolve(false);
    }
    const inFlight = federationRepairsInFlight.get(file.id);
    if (inFlight) return inFlight;
    const attempt = this.repairFederationFileContentOnce(file).finally(() => {
      federationRepairsInFlight.delete(file.id);
    });
    federationRepairsInFlight.set(file.id, attempt);
    return attempt;
  }

  private async repairFederationFileContentOnce(file: FileRecord): Promise<boolean> {
    if (await this.s3Service.fileExists(file.storageKey)) {
      return true;
    }

    const remoteUrl = this.getFederationRepairRemoteUrl(file);
    if (!remoteUrl) {
      return false;
    }
    if (isRecentFederationRepairMismatch(file.id)) {
      return false;
    }

    try {
      const repaired = await this.fetchFederationRepairImage(remoteUrl);
      if (!repaired) {
        return false;
      }

      const downloadedSha256 = AssetService.calculateSHA256(repaired.buffer);
      if (downloadedSha256 !== file.sha256) {
        recordFederationRepairMismatch(file.id);
        logger.warn('Federation repair refused: remote bytes do not match the stored digest', {
          fileId: file.id,
          expectedSha256: file.sha256,
          downloadedSha256,
          remoteHost: repairUrlHost(remoteUrl),
          size: repaired.buffer.length,
        });
        return false;
      }

      if (file.ownerUserId && (await loadProductBillingCatalogue()).storageAdapter)
        await reserveStorageBytes({
          accountId: file.ownerUserId,
          sha256: file.sha256,
          objectKey: file.storageKey,
          size: repaired.buffer.length,
          kind: 'server',
        });
      await this.s3Service.uploadBuffer(file.storageKey, repaired.buffer, {
        contentType: repaired.mime,
        cacheControl: IMMUTABLE_ASSET_CACHE_CONTROL,
      });

      const updated = await updateFile(file.id, {
        size: repaired.buffer.length,
        mime: repaired.mime,
        ext: this.getExtensionFromMime(repaired.mime),
      });
      if (!updated) {
        return false;
      }

      // The caller holds this record; keep its in-hand copy consistent with the
      // row that was just written.
      file.size = updated.size;
      file.mime = updated.mime;
      file.ext = updated.ext;
      this.cacheFile(updated);
      this.queueVariantGeneration(updated);

      logger.info('Repaired missing federation asset storage from remote URL', {
        fileId: file.id,
        storageKey: file.storageKey,
        mime: repaired.mime,
        size: repaired.buffer.length,
      });
      return true;
    } catch (error) {
      logger.warn('Failed to repair missing federation asset storage', {
        fileId: file.id,
        storageKey: file.storageKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Compute the visibility-aligned target for an S3 key: under the `public/`
   * prefix for public visibility, without it otherwise.
   */
  private targetKeyForVisibility(key: string, visibility: FileVisibility): string {
    return visibility === 'public' ? applyPublicPrefix(key) : stripPublicPrefix(key);
  }

  /** The spelling a key needs for how the file is SERVED (`isServedPublicly`). */
  private targetKeyForServing(key: string, file: Pick<FileRecord, 'visibility' | 'status'>) {
    return isServedPublicly(file) ? applyPublicPrefix(key) : stripPublicPrefix(key);
  }

  /**
   * Make every key of the file (original and renditions) the spelling its
   * visibility needs — under `public/` for public, bare otherwise — so a
   * now-private asset leaves the CDN and a now-public one becomes reachable.
   *
   * Storage is SHARED between owners' rows for the same bytes, so this never
   * moves an object out from under anyone: it COPIES to the new spelling and
   * repoints this row, under the content-hash lock (a purge cannot delete the
   * fresh copy before the row references it), and then owes the OLD spelling a
   * delete through `storage_object_deletions` (reason `file.relocated`). The
   * storage-deletion worker deletes each spelling no live row uses — so a key
   * another owner's row still uses stays, and a public copy nobody uses any
   * more goes (with its CloudFront invalidation) — and retries a failure.
   *
   * A legacy public object kept at a bare key may have a backfilled `public/`
   * copy; on a downgrade that copy is owed the same guarded delete even though
   * the row's key itself does not change.
   */
  private async relocateAllForVisibility(file: FileRecord): Promise<FileRecord> {
    // The SERVED spelling: a public file outside `active` is off the CDN too
    // (ADR 0043 D5, OxyHQ/oxy#1284) — its visibility is kept for its restore.
    const wantPublic = isServedPublicly(file);
    const keys = [
      { variantId: null as string | null, key: file.storageKey, hlsRendition: false },
      ...file.variants.map((variant) => ({
        variantId: variant.id as string | null,
        key: variant.key,
        hlsRendition: isHlsRenditionVariant(variant.type),
      })),
    ];
    const moves = keys
      .map((entry) => ({
        ...entry,
        target: this.targetKeyForServing(entry.key, file),
      }))
      .filter((entry) => entry.target !== entry.key);

    // A downgrade also owes any legacy backfilled `public/` copy of a bare key.
    const staleCopies: string[] = [];
    if (!wantPublic) {
      for (const { key } of keys) {
        if (!isPublicKey(key) && (await this.s3Service.fileExists(applyPublicPrefix(key)))) {
          staleCopies.push(key);
        }
      }
    }

    if (moves.length === 0 && staleCopies.length === 0) {
      return file;
    }

    const ledgerIds = await withContentHashLock(file.sha256, async (tx) => {
      for (const move of moves) {
        if (!(await this.s3Service.fileExists(move.target))) {
          if (!(await this.s3Service.fileExists(move.key))) {
            logger.warn('Cannot copy object for visibility change; source missing', {
              fileId: file.id,
              sourceKey: move.key,
              targetKey: move.target,
              visibility: file.visibility,
            });
            continue;
          }
          await assertPhysicalStoragePathSupported(
            await meteredOwnerId(file),
            'visibility relocation copy',
          );
          await this.s3Service.copyFile(
            move.key,
            move.target,
            move.variantId === null ? { sizeHint: file.size } : {},
          );
        }
        if (move.hlsRendition) await this.copyHlsSegments(file, move.key, move.target);
      }
      for (const move of moves) {
        if (move.variantId === null) {
          await tx
            .update(filesTable)
            .set({ storageKey: move.target })
            .where(eq(filesTable.id, file.id));
        } else {
          await updateVariantKey(move.variantId, move.target, tx);
        }
      }
      return recordFileStorageRelocation(tx, file, [
        ...moves.map((move) => move.key),
        ...staleCopies,
      ]);
    });

    await this.drainStorageDeletion(file.id, ledgerIds);

    const updated = await findFileById(file.id);
    if (!updated) {
      return file;
    }
    this.cacheFile(updated);
    logger.info('Relocated asset objects to match visibility', {
      fileId: updated.id,
      visibility: updated.visibility,
      storageKey: updated.storageKey,
      variantCount: updated.variants.length,
      moved: moves.length,
    });
    return updated;
  }

  /**
   * Copy the segments a rendition playlist lists next to the playlist's new
   * spelling. Segments are not variant rows — the playlist is their only record
   * — so moving the rows alone left a public ladder whose every segment 403'd on
   * the CDN. The old copies are not owed a delete here: segment keys are
   * content-addressed and may be another owner's, and deleting the asset sweeps
   * its whole variant directory in both spellings (`storageTargetsForAsset`).
   */
  private async copyHlsSegments(
    file: FileRecord,
    fromPlaylistKey: string,
    toPlaylistKey: string,
  ): Promise<void> {
    const playlist = (await this.s3Service.downloadBuffer(toPlaylistKey)).toString('utf8');
    let missing = 0;
    await assertPhysicalStoragePathSupported(
      await meteredOwnerId(file),
      'visibility relocation copy',
    );
    await Promise.all(
      playlistUris(playlist).map(async (uri) => {
        const target = playlistSiblingKey(toPlaylistKey, uri);
        if (await this.s3Service.fileExists(target)) return;
        const source = playlistSiblingKey(fromPlaylistKey, uri);
        if (!(await this.s3Service.fileExists(source))) {
          missing += 1;
          return;
        }
        await this.s3Service.copyFile(source, target);
      }),
    );
    if (missing > 0) {
      // A ladder generated before segments were stored under the names its
      // playlist lists: `scripts/repair-hls-segment-keys.ts` restores them.
      logger.warn('HLS segments missing for visibility change', {
        fileId: file.id,
        playlistKey: fromPlaylistKey,
        missing,
      });
    }
  }

  /**
   * Resolve the public CDN URL for a file (or one of its variants), or `null`
   * when the asset is NOT servable via the public CDN.
   *
   * Returns a `cloud.oxy.so` URL only when BOTH hold:
   *   1. the file's lifecycle status is `active`,
   *   2. the file's visibility is `public`, AND
   *   3. the servable object physically lives under the CDN-reachable `public/`
   *      prefix in S3.
   *
   * Trashed/deleted/private/unlisted assets always return `null` so they can never leak through
   * the public CDN. A public asset whose bytes are not yet under `public/`
   * (legacy objects awaiting the S3 backfill) also returns `null`, so the caller
   * falls back to streaming through our own origin — never to a raw S3 URL.
   *
   * No client URL produced here is ever an `amazonaws.com` URL.
   */
  /**
   * The key a request for `variant` is answered from: the rendition's, or the
   * original's when the image cannot be rendered at all (`ImageNotRenderableError`)
   * — exactly as an image is served when it has no renditions. Every other
   * failure is the caller's.
   */
  async variantKeyOrOriginal(file: FileRecord, variant: string): Promise<string> {
    try {
      return (await this.ensureVariant(file.id, variant, file)).key;
    } catch (error) {
      if (!(error instanceof ImageNotRenderableError)) throw error;
      logger.info('Rendition asked of an image that cannot be rendered; serving the original', {
        fileId: file.id,
        variant,
      });
      return file.storageKey;
    }
  }

  async getPublicCdnUrl(file: FileRecord, variant?: string): Promise<string | null> {
    // A trashed/deleted asset must never be reachable via the public CDN, even
    // if its visibility is still `public`. Gate on active status first so a
    // soft-deleted or trashed object can't continue serving from cloud.oxy.so.
    if (file.status !== 'active' || file.visibility !== 'public') {
      return null;
    }

    let storageKey = file.storageKey;
    if (variant) {
      storageKey = await this.variantKeyOrOriginal(file, variant);
    }

    const reachable = await this.cdnUrlIfReachable(storageKey);
    if (reachable || isPublicKey(storageKey)) {
      return reachable;
    }

    // A public, active file whose object is still at its bare (private)
    // spelling with no `public/` copy: a rendition made before the file was
    // published, or a legacy key the one-shot backfill never copied. The bytes
    // exist and the file is public, so publish them now (copy under `public/`
    // and repoint the row, the same relocation a visibility change does)
    // rather than answer the public CDN with a 404 for an image that exists.
    // Every later request takes the fast path above.
    if (!(await this.s3Service.fileExists(storageKey))) {
      return null;
    }
    logger.warn('Public file served from a private key; publishing it to the CDN', {
      fileId: file.id,
      variant,
      storageKey,
    });
    await this.enterServing(file);
    return this.cdnUrlIfReachable(storageKey);
  }

  /**
   * The `cloud.oxy.so` URL of `key` when its bytes are CDN-reachable: the key
   * itself when it is a `public/` key, else its backfilled `public/` copy.
   */
  private async cdnUrlIfReachable(key: string): Promise<string | null> {
    if (isPublicKey(key)) {
      return (await this.s3Service.fileExists(key)) ? cdnUrlForStorageKey(key) : null;
    }
    const publicKey = applyPublicPrefix(key);
    if (await this.s3Service.fileExists(publicKey)) {
      return buildCdnUrl(stripPublicPrefix(publicKey));
    }
    return null;
  }

  /**
   * Resolve the client-facing URL for an asset (or one of its variants).
   *
   * Returns a public CDN (`cloud.oxy.so`) URL when the asset is public AND its
   * bytes are CDN-reachable. Returns `null` when the asset must instead be
   * served through our own origin — private/unlisted assets, or a public object
   * not yet copied under the `public/` prefix. Callers MUST treat `null` as
   * "stream through `/assets/:id/stream`" and never as an error condition.
   *
   * This method NEVER returns a raw S3 (`amazonaws.com`) URL — public goes to
   * the CDN, everything else goes through our origin.
   */
  async getFileUrl(
    fileId: string,
    variant?: string,
    _expiresIn = 3600,
    file?: FileRecord,
  ): Promise<string | null> {
    const fileObj = file ?? (await this.getFile(fileId));
    if (!fileObj) {
      return null;
    }

    return this.getPublicCdnUrl(fileObj, variant);
  }

  /**
   * Get deletion impact summary
   */
  async getDeletionSummary(fileId: string): Promise<AssetDeleteSummary> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }

      const affectedApps = [...new Set(file.links.map((link) => link.applicationId))];
      const wouldDelete = file.links.length === 0;
      const variants = file.variants.map((v) => v.type);

      return {
        fileId,
        wouldDelete,
        affectedApps,
        remainingLinks: file.links.length,
        variants,
      };
    } catch (error) {
      logger.error('Error getting deletion summary:', error);
      throw error;
    }
  }

  /**
   * Delete file permanently
   */
  async deleteFile(fileId: string, force = false, requestingUserId?: string): Promise<void> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }

      // Already deleted: nothing is owed. Purging a tombstone's keys again could
      // remove the bytes of a NEWER live row that has since taken the same
      // content hash (and therefore the same keys).
      if (file.status === 'deleted') {
        return;
      }

      // Authorization Check
      if (requestingUserId && file.ownerUserId !== requestingUserId) {
        throw new Error('Unauthorized: You do not own this file');
      }

      if (!force && file.links.length > 0) {
        // Verify if links are actually active (optional enhancement)
        // For now, strict check
        throw new Error('Cannot delete file with active links. Use force=true to override.');
      }

      const tombstoned = await this.tombstoneAndOwePurge((tx) => tombstoneFile(tx, fileId), {
        awaitPurge: true,
      });
      if (!tombstoned) {
        // A concurrent delete got there first; it owns the purge.
        return;
      }

      logger.info('File deleted permanently', {
        fileId,
        force,
        linksRemoved: file.links.length,
      });
    } catch (error) {
      logger.error('Error deleting file:', error);
      throw error;
    }
  }

  /**
   * Free the space one application's end-to-end encrypted files take in a
   * person's storage (`DELETE /storage/encrypted/:application`): up to
   * `limit` of `ownerUserId`'s encrypted files recorded for `applicationId`
   * (null: those no application was recorded for), active or in trash, are
   * deleted for good — not moved to trash: nobody but their app can open
   * them, and the point is the space. Each goes like any deleted file
   * ({@link tombstoneAndOwePurge}: the purge owed in the same commit, the
   * applications using it told), its bytes purged in the background. Never
   * another account's file, a plain file, or another application's.
   * `hasMore` says a further call has more to delete.
   */
  async freeEncryptedStorage(
    ownerUserId: string,
    applicationId: string | null,
    limit = FREE_ENCRYPTED_STORAGE_BATCH,
  ): Promise<{ deletedCount: number; deletedBytes: number; hasMore: boolean }> {
    const due = await freeableEncryptedFileIds(ownerUserId, applicationId, limit + 1);
    let deletedCount = 0;
    let deletedBytes = 0;
    for (const { id } of due.slice(0, limit)) {
      const row = await this.tombstoneAndOwePurge((tx) => tombstoneFile(tx, id), {
        awaitPurge: false,
      });
      // A concurrent delete got there first; it owns the purge.
      if (!row) continue;
      deletedCount += 1;
      deletedBytes += row.size;
    }
    logger.info('Encrypted files deleted to free space', {
      ownerUserId,
      applicationId,
      deletedCount,
      deletedBytes,
    });
    return { deletedCount, deletedBytes, hasMore: due.length > limit };
  }

  /**
   * Tombstone a row and record the storage it is owed IN THE SAME TRANSACTION
   * (`storage_object_deletions`, reason `file.deleted`), then work those ledger
   * rows off. Every per-asset delete goes through here.
   *
   * - **Durable.** A tombstone never exists without its purge being owed; an S3
   *   or network failure leaves the ledger rows pending and the storage-deletion
   *   worker retries them with backoff until the objects are gone.
   * - **Race-free.** The purge re-checks for a live row holding the same content
   *   hash and deletes only under the content-hash lock, which every new live
   *   row's insert also takes (`contentHashLock.ts`). A fresh upload of the same
   *   bytes landing after the tombstone keeps its objects (`retained_shared`).
   * - **Invalidated.** The purge deletes through `S3Service.deleteFile`, which
   *   queues a CloudFront invalidation for every deleted public key.
   *
   * `awaitPurge: false` returns once the tombstone commits and drains in the
   * background — for a caller whose request must not wait on hundreds of HLS
   * segment deletes. Either way a failed drain is only logged: the worker owns it.
   */
  private async tombstoneAndOwePurge(
    tombstone: (tx: Transaction) => Promise<FileRecord | null>,
    options: { awaitPurge: boolean },
  ): Promise<FileRecord | null> {
    const recorded = await getDb().transaction(async (tx) => {
      const row = await tombstone(tx);
      if (!row) return null;
      const ledgerIds = await recordFileStorageDeletion(
        tx,
        row,
        row.variants.map((variant) => variant.key),
      );
      // Every application using the file, and its owning application, is
      // told in the same commit (ADR 0043 D9).
      await recordFileEvents(tx, 'file.deleted', [row.id]);
      return { row, ledgerIds };
    });
    if (!recorded) return null;

    fileCache.invalidate(recorded.row.id);

    const drain = this.drainStorageDeletion(recorded.row.id, recorded.ledgerIds);
    if (options.awaitPurge) {
      await drain;
    } else {
      this.backgroundPurges.add(drain);
      void drain.finally(() => this.backgroundPurges.delete(drain));
    }
    return recorded.row;
  }

  /**
   * After an application's deletion committed (ADR 0043 D8,
   * `applicationDeletion.service.ts`): CDN and cache invalidation
   * ({@link invalidateDeletedApplicationFiles}), then start working off the
   * storage the commit owed — in the background; what this does not finish,
   * the storage-deletion worker does. Never throws.
   */
  finishApplicationDeletion(content: DeletedApplicationContent): void {
    invalidateDeletedApplicationFiles(content);
    if (content.ledgerIds.length === 0) return;
    const drain = this.drainStorageDeletion('application-deletion', [...content.ledgerIds]);
    this.backgroundPurges.add(drain);
    void drain.finally(() => this.backgroundPurges.delete(drain));
  }

  /** Purges started with `awaitPurge: false` and not yet finished. */
  private readonly backgroundPurges = new Set<Promise<void>>();

  /** Wait for every background purge started so far (tests; graceful shutdown). */
  async settleStoragePurges(): Promise<void> {
    while (this.backgroundPurges.size > 0) {
      await Promise.allSettled([...this.backgroundPurges]);
    }
  }

  /** Work off the ledger rows a delete just recorded. Never throws: the worker owns what is left. */
  private async drainStorageDeletion(fileId: string, ledgerIds: string[]): Promise<void> {
    try {
      const result = await runStorageDeletionBatch({
        ownerId: STORAGE_DELETION_DRAIN_OWNER,
        ids: ledgerIds,
        store: {
          deleteObject: (key) => this.s3Service.deleteFile(key),
          listKeys: async (prefix, maxKeys) =>
            (await this.s3Service.listFiles(prefix, maxKeys)).map((item) => item.key),
        },
      });
      if (result.failed > 0) {
        logger.warn('Asset storage purge incomplete; the storage-deletion worker will retry', {
          fileId,
          ...result,
        });
      }
    } catch (error) {
      logger.error('Asset storage purge failed to run; the storage-deletion worker will retry', {
        fileId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Delete federation-owned media on behalf of the application that uploaded it
   * (`POST /assets/service/federation`), e.g. when the federated source deleted
   * the post the media belonged to.
   *
   * Authorization is ONE conditional write ({@link tombstoneFederatedFileForApp}):
   * the row is tombstoned only if it is live, this application's federated
   * media, and not held by anyone else (a link by another account, a mail
   * attachment, a listing screenshot). The storage is then owed and purged
   * through {@link tombstoneAndOwePurge} — never before the tombstone commits, so
   * a row that fails any condition never has its bytes touched.
   *
   * Outcomes: `deleted` (tombstoned; purge owed and started), `not_found`
   * (unknown or already deleted — done), `in_use` (somebody else holds it — kept;
   * nothing to retry), `forbidden` (not this application's federated media).
   */
  async deleteFederatedMediaForApp(
    fileId: string,
    appId: string,
    options: { awaitPurge?: boolean } = {},
  ): Promise<FederatedMediaDeleteOutcome> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneFederatedFileForApp(tx, fileId, appId),
      { awaitPurge: options.awaitPurge ?? false },
    );

    if (!tombstoned) {
      const refusal = await classifyFederatedDeleteRefusal(fileId, appId);
      if (refusal === 'forbidden') {
        logger.warn('Refusing to delete asset via federated media delete: out of scope', {
          fileId,
          appId,
        });
      } else if (refusal === 'in_use') {
        logger.info('Keeping federated media: another account still uses it', { fileId, appId });
      }
      return refusal;
    }

    return 'deleted';
  }

  /**
   * The owner moves their own ACTIVE file to trash (ADR 0043 D5): it stops
   * being served and leaves the CDN at once, and every application using it
   * is told `file.trashed` (D9). Kept until the owner restores or deletes it —
   * an account's trash never expires. `null` when it is not `ownerUserId`'s
   * active file.
   */
  async trashFile(fileId: string, ownerUserId: string): Promise<FileRecord | null> {
    const trashed = await trashAccountFile(fileId, ownerUserId);
    if (!trashed) return null;
    logger.info('File moved to trash by its owner', { fileId, ownerUserId });
    return this.leaveServing(trashed);
  }

  /**
   * Restore a file from trash. A file that is not in trash — restored or
   * deleted meanwhile, or `blocked` after a content claim, which only a
   * reinstated claim brings back (ADR 0043 D10) — is a 409
   * `FILE_NOT_IN_TRASH`, never a server error.
   */
  async restoreFile(fileId: string): Promise<FileRecord> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }

      const reactivated = file.status === 'trash' ? await reactivateTrashedFile(fileId) : null;
      if (!reactivated) {
        throw new ApiError(409, 'File is not in trash', 'FILE_NOT_IN_TRASH', {
          status: (await findFileById(fileId))?.status ?? file.status,
        });
      }
      // Back under `public/` if it is public: trash had taken it off the CDN.
      const restored = await this.enterServing(reactivated);

      logger.info('File restored from trash', { fileId });

      return restored;
    } catch (error) {
      logger.error('Error restoring file:', error);
      throw error;
    }
  }

  /**
   * The file just came back to `active` (a restore, a new reference, a
   * re-upload): if it is public, move its objects back under `public/` so the
   * CDN serves it again. Best effort — a failed copy is logged, and until it
   * succeeds the origin stream route serves the bytes (a public object at a
   * bare key is streamed through origin, never refused).
   */
  async enterServing(file: FileRecord): Promise<FileRecord> {
    this.cacheFile(file);
    if (!isServedPublicly(file)) return file;
    try {
      return await this.relocateAllForVisibility(file);
    } catch (error) {
      logger.error('Restored public file could not be republished to the CDN', {
        fileId: file.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return file;
    }
  }

  /**
   * The file just left `active` (ADR 0043 D5): take its objects off the
   * CDN-reachable `public/` prefix — the CDN's origin is the bucket, so an
   * object left there is served whatever the row says — and invalidate every
   * path the CDN may have cached for it: each `public/` spelling of its
   * original and renditions, and the `/<id>` redirect `GET /cdn/:id` answers.
   * The relocation owes the old spelling a delete through
   * `storage_object_deletions`, whose `S3Service.deleteFile` queues the same
   * invalidations again; queueing a path twice costs nothing.
   *
   * Best effort, never throws: the status is already committed and every read
   * path refuses a non-active file, so what is left is CDN hygiene, which the
   * sweep's `unpublishTrashed` step retries.
   */
  async leaveServing(file: FileRecord): Promise<FileRecord> {
    fileCache.invalidate(file.id);
    this.invalidateServedPaths(file);
    try {
      return await this.relocateAllForVisibility(file);
    } catch (error) {
      logger.error('File left active but its public objects could not be moved off the CDN', {
        fileId: file.id,
        status: file.status,
        error: error instanceof Error ? error.message : String(error),
      });
      return file;
    }
  }

  /**
   * The CDN must forget what it holds for this file (its territorial restriction changed): the
   * same paths a file leaving service invalidates.
   */
  refreshServedPaths(file: FileRecord): void {
    fileCache.invalidate(file.id);
    this.invalidateServedPaths(file);
  }

  /**
   * Queue a CloudFront invalidation for every path the CDN may hold for this
   * file. Only a PUBLIC file was ever on the CDN (a private or unlisted one is
   * streamed through origin), so only one costs invalidation paths.
   */
  private invalidateServedPaths(file: FileRecord): void {
    if (file.visibility !== 'public') return;
    const queue = getCdnInvalidationQueue();
    for (const key of [file.storageKey, ...file.variants.map((variant) => variant.key)]) {
      // A bare key may have a backfilled `public/` copy the CDN served.
      queue.enqueueDeletedKey(applyPublicPrefix(key));
    }
    queue.enqueuePath(`/${file.id}`);
  }

  // -------------------------------------------------------------------------
  // The lifecycle sweep's actions (ADR 0043 D5, `fileLifecycle.worker.ts`).
  // Each is ONE conditional write that re-checks the step's whole condition
  // at the moment it acts, so a reference, restore or upload that landed
  // after the candidate was listed wins.
  // -------------------------------------------------------------------------

  /** An application's file unused for 24 hours → trash, off the CDN. `null`: no longer due. */
  async trashUnusedApplicationFile(fileId: string, now: Date): Promise<FileRecord | null> {
    const trashed = await trashUnreferencedApplicationFile(fileId, now);
    if (!trashed) return null;
    logger.info('Application file moved to trash: unused for 24 hours', {
      fileId,
      ownerApplicationId: trashed.ownerApplicationId,
    });
    return this.leaveServing(trashed);
  }

  /**
   * An application's file in trash for 30 days → tombstoned, its storage owed
   * and purged through the `storage_object_deletions` ledger. `false`: no
   * longer due (restored, re-referenced, already gone).
   */
  async purgeTrashedApplicationFile(fileId: string, now: Date): Promise<boolean> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneFileIfDue(tx, fileId, 'purge', now),
      { awaitPurge: true },
    );
    if (!tombstoned) return false;
    this.invalidateServedPaths(tombstoned);
    logger.info('Application file purged: 30 days in trash', {
      fileId,
      ownerApplicationId: tombstoned.ownerApplicationId,
    });
    return true;
  }

  /**
   * An application's BLOCKED file nothing has used for 30 days, once no open
   * claim holds its bytes (ADR 0043 D10) → tombstoned and purged directly,
   * never through trash (a restore from trash would serve it). `false`: no
   * longer due.
   */
  async purgeBlockedApplicationFile(fileId: string, now: Date): Promise<boolean> {
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneFileIfDue(tx, fileId, 'purgeBlocked', now),
      { awaitPurge: true },
    );
    if (!tombstoned) return false;
    logger.info('Blocked application file purged: unused, and no open claim holds it', {
      fileId,
      ownerApplicationId: tombstoned.ownerApplicationId,
    });
    return true;
  }

  /**
   * An upload `POST /assets/init` created and nobody completed, 24 hours old:
   * tombstoned when the store holds NO object at its key (ADR 0043 D5, "uploads
   * that never completed"). One that does hold an object is the account's bytes
   * and is left alone (`has_object`) — counted in the report, never deleted.
   */
  async sweepStaleUpload(
    fileId: string,
    now: Date,
  ): Promise<'tombstoned' | 'has_object' | 'not_due'> {
    const file = await findFileById(fileId);
    if (!file) return 'not_due';
    if (await this.s3Service.fileExists(file.storageKey)) return 'has_object';
    const tombstoned = await this.tombstoneAndOwePurge(
      (tx) => tombstoneFileIfDue(tx, fileId, 'staleUploads', now),
      { awaitPurge: true },
    );
    if (!tombstoned) return 'not_due';
    logger.info('Stale upload removed: initialised 24 hours ago, never completed, no object', {
      fileId,
      ownerUserId: tombstoned.ownerUserId,
    });
    return 'tombstoned';
  }

  /**
   * Move a file whose bytes are gone for good to `lost` (ADR 0043 D13): the
   * repair for a live row that names an object no store holds, run by an
   * operator (`scripts/mark-lost-files.ts`) once the loss is established.
   *
   * Never on the strength of one failed read: the original is looked for in
   * BOTH spellings (bare and `public/`), under the content-hash lock — which a
   * purge and every new row's insert also take — and a federated copy is first
   * re-fetched from its origin. A federation CACHE entry is refused: its using
   * service evicts it and caches it again (D5), which is the cache's repair.
   *
   * The row, its references and its metadata stay; `file.lost` goes to every
   * application using it, and the CDN forgets every path it served for it.
   */
  async markFileLost(fileId: string): Promise<MarkFileLostOutcome> {
    const file = await findFileById(fileId);
    const isLive = (candidate: FileRecord | null) =>
      candidate !== null && (FILE_LIVE_STATUSES as readonly string[]).includes(candidate.status);
    if (!file || !isLive(file)) return 'not_live';
    if (
      file.systemOwner === '__federation_media_cache__' ||
      file.purpose === FEDERATION_MEDIA_CACHE_PURPOSE
    )
      return 'federation_cache';
    if (
      this.getFederationRepairRemoteUrl(file) !== null &&
      (await this.repairMissingFederationFileContent(file))
    )
      return 'present';

    const spellings = [
      ...new Set([stripPublicPrefix(file.storageKey), applyPublicPrefix(file.storageKey)]),
    ];
    const outcome = await withContentHashLock(file.sha256, async (tx) => {
      for (const key of spellings) {
        if (await this.s3Service.fileExists(key)) return 'present' as const;
      }
      return (await markFileLostRow(tx, file.id)) ?? ('not_live' as const);
    });
    if (typeof outcome === 'string') return outcome;

    fileCache.invalidate(outcome.id);
    this.invalidateServedPaths(outcome);
    logger.warn('File marked lost: its stored object is gone in every spelling', {
      fileId: outcome.id,
      sha256: outcome.sha256,
      storageKey: outcome.storageKey,
    });
    return 'lost';
  }

  /** Whether the store holds an object at this file's key (the stale-upload report). */
  async storedObjectExists(fileId: string): Promise<boolean> {
    const file = await findFileById(fileId);
    return file ? this.s3Service.fileExists(file.storageKey) : false;
  }

  /**
   * A public file in trash or blocked whose objects are still under
   * `public/` (it left `active` before leaving took it off the CDN, or that
   * move failed): move them off now. `false` when it is no longer such a file.
   */
  async unpublishTrashedFile(fileId: string): Promise<boolean> {
    const file = await findFileById(fileId);
    if (
      !file ||
      (file.status !== 'trash' && file.status !== 'blocked') ||
      file.visibility !== 'public'
    )
      return false;
    this.invalidateServedPaths(file);
    // Throws on a failed copy: the sweep counts it as failed and retries.
    await this.relocateAllForVisibility(file);
    return true;
  }

  /**
   * Calculate SHA256 hash for content addressing
   */
  static calculateSHA256(buffer: Buffer): string {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  /**
   * Ensure an asset the user owns is public. Used when a file is set as a
   * public-facing profile media field (avatar/banner) — those must render
   * unauthenticated (an `<img>` can't send a bearer token, and private media is
   * denied to anonymous viewers). Owner-gated and best-effort: it never throws,
   * so a profile update is never blocked by a visibility flip.
   */
  async ensureOwnedAssetPublic(fileId: string, userId: string): Promise<void> {
    try {
      if (!fileId || fileId.startsWith('temp-')) return;
      const file = await this.getFile(fileId);
      if (!file) return;
      if (file.ownerUserId !== userId) return;
      if (file.visibility === 'public') return;
      await this.updateFileVisibility(fileId, 'public');
      logger.info('Profile media asset promoted to public', { fileId, userId });
    } catch (error) {
      logger.warn('Failed to promote profile media asset to public', {
        fileId,
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Update file visibility
   */
  async updateFileVisibility(fileId: string, visibility: FileVisibility): Promise<FileRecord> {
    try {
      const file = await findFileById(fileId);
      if (!file) {
        throw new Error('File not found');
      }
      // No bytes to move between spellings (ADR 0043 D13).
      if (file.status === 'lost') {
        throw new ApiError(409, 'This file was lost; it has nothing to publish', 'FILE_LOST');
      }

      // Only update if visibility is actually changing
      if (file.visibility === visibility) {
        return file;
      }
      // An end-to-end encrypted file is only ever private.
      if (isEncryptedFile(file)) assertEncryptedVisibility(visibility);

      if ((file.visibility === 'public') !== (visibility === 'public'))
        await assertPhysicalStoragePathSupported(
          await meteredOwnerId(file),
          'visibility relocation copy',
        );

      // Every application using the file is told in the same transaction
      // (ADR 0043 D9), so the change never commits without its events.
      const updated = await updateFile(
        fileId,
        { visibility },
        {
          afterUpdate: (tx, record) =>
            recordFileEvents(tx, 'file.visibility_changed', [record.id]).then(() => undefined),
        },
      );
      if (!updated) {
        throw new Error('File not found');
      }
      this.cacheFile(updated);

      // Relocate the object + variants so their S3 prefix matches the new
      // visibility: a now-private asset's bytes leave the CDN-reachable
      // `public/` prefix; a now-public asset's bytes move under it.
      return await this.relocateAllForVisibility(updated);
    } catch (error) {
      logger.error('Error updating file visibility:', error);
      throw error;
    }
  }

  /**
   * Check if a user can access a file
   */
  async canUserAccessFile(
    file: FileRecord,
    userId?: string,
    context?: MediaAccessContext,
    supervisionPolicy?: SupervisedAssetPolicy,
  ): Promise<boolean> {
    // Use the centralized MediaPrivacyService for comprehensive checks
    const result = await mediaPrivacyService.checkMediaAccess(
      file,
      userId,
      context,
      supervisionPolicy,
    );
    return result.allowed;
  }

  /**
   * Generate storage key using SHA256 for content addressing.
   *
   * Public assets are placed under the CDN-reachable `public/` prefix so they
   * can be served via CloudFront (`cloud.oxy.so`); private/unlisted assets stay
   * private to S3 and are only reachable through the access-gated origin stream
   * route. The public-vs-private placement decision lives in one place
   * (`storageKeyForVisibility` in `config/cdn.ts`).
   *
   * Several owners' rows share one key for the same bytes; see
   * `sharedStorageKeyFor`.
   *
   * `visibility` defaults to `private` for the two-phase upload flow
   * (`initUpload`), where the storage key (and its presigned PUT URL) must be
   * generated before the client declares visibility at `completeUpload`.
   */
  private generateStorageKey(
    sha256: string,
    mime: string,
    visibility: FileVisibility = 'private',
    uniqueSuffix?: string,
  ): string {
    const ext = this.getExtensionFromMime(mime);
    const year = new Date().getFullYear();
    const month = String(new Date().getMonth() + 1).padStart(2, '0');

    // Content-addressed path: content/{year}/{month}/{first2chars}/{sha256}.{ext}
    // A `uniqueSuffix` (`{sha256}-{suffix}.{ext}`) is for a presigned PUT that
    // must not target a key another owner's row already holds (`initUpload`).
    const prefix = sha256.substring(0, 2);
    const baseKey = `content/${year}/${month}/${prefix}/${sha256}${uniqueSuffix ? `-${uniqueSuffix}` : ''}${ext}`;
    return storageKeyForVisibility(baseKey, visibility);
  }

  /**
   * Get file extension from MIME type
   */
  private getExtensionFromMime(mime: string): string {
    const mimeToExt: Record<string, string> = {
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/png': '.png',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'video/mp4': '.mp4',
      'video/mpeg': '.mpeg',
      'video/quicktime': '.mov',
      'audio/mpeg': '.mp3',
      'audio/wav': '.wav',
      'application/pdf': '.pdf',
      'text/plain': '.txt',
      'application/json': '.json',
      'application/zip': '.zip',
    };

    return mimeToExt[mime] || '';
  }

  /**
   * Schedule variant generation for a freshly stored (or relocated/replaced)
   * file.
   *
   * This HANDS THE WORK OFF and returns; it does not generate anything. The
   * previous implementation awaited `generateVariants` here, which meant every
   * upload started up to seven sharp encodes — or three x264 transcodes plus HLS
   * segmentation — in this process with nothing bounding how many ran at once.
   * None of the eight call sites await this method, so the response was never
   * blocked; the damage was CPU and memory contention on a fractional-vCPU task,
   * which starved the JS thread until the ELB's `/health` probe timed out and
   * the task was killed. See `queue/assetVariants.queue.ts`.
   *
   * Synchronous by design so a caller cannot accidentally await a transcode.
   */
  private queueVariantGeneration(file: FileRecord): void {
    // Ciphertext has nothing to render or probe, and its renditions would be
    // derived from bytes only the people holding the key may see.
    if (isEncryptedFile(file)) return;
    const lane = renditionLaneFor(file);
    const heavy = renditionNeedsEncoder(file);
    logger.info('Queueing variant generation', {
      fileId: file.id,
      mime: file.mime,
      lane,
      heavy,
    });
    enqueueAssetVariantGeneration(file.id, { lane, heavy });
  }
}
