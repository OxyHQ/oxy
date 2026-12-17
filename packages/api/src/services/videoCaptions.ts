/**
 * A video's captions and custom poster: the renditions that belong to ONE
 * file row rather than to its bytes.
 *
 * Every other rendition is content-addressed (`variants/…/<sha256>/…`) and
 * shared by every owner's row for the same bytes: a twin copies the rows and
 * names the same objects (`variantService.copyVariantSet`). A caption track an
 * owner uploaded, or the frame they picked as the poster, is what THAT owner
 * said about their row. So these are stored under a directory of their own
 * (`<sha256>/captions/<uuid>/`, `<sha256>/poster/<uuid>/`), never copied to a
 * twin, never overwritten by a twin's copy, and kept across a re-encode.
 *
 * Captions are `file_variants` rows named `captions_<lang>` (a canonical BCP 47
 * tag, `captions_es`, `captions_pt-BR`) holding one WebVTT object, so the
 * visibility relocation, the deletion sweep (the object sits inside the file's
 * variant root) and the public CDN resolver (`cloud.oxy.so/<id>?variant=…`)
 * treat them like any other rendition.
 */

import { buildCdnUrl, isServedPublicly } from '../config/cdn';
import type { FileRecord, FileVariantRecord } from '../types/file.types';
import { audioTracksForWire, type AudioTrackWire } from './videoAudioTracks';

export const CAPTION_VARIANT_PREFIX = 'captions_';

/** The largest caption file accepted, in UTF-8 bytes. A two-hour film is ~150 KiB. */
export const MAX_CAPTION_BYTES = 512 * 1024;

/** The longest label an owner may give a track. */
export const MAX_CAPTION_LABEL_LENGTH = 80;

/** At most this many tracks per video. */
export const MAX_CAPTION_TRACKS = 50;

export type CaptionFormat = 'vtt' | 'srt';

/** A caption track as every surface reports it. */
export interface CaptionTrack {
  /** Canonical BCP 47 tag (`es`, `pt-BR`). */
  lang: string;
  /** Human label, in the track's own language unless the owner named it. */
  label: string;
  /** True when speech-to-text wrote it; false for a file the owner uploaded. */
  auto: boolean;
  /** When this version of the track was stored; the CDN revision of its URL. */
  readyAt: string;
}

/** One timed cue, as a transcriber produces it. */
export interface CaptionCue {
  startMs: number;
  endMs: number;
  text: string;
}

/** A caption file, label, language or poster choice the request got wrong: a 400. */
export class MediaInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaInputError';
  }
}

/**
 * The canonical BCP 47 spelling of `input` (`pt-br` → `pt-BR`), or `undefined`
 * when it is not a language tag. `und` (undetermined) is refused: a track must
 * say what language it is in.
 */
export function canonicalCaptionLanguage(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 35 || !/^[A-Za-z0-9-]+$/.test(trimmed)) {
    return undefined;
  }
  try {
    const [canonical] = Intl.getCanonicalLocales(trimmed);
    if (!canonical || canonical.toLowerCase().startsWith('und')) return undefined;
    return canonical;
  } catch {
    return undefined;
  }
}

export function captionVariantType(lang: string): string {
  return `${CAPTION_VARIANT_PREFIX}${lang}`;
}

export function isCaptionVariantType(type: string): boolean {
  return type.startsWith(CAPTION_VARIANT_PREFIX);
}

/** The track's language in its own language (`es` → `español`), falling back to the tag. */
export function defaultCaptionLabel(lang: string): string {
  try {
    const name = new Intl.DisplayNames([lang], { type: 'language' }).of(lang);
    if (name && name !== lang) return name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
  } catch {
    // An unknown region or script: the tag is still a label.
  }
  return lang;
}

