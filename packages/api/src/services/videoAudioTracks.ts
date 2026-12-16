/**
 * A video's audio tracks (ADR 0075): what a probe records of every audio
 * stream, which of them the ladder packages as HLS alternative renditions, and
 * the master playlist that lists them (RFC 8216 §4.3.4.1, Apple's HLS
 * authoring specification).
 *
 * ## Two layouts, chosen by the source
 *
 *   one audio stream   today's ladder, unchanged: audio muxed into every video
 *                      rendition, a master of bare `#EXT-X-STREAM-INF` entries.
 *   two or more        video-only renditions, one AAC-LC audio rendition per
 *                      stream (`hls_audio_<index>`) and a master with an
 *                      `#EXT-X-MEDIA:TYPE=AUDIO` entry per track.
 *
 * A source with one audio stream, or none, never takes the second path, so
 * nothing already transcoded, played or cached changes shape.
 *
 * Everything here is pure; the encoding is `VariantService`'s.
 */

import type { FileRecord } from '../types/file.types';
import { AUDIO_HLS_CODECS, AUDIO_RUNGS, type AudioRung } from './audioRenditions';

/** The `GROUP-ID` every audio rendition of a master belongs to. */
export const AUDIO_GROUP_ID = 'audio';

const trackRung = AUDIO_RUNGS.find((rung) => rung.type === 'hls_a128');
if (!trackRung) throw new Error('The audio ladder has no 128 kb/s rung');
/**
 * The one rung an audio track is encoded at: the audio ladder's 128 kb/s AAC-LC,
 * stereo at most (a film's dub is speech and score; a surround mix is folded down).
 */
export const AUDIO_TRACK_RUNG: AudioRung = trackRung;

/** The variant type of the audio rendition of the source's `index`-th audio stream. */
export function audioTrackVariantType(index: number): string {
  return `hls_audio_${index}`;
}

const AUDIO_TRACK_TYPE = /^hls_audio_(\d+)$/;

/**
 * Whether a variant type is one of a video's audio-track renditions. These are
 * language choices, not quality rungs: a play session limited to some rungs
 * keeps every audio track (`hlsStreamServing.readyRenditions`).
 */
export function isAudioTrackVariantType(type: string): boolean {
  return AUDIO_TRACK_TYPE.test(type);
}

/** The audio stream index an audio-track variant type names, or `undefined`. */
export function audioTrackIndexOf(type: string): number | undefined {
  const match = AUDIO_TRACK_TYPE.exec(type);
  return match ? Number(match[1]) : undefined;
}

/** What ffprobe says of one stream, as far as audio tracks read it. */
export interface ProbedStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  tags?: Record<string, string | undefined>;
  disposition?: Record<string, number | undefined>;
}

/**
 * One audio stream of a probed video, as `files.metadata.video.audioTracks`
 * records it.
 */
export interface AudioTrackProbe {
  /**
   * The stream's position among the source's AUDIO streams, from 0: what
   * ffmpeg selects as `0:a:<index>`, and what names its rendition
   * (`hls_audio_<index>`).
   */
  index: number;
  /** The container's own stream index, from 0 across all stream kinds. */
  streamIndex?: number;
  /** BCP 47 language tag; absent when the source says nothing or says "undetermined". */
  language?: string;
  /** The display label its author chose: the stream's `title` tag, or an MP4's `handler_name`. */
  title?: string;
  /** Whether the stream carries the container's default disposition. */
  default: boolean;
  channels?: number;
  codec?: string;
}

/**
 * ISO 639-2 (terminologic and bibliographic codes) to the ISO 639-1 code BCP 47
 * prefers. A language with no two-letter code keeps its three-letter one,
 * which is a valid language subtag.
 */
const ISO_639_2_TO_1: Readonly<Record<string, string>> = {
  aar: 'aa',
  abk: 'ab',
  afr: 'af',
  aka: 'ak',
  alb: 'sq',
  amh: 'am',
  ara: 'ar',
  arg: 'an',
  arm: 'hy',
  asm: 'as',
  ava: 'av',
  ave: 'ae',
  aym: 'ay',
  aze: 'az',
  bak: 'ba',
  bam: 'bm',
  baq: 'eu',
  bel: 'be',
  ben: 'bn',
  bis: 'bi',
  bod: 'bo',
  bos: 'bs',
  bre: 'br',
  bul: 'bg',
  bur: 'my',
  cat: 'ca',
  ces: 'cs',
  cha: 'ch',
  che: 'ce',
  chi: 'zh',
  chu: 'cu',
  chv: 'cv',
  cor: 'kw',
  cos: 'co',
  cre: 'cr',
  cym: 'cy',
  cze: 'cs',
  dan: 'da',
  deu: 'de',
  div: 'dv',
  dut: 'nl',
  dzo: 'dz',
  ell: 'el',
  eng: 'en',
  epo: 'eo',
  est: 'et',
  eus: 'eu',
  ewe: 'ee',
  fao: 'fo',
  fas: 'fa',
  fij: 'fj',
  fin: 'fi',
  fra: 'fr',
  fre: 'fr',
  fry: 'fy',
  ful: 'ff',
  geo: 'ka',
  ger: 'de',
  gla: 'gd',
  gle: 'ga',
  glg: 'gl',
  glv: 'gv',
  gre: 'el',
  grn: 'gn',
  guj: 'gu',
  hat: 'ht',
  hau: 'ha',
  heb: 'he',
  her: 'hz',
  hin: 'hi',
  hmo: 'ho',
  hrv: 'hr',
  hun: 'hu',
  hye: 'hy',
  ibo: 'ig',
  ice: 'is',
  ido: 'io',
  iii: 'ii',
  iku: 'iu',
  ile: 'ie',
  ina: 'ia',
  ind: 'id',
  ipk: 'ik',
  isl: 'is',
  ita: 'it',
  jav: 'jv',
  jpn: 'ja',
  kal: 'kl',
  kan: 'kn',
  kas: 'ks',
  kat: 'ka',
  kau: 'kr',
  kaz: 'kk',
  khm: 'km',
  kik: 'ki',
  kin: 'rw',
  kir: 'ky',
  kom: 'kv',
  kon: 'kg',
  kor: 'ko',
  kua: 'kj',
  kur: 'ku',
  lao: 'lo',
  lat: 'la',
  lav: 'lv',
  lim: 'li',
  lin: 'ln',
  lit: 'lt',
  ltz: 'lb',
  lub: 'lu',
  lug: 'lg',
  mac: 'mk',
  mah: 'mh',
  mal: 'ml',
  mao: 'mi',
  mar: 'mr',
  may: 'ms',
  mkd: 'mk',
  mlg: 'mg',
  mlt: 'mt',
  mon: 'mn',
  mri: 'mi',
  msa: 'ms',
  mya: 'my',
  nau: 'na',
  nav: 'nv',
  nbl: 'nr',
  nde: 'nd',
  ndo: 'ng',
  nep: 'ne',
  nld: 'nl',
  nno: 'nn',
  nob: 'nb',
  nor: 'no',
  nya: 'ny',
  oci: 'oc',
  oji: 'oj',
  ori: 'or',
  orm: 'om',
  oss: 'os',
  pan: 'pa',
  per: 'fa',
  pli: 'pi',
  pol: 'pl',
  por: 'pt',
  pus: 'ps',
  que: 'qu',
  roh: 'rm',
  ron: 'ro',
  rum: 'ro',
  run: 'rn',
  rus: 'ru',
  sag: 'sg',
  san: 'sa',
  sin: 'si',
  slk: 'sk',
  slo: 'sk',
  slv: 'sl',
  sme: 'se',
  smo: 'sm',
  sna: 'sn',
  snd: 'sd',
  som: 'so',
  sot: 'st',
  spa: 'es',
  sqi: 'sq',
  srd: 'sc',
  srp: 'sr',
  ssw: 'ss',
  sun: 'su',
  swa: 'sw',
  swe: 'sv',
  tah: 'ty',
  tam: 'ta',
  tat: 'tt',
  tel: 'te',
  tgk: 'tg',
  tgl: 'tl',
  tha: 'th',
  tib: 'bo',
  tir: 'ti',
  ton: 'to',
  tsn: 'tn',
  tso: 'ts',
  tuk: 'tk',
  tur: 'tr',
  twi: 'tw',
  uig: 'ug',
  ukr: 'uk',
  urd: 'ur',
  uzb: 'uz',
  ven: 've',
  vie: 'vi',
  vol: 'vo',
  wel: 'cy',
  wln: 'wa',
  wol: 'wo',
  xho: 'xh',
  yid: 'yi',
  yor: 'yo',
  zha: 'za',
  zho: 'zh',
  zul: 'zu',
};