/** One line, trimmed and bounded; `undefined` for a blank or missing label. */
export function normalizeCaptionLabel(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const label = input.replace(/\s+/g, ' ').trim();
  if (label.length === 0) return undefined;
  if (label.length > MAX_CAPTION_LABEL_LENGTH) {
    throw new MediaInputError(`A caption label is at most ${MAX_CAPTION_LABEL_LENGTH} characters`);
  }
  return label;
}

const VTT_TIMING =
  /^(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}[ \t]+-->[ \t]+(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}(?:[ \t].*)?$/;
const SRT_TIMING =
  /^(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{1,3})[ \t]*-->[ \t]*(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{1,3})/;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function srtTimestamp(h: string, m: string, s: string, ms: string): string {
  return `${pad(Number(h))}:${m}:${s}.${ms.padEnd(3, '0')}`;
}

/** SRT to WebVTT: the `WEBVTT` header, `.` for the millisecond separator, cue numbers kept as ids. */
function srtToVtt(source: string): string {
  const lines = source.split('\n').map((line) => {
    const match = SRT_TIMING.exec(line.trim());
    if (!match) return line;
    const [, h1, m1, s1, ms1, h2, m2, s2, ms2] = match;
    return `${srtTimestamp(h1, m1, s1, ms1)} --> ${srtTimestamp(h2, m2, s2, ms2)}`;
  });
  return `WEBVTT\n\n${lines.join('\n').trim()}\n`;
}

/**
 * An uploaded caption file as the WebVTT Oxy stores: UTF-8, LF line endings,
 * a `WEBVTT` header and at least one well-formed cue timing. SRT is converted.
 * Anything else is a {@link MediaInputError}.
 */
export function normalizeCaptionFile(content: unknown, format: CaptionFormat = 'vtt'): string {
  if (typeof content !== 'string' || content.length === 0) {
    throw new MediaInputError('Caption content is required');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CAPTION_BYTES) {
    throw new MediaInputError(`A caption file is at most ${MAX_CAPTION_BYTES} bytes`);
  }
  if (content.includes('\u0000')) {
    throw new MediaInputError('Caption content is not text');
  }
  const text = content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const vtt = format === 'srt' ? srtToVtt(text) : text;
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(vtt)) {
    throw new MediaInputError('A WebVTT file starts with "WEBVTT"');
  }
  const cues = vtt.split('\n').filter((line) => VTT_TIMING.test(line.trim())).length;
  if (cues === 0) {
    throw new MediaInputError('The caption file has no cues');
  }
  return vtt.endsWith('\n') ? vtt : `${vtt}\n`;
}