/** Codes that say "no language": undetermined, no linguistic content, uncoded, multiple. */
const NO_LANGUAGE: ReadonlySet<string> = new Set(['und', 'zxx', 'mis', 'mul']);

/**
 * A container's language tag as BCP 47: an ISO 639-2 code (what MP4 stores) as
 * its two-letter ISO 639-1 form where there is one (`eng` → `en`), an
 * extended tag (`pt-BR`, from an `elng` box or Matroska) in canonical case.
 * `undefined` for "undetermined" and for anything that is not a language tag.
 */
export function normalizeAudioLanguage(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim().replace(/_/g, '-').toLowerCase();
  if (value.length === 0) return undefined;
  const primary = value.split('-', 1)[0];
  if (NO_LANGUAGE.has(primary) || /^q[a-t][a-z]$/.test(primary)) return undefined;
  const subtags = value.split('-');
  if (/^[a-z]{3}$/.test(primary)) subtags[0] = ISO_639_2_TO_1[primary] ?? primary;
  try {
    return Intl.getCanonicalLocales(subtags.join('-'))[0];
  } catch {
    return undefined;
  }
}

/** The audio streams of an ffprobe `streams` array, in order, as tracks. */
export function parseAudioTracks(streams: readonly ProbedStream[] | undefined): AudioTrackProbe[] {
  const tracks: AudioTrackProbe[] = [];
  for (const stream of streams ?? []) {
    if (stream.codec_type !== 'audio') continue;
    const language = normalizeAudioLanguage(stream.tags?.language);
    const title = cleanText(stream.tags?.title) ?? handlerLabel(stream.tags?.handler_name);
    tracks.push({
      index: tracks.length,
      ...(typeof stream.index === 'number' ? { streamIndex: stream.index } : {}),
      ...(language ? { language } : {}),
      ...(title ? { title } : {}),
      default: stream.disposition?.default === 1,
      ...(typeof stream.channels === 'number' && stream.channels > 0
        ? { channels: stream.channels }
        : {}),
      ...(stream.codec_name ? { codec: stream.codec_name } : {}),
    });
  }
  return tracks;
}

/** The longest label a track gets: it is a menu entry. */
const LABEL_MAX_LENGTH = 64;

/** Control characters and the quote of an HLS quoted-string removed, whitespace collapsed. */
function cleanText(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u001f\u007f"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LABEL_MAX_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Handler names muxers write on every stream whatever it holds (`SoundHandler`,
 * `Core Media Audio`, `ISO Media file produced by …`): not a label anyone chose.
 */
const GENERIC_HANDLER = /handler$|^core media audio$|^iso media|^(apple )?sound media/i;

/**
 * An MP4 has no per-stream `title`: the muxer keeps a stream's display label
 * in its `handler_name`. It is the label unless it is only a muxer's default.
 */
function handlerLabel(handlerName: string | undefined): string | undefined {
  const label = cleanText(handlerName);
  return label && !GENERIC_HANDLER.test(label) ? label : undefined;
}

/**
 * Whether the ladder packages the audio as separate renditions: two or more
 * streams. One stream (or none) keeps the muxed ladder.
 */
export function packagesSeparateAudio(tracks: readonly AudioTrackProbe[]): boolean {
  return tracks.length >= 2;
}

/**
 * The track a player starts with: the first stream flagged default, else the
 * first. Also the one the progressive MP4 renditions carry.
 */
export function defaultAudioTrack(tracks: readonly AudioTrackProbe[]): AudioTrackProbe | undefined {
  return tracks.find((track) => track.default) ?? tracks[0];
}

/** The display name of a language in English, or `undefined` when ICU does not know it. */
function languageName(language: string): string | undefined {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(language);
    return name && name !== language ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A track's display label: its `title` tag, else its language's name, else
 * `Audio <n>`. Unique across `tracks` (an `EXT-X-MEDIA` `NAME` must be unique
 * within its group, RFC 8216 §4.3.4.1.1): a repeat gets its position.
 */
export function audioTrackLabels(tracks: readonly AudioTrackProbe[]): string[] {
  const labels = tracks.map(
    (track) =>
      cleanText(track.title) ??
      (track.language ? languageName(track.language) : undefined) ??
      `Audio ${track.index + 1}`,
  );
  const seen = new Set<string>();
  return labels.map((label, position) => {
    let unique = label;
    if (seen.has(unique.toLowerCase())) unique = `${label} (${position + 1})`;
    while (seen.has(unique.toLowerCase())) unique = `${unique}_`;
    seen.add(unique.toLowerCase());
    return unique;
  });
}

const H264_PROFILES: Readonly<Record<string, number>> = {
  baseline: 0x42_00,
  'constrained baseline': 0x42_e0,
  main: 0x4d_40,
  extended: 0x58_00,
  high: 0x64_00,
};

/**
 * The `CODECS` entry of an H.264 stream (RFC 6381): `avc1.` and the profile
 * indication, constraint flags and level indication in hex, from ffprobe's
 * profile name and numeric level (`High`, `31` → `avc1.64001f`). Throws on a
 * profile the 8-bit 4:2:0 encode never produces: a wrong string makes a
 * player refuse a rendition it could play.
 */
export function avcCodecString(profile: string | undefined, level: number | undefined): string {
  const code = profile ? H264_PROFILES[profile.trim().toLowerCase()] : undefined;
  if (code === undefined || !Number.isInteger(level) || (level as number) <= 0) {
    throw new Error(`Cannot name the H.264 stream's codec (profile ${profile}, level ${level})`);
  }
  const hex = (value: number, width: number) => value.toString(16).padStart(width, '0');
  return `avc1.${hex(code, 4)}${hex(level as number, 2)}`;
}

/** What a master needs of one audio-track rendition. */
export interface MasterAudioTrack {
  /** The playlist's key, whose basename is the URI (a sibling of the master). */
  playlistKey: string;
  track: AudioTrackProbe;
  label: string;
  /** Peak and average bits per second of the rendition. */
  bandwidth: number;
  averageBandwidth: number;
  channels: number;
}

/** What a master needs of one video rendition. */
export interface MasterVideoRung {
  playlistKey: string;
  width: number;
  height: number;
  fps?: number;
  /** The video stream's `CODECS` entry (`avc1.…`). */
  videoCodec: string;
  bandwidth: number;
  averageBandwidth: number;
}

function basename(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1);
}

/**
 * The master playlist of a ladder with separate audio: an
 * `#EXT-X-MEDIA:TYPE=AUDIO` entry per track, then each video rendition with
 * `AUDIO="audio"` and the codecs of both its video and the group's audio.
 *
 * Exactly one track is `DEFAULT=YES` (and, as RFC 8216 requires, `AUTOSELECT`);
 * the rest are `AUTOSELECT=YES` so a player can start in the listener's
 * language. A stream's `BANDWIDTH` counts its audio: the highest-bitrate track
 * is what the bound has to hold. URIs are basenames, siblings of the master
 * (RFC 8216 §4.3.4.2).
 */