function vttTimestamp(totalMs: number): string {
  const ms = Math.max(0, Math.round(totalMs));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(ms % 1000, 3)}`;
}

/**
 * Timed cues as a WebVTT file. Cues are ordered, blank ones dropped, and a cue
 * text never carries the blank line that would end it early or an `-->` that
 * would read as a timing.
 */
export function buildWebVtt(cues: readonly CaptionCue[]): string {
  const body = [...cues]
    .filter(
      (cue) =>
        Number.isFinite(cue.startMs) &&
        Number.isFinite(cue.endMs) &&
        cue.endMs > cue.startMs &&
        cue.text.trim().length > 0,
    )
    .sort((a, b) => a.startMs - b.startMs)
    .map((cue) => {
      const text = cue.text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim().replaceAll('-->', '->'))
        .filter((line) => line.length > 0)
        .join('\n');
      return `${vttTimestamp(cue.startMs)} --> ${vttTimestamp(cue.endMs)}\n${text}`;
    });
  return `WEBVTT\n\n${body.join('\n\n')}\n`;
}

/**
 * True for a rendition that belongs to this file row, not to its bytes: a
 * caption track, or a custom poster and the image sizes rendered from it.
 * Never copied to a twin, and never replaced by a twin's copy.
 */
export function isFileOwnedVariant(variant: Pick<FileVariantRecord, 'type' | 'metadata'>): boolean {
  return isCaptionVariantType(variant.type) || variant.metadata?.fileOwned === true;
}

function metadataString(variant: FileVariantRecord, key: string): string | undefined {
  const value = variant.metadata?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** The file's ready caption tracks, ordered by language. */
export function fileCaptionTracks(file: Pick<FileRecord, 'variants'>): CaptionTrack[] {
  return file.variants
    .filter((variant) => isCaptionVariantType(variant.type) && variant.readyAt)
    .map((variant) => {
      const lang = variant.type.slice(CAPTION_VARIANT_PREFIX.length);
      return {
        lang,
        label: metadataString(variant, 'label') ?? defaultCaptionLabel(lang),
        auto: variant.metadata?.auto === true,
        readyAt: new Date(variant.readyAt as Date).toISOString(),
      };
    })
    .sort((a, b) => a.lang.localeCompare(b.lang));
}

/** The video's custom poster row, when its owner chose one. */
export function customPosterVariant(
  file: Pick<FileRecord, 'variants'>,
): FileVariantRecord | undefined {
  return file.variants.find(
    (variant) =>
      variant.type === 'poster' && variant.readyAt && variant.metadata?.fileOwned === true,
  );
}

/**
 * The CDN revision of a custom poster and of every image size rendered from it
 * (they are committed with one ready time), or `undefined` for the automatic
 * poster, whose URLs carry no revision.
 */
export function customPosterRevision(file: Pick<FileRecord, 'variants'>): string | undefined {
  const poster = customPosterVariant(file);
  return poster?.readyAt ? new Date(poster.readyAt).toISOString() : undefined;
}

/** A caption track on the wire: its `url` only while the file is served publicly. */
export interface CaptionTrackWire extends CaptionTrack {
  url?: string;
}

/** The public CDN resolver URL of a rendition at its ready revision. */
function publicRenditionUrl(fileId: string, variant: string, revision: string): string {
  const query = new URLSearchParams({ variant, revision });
  return `${buildCdnUrl(encodeURIComponent(fileId))}?${query.toString()}`;
}

/** The file's caption tracks as the API reports them. */
export function captionTracksForWire(
  file: Pick<FileRecord, 'id' | 'variants' | 'visibility' | 'status'>,
): CaptionTrackWire[] {
  const served = isServedPublicly(file);
  return fileCaptionTracks(file).map((track) =>
    served
      ? {
          ...track,
          url: publicRenditionUrl(file.id, captionVariantType(track.lang), track.readyAt),
        }
      : track,
  );
}

/**
 * A custom poster as the API reports it: its CDN revision (also the revision
 * of every image size rendered from it) and, while the file is served
 * publicly, its URL. Empty for the automatic poster.
 */
export function customPosterForWire(
  file: Pick<FileRecord, 'id' | 'variants' | 'visibility' | 'status'>,
): { posterRevision?: string; posterUrl?: string } {
  const posterRevision = customPosterRevision(file);
  if (!posterRevision) return {};
  return isServedPublicly(file)
    ? { posterRevision, posterUrl: publicRenditionUrl(file.id, 'poster', posterRevision) }
    : { posterRevision };
}

/**
 * The additive video fields of `POST /assets/service/by-ids`: each present only
 * when there is something to say, so a file without captions or a custom
 * poster keeps exactly its previous shape.
 */
export function videoExtrasForWire(
  file: Pick<FileRecord, 'id' | 'mime' | 'metadata' | 'variants' | 'visibility' | 'status'>,
): {
  captions?: CaptionTrackWire[];
  audioTracks?: AudioTrackWire[];
  posterRevision?: string;
  posterUrl?: string;
} {
  if (!file.mime.startsWith('video/')) return {};
  const captions = captionTracksForWire(file);
  const audioTracks = audioTracksForWire(file);
  return {
    ...(captions.length > 0 ? { captions } : {}),
    ...(audioTracks.length > 0 ? { audioTracks } : {}),
    ...customPosterForWire(file),
  };
}