export function multiAudioMasterPlaylist(
  rungs: readonly MasterVideoRung[],
  audio: readonly MasterAudioTrack[],
): string {
  const defaultIndex = defaultAudioTrack(audio.map((entry) => entry.track))?.index;
  let playlist = '#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-INDEPENDENT-SEGMENTS\n\n';
  for (const entry of audio) {
    const attributes = [
      'TYPE=AUDIO',
      `GROUP-ID="${AUDIO_GROUP_ID}"`,
      `NAME="${entry.label}"`,
      ...(entry.track.language ? [`LANGUAGE="${entry.track.language}"`] : []),
      `DEFAULT=${entry.track.index === defaultIndex ? 'YES' : 'NO'}`,
      'AUTOSELECT=YES',
      `CHANNELS="${entry.channels}"`,
      `URI="${basename(entry.playlistKey)}"`,
    ];
    playlist += `#EXT-X-MEDIA:${attributes.join(',')}\n`;
  }
  const audioBandwidth = Math.max(...audio.map((entry) => entry.bandwidth));
  const audioAverage = Math.max(...audio.map((entry) => entry.averageBandwidth));
  playlist += '\n';
  for (const rung of rungs) {
    const attributes = [
      `BANDWIDTH=${rung.bandwidth + audioBandwidth}`,
      `AVERAGE-BANDWIDTH=${rung.averageBandwidth + audioAverage}`,
      `CODECS="${rung.videoCodec},${AUDIO_HLS_CODECS}"`,
      `RESOLUTION=${rung.width}x${rung.height}`,
      ...(rung.fps && Number.isFinite(rung.fps) ? [`FRAME-RATE=${rung.fps.toFixed(3)}`] : []),
      `AUDIO="${AUDIO_GROUP_ID}"`,
    ];
    playlist += `#EXT-X-STREAM-INF:${attributes.join(',')}\n${basename(rung.playlistKey)}\n\n`;
  }
  return playlist;
}

/** One audio track as the service API reports it. */
export interface AudioTrackWire {
  /** Position among the source's audio streams, from 0. */
  index: number;
  /** BCP 47 tag, or `null` when the source does not say. */
  language: string | null;
  /** Display label: the stream's title, else its language's name. */
  label: string;
  /** The track a player starts with; exactly one is `true`. */
  default: boolean;
  /**
   * Whether the HLS master lists this track as an `EXT-X-MEDIA` rendition
   * (`hls_audio_<index>` is ready). False for a single-track video, whose
   * audio is muxed into its renditions, and for a ladder made before a video
   * with several tracks was packaged this way.
   */
  inMaster: boolean;
}

/**
 * A probed video's audio tracks for the wire; empty for a file that is not a
 * video, was not probed, or has no audio.
 */
export function audioTracksForWire(
  file: Pick<FileRecord, 'mime' | 'metadata' | 'variants'>,
): AudioTrackWire[] {
  if (!file.mime.startsWith('video/')) return [];
  const recorded = (file.metadata?.video as { audioTracks?: unknown } | undefined)?.audioTracks;
  if (!Array.isArray(recorded)) return [];
  const tracks = recorded.filter(isRecordedTrack);
  if (tracks.length === 0) return [];
  const defaultIndex = defaultAudioTrack(tracks)?.index;
  const labels = audioTrackLabels(tracks);
  const ready = new Set(
    file.variants.filter((variant) => variant.readyAt).map((variant) => variant.type),
  );
  return tracks.map((track, position) => ({
    index: track.index,
    language: track.language ?? null,
    label: labels[position],
    default: track.index === defaultIndex,
    inMaster: ready.has(audioTrackVariantType(track.index)),
  }));
}

function isRecordedTrack(value: unknown): value is AudioTrackProbe {
  if (!value || typeof value !== 'object') return false;
  const { index, default: isDefault } = value as Record<string, unknown>;
  return (
    typeof index === 'number' &&
    Number.isInteger(index) &&
    index >= 0 &&
    typeof isDefault === 'boolean'
  );
}
