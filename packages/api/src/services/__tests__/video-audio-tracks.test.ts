/**
 * A video with several audio tracks (ADR 0075): real ffmpeg, a real Postgres,
 * a bucket that is a map.
 *
 * Two layouts, chosen by the source, and the first must stay what it was:
 *
 *   one audio stream   audio muxed into every video rendition, the master of
 *                      bare `#EXT-X-STREAM-INF` entries, no new variant type.
 *   several            video-only renditions, an AAC rendition per stream
 *                      (`hls_audio_<index>`), a master that lists them.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema';
import { findFileById, insertFile } from '../fileRepository';
import type { S3Service } from '../s3Service';
import { VariantService } from '../variantService';
import { hasCurrentVideoRenditions, VIDEO_RENDITION_PROFILE } from '../video-renditions';
import { videoExtrasForWire } from '../videoCaptions';

jest.mock('../cdnInvalidation', () => ({
  getCdnInvalidationQueue: () => ({ enqueuePath: () => {} }),
}));

jest.setTimeout(180_000);

const SECONDS = 12;
let directory: string;
let sources: { single: string; silent: string; multi: string; defaultSecond: string };
/** The source the next generation downloads. */
let current: string;

/** ffmpeg arguments for a 720p test video with the given audio streams. */
function make(
  output: string,
  audio: Array<{
    hz: number;
    language?: string;
    label?: string;
    default?: boolean;
    seconds?: number;
    channels?: number;
  }>,
) {
  const inputs = audio.flatMap((track) => [
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${track.hz}:sample_rate=44100:duration=${track.seconds ?? SECONDS}`,
  ]);
  const maps = audio.flatMap((_track, index) => ['-map', `${index + 1}:a`]);
  const tags = audio.flatMap((track, index) => [
    ...(track.language ? [`-metadata:s:a:${index}`, `language=${track.language}`] : []),
    ...(track.label ? [`-metadata:s:a:${index}`, `handler_name=${track.label}`] : []),
    `-ac:a:${index}`,
    String(track.channels ?? 2),
    `-disposition:a:${index}`,
    track.default ? 'default' : '0',
  ]);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=1280x720:rate=5:duration=${SECONDS}`,
    ...inputs,
    '-map',
    '0:v',
    ...maps,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    ...tags,
    '-y',
    output,
  ]);
}

beforeAll(async () => {
  await connectPostgres();
  directory = await mkdtemp(path.join(tmpdir(), 'oxy-audio-tracks-'));
  sources = {
    single: path.join(directory, 'single.mp4'),
    silent: path.join(directory, 'silent.mp4'),
    multi: path.join(directory, 'multi.mp4'),
    defaultSecond: path.join(directory, 'default-second.mp4'),
  };
  make(sources.single, [{ hz: 440, language: 'eng', label: 'English', default: true }]);
  make(sources.silent, []);
  // What the catalog seed muxes: the film's own sound first and default, the
  // dubs after it, two of one language, the extras shorter than the video.
  // The original keeps its 5.1 mix; the extras are stereo.
  const original = { hz: 440, language: 'eng', label: 'English', default: true, channels: 6 };
  make(sources.multi, [
    original,
    { hz: 880, language: 'spa', label: 'Español', seconds: SECONDS - 1 },
    { hz: 1320, language: 'eng', label: 'English (audio description)' },
  ]);
  make(sources.defaultSecond, [
    { hz: 440, language: 'eng', label: 'English' },
    { hz: 880, language: 'spa', label: 'Español', default: true },
  ]);
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
  await closePostgres();
});

async function video(): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const sha256 = randomBytes(32).toString('hex');
  const file = await insertFile({
    sha256,
    mime: 'video/mp4',
    ext: 'mp4',
    size: 1_000,
    status: 'active',
    visibility: 'public',
    storageKey: `public/content/${sha256}`,
    ownerUserId: owner.id,
  });
  return file.id;
}

function bucket(onUpload: (key: string) => Promise<void> | void = () => {}) {
  const objects = new Map<string, Buffer>();
  const store = {
    downloadFile: async (_key: string, destination: string) => {
      await copyFile(current, destination);
    },
    uploadFile: async (key: string, file: string) => {
      await onUpload(key);
      objects.set(key, await readFile(file));
    },
    uploadBuffer: async (key: string, data: Buffer) => {
      await onUpload(key);
      objects.set(key, data);
    },
    fileExists: async (key: string) => objects.has(key),
    deleteFile: async (key: string) => {
      objects.delete(key);
    },
  } as unknown as S3Service;
  return { objects, store };
}

const directoryOf = (key: string) => key.slice(0, key.lastIndexOf('/') + 1);

/** What ffprobe says of a stored object. */
async function probe(objects: Map<string, Buffer>, key: string) {
  const file = path.join(directory, `probe-${randomBytes(6).toString('hex')}${path.extname(key)}`);
  await writeFile(file, objects.get(key) ?? Buffer.alloc(0));
  try {
    const out = execFileSync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      file,
    ]).toString();
    return JSON.parse(out) as {
      streams: Array<{
        codec_type: string;
        codec_name: string;
        channels?: number;
        sample_rate?: string;
        start_time?: string;
      }>;
      format: { duration?: string };
    };
  } finally {
    await rm(file, { force: true });
  }
}

/** A rendition playlist's segment URIs and total duration. */
function listing(playlist: string) {
  const uris = playlist.split('\n').filter((line) => line && !line.startsWith('#'));
  const total = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  );
  return { uris, total };
}

async function generate(source: string, onUpload?: (key: string) => Promise<void> | void) {
  current = source;
  const id = await video();
  const { objects, store } = bucket(onUpload);
  await new VariantService(store).generateVariants(id);
  const file = await findFileById(id);
  if (!file) throw new Error('file vanished');
  const master = file.variants.find((variant) => variant.type === 'hls_master' && variant.readyAt);
  if (!master) throw new Error('no master');
  return { id, file, objects, master, masterText: String(objects.get(master.key)) };
}

describe('a source with one audio stream', () => {
  it('keeps today’s ladder: muxed audio, the same variants, the same master', async () => {
    const { file, objects, master, masterText } = await generate(sources.single);

    expect(file.variants.map((variant) => variant.type).sort()).toEqual([
      '360p',
      '720p',
      'hls_360p',
      'hls_720p',
      'hls_master',
      'poster',
    ]);
    expect(masterText).toMatch(
      new RegExp(
        '^#EXTM3U\\n#EXT-X-VERSION:3\\n\\n' +
          '#EXT-X-STREAM-INF:BANDWIDTH=\\d+,RESOLUTION=\\d+x\\d+\\nhls_360p\\.m3u8\\n\\n' +
          '#EXT-X-STREAM-INF:BANDWIDTH=\\d+,RESOLUTION=\\d+x\\d+\\nhls_720p\\.m3u8\\n\\n$',
      ),
    );
    expect(masterText).not.toMatch(/EXT-X-MEDIA|AUDIO=|CODECS=/);
    expect(master.metadata).toEqual({
      format: 'hls',
      variantCount: 2,
      encodingProfile: VIDEO_RENDITION_PROFILE,
    });
    for (const variant of file.variants.filter((entry) => /^hls_\d+p$/.test(entry.type))) {
      expect(Object.keys(variant.metadata ?? {}).sort()).toEqual([
        'bandwidth',
        'bitrate',
        'encodingProfile',
        'format',
        'segments',
      ]);
    }

    // The audio rides in the video's own segments.
    const rendition = file.variants.find((variant) => variant.type === 'hls_360p');
    const first = listing(String(objects.get(rendition?.key ?? ''))).uris[0];
    const streams = (await probe(objects, directoryOf(rendition?.key ?? '') + first)).streams;
    expect(streams.map((stream) => stream.codec_type).sort()).toEqual(['audio', 'video']);
    expect(hasCurrentVideoRenditions(file)).toBe(true);
  });

  it('records the stream as the one track, which is not a rendition of its own', async () => {
    const { file } = await generate(sources.single);
    expect(file.metadata?.video).toMatchObject({
      audioCodec: 'aac',
      audioTracks: [{ index: 0, language: 'en', title: 'English', default: true, channels: 2 }],
    });
    expect(videoExtrasForWire(file).audioTracks).toEqual([
      { index: 0, language: 'en', label: 'English', default: true, inMaster: false },
    ]);
  });

  it('records no track for a silent source', async () => {
    const { file, masterText } = await generate(sources.silent);
    expect(file.metadata?.video).not.toHaveProperty('audioTracks');
    expect(videoExtrasForWire(file).audioTracks).toBeUndefined();
    expect(masterText).not.toContain('EXT-X-MEDIA');
  });
});

describe('a source with several audio streams', () => {
  it('lists each stream in the master as an audio rendition, and every video rendition with its group', async () => {
    const { file, masterText } = await generate(sources.multi);

    expect(file.variants.map((variant) => variant.type).sort()).toEqual([
      '360p',
      '720p',
      'hls_360p',
      'hls_720p',
      'hls_audio_0',
      'hls_audio_1',
      'hls_audio_2',
      'hls_master',
      'poster',
    ]);
    const lines = masterText.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-INDEPENDENT-SEGMENTS',
    ]);

    const media = lines.filter((line) => line.startsWith('#EXT-X-MEDIA:'));
    expect(media).toEqual([
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_0.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Español",LANGUAGE="es",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_1.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English (audio description)",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_2.m3u8"',
    ]);

    const inf = lines.filter((line) => line.startsWith('#EXT-X-STREAM-INF:'));
    expect(inf).toHaveLength(2);
    for (const line of inf) {
      expect(line).toMatch(
        /^#EXT-X-STREAM-INF:BANDWIDTH=\d+,AVERAGE-BANDWIDTH=\d+,CODECS="avc1\.[0-9a-f]{6},mp4a\.40\.2",RESOLUTION=\d+x\d+,FRAME-RATE=5\.000,AUDIO="audio"$/,
      );
    }
    expect(lines).toContain('hls_360p.m3u8');
    expect(lines).toContain('hls_720p.m3u8');
  });

  it('marks the master as made with audio tracks, and keeps the rest of its shape', async () => {
    const { master } = await generate(sources.multi);
    expect(master.metadata).toEqual({
      format: 'hls',
      variantCount: 2,
      encodingProfile: VIDEO_RENDITION_PROFILE,
      audioTracks: 3,
    });
  });

  it('carries no audio in a video rendition and no video in an audio rendition', async () => {
    const { file, objects } = await generate(sources.multi);
    const segmentOf = (type: string) => {
      const variant = file.variants.find((entry) => entry.type === type);
      const uri = listing(String(objects.get(variant?.key ?? ''))).uris[0];
      return directoryOf(variant?.key ?? '') + uri;
    };

    const videoStreams = (await probe(objects, segmentOf('hls_360p'))).streams;
    expect(videoStreams.map((stream) => stream.codec_type)).toEqual(['video']);
    for (const type of ['hls_audio_0', 'hls_audio_1', 'hls_audio_2']) {
      const streams = (await probe(objects, segmentOf(type))).streams;
      expect(streams).toHaveLength(1);
      expect(streams[0]).toMatchObject({ codec_type: 'audio', codec_name: 'aac', channels: 2 });
      expect(Number(streams[0].sample_rate)).toBe(48_000);
    }
  });

  it('cuts every audio rendition where the video renditions are cut, over the video’s whole length', async () => {
    const { file, objects } = await generate(sources.multi);
    const playlist = (type: string) =>
      listing(String(objects.get(file.variants.find((entry) => entry.type === type)?.key ?? '')));
    const video = playlist('hls_360p');
    expect(video.uris).toHaveLength(SECONDS / 2);
    for (const type of ['hls_audio_0', 'hls_audio_1', 'hls_audio_2']) {
      const audio = playlist(type);
      expect(Math.abs(audio.uris.length - video.uris.length)).toBeLessThanOrEqual(1);
      // The Spanish dub is a second short of the video: it is padded to the video's length.
      expect(Math.abs(audio.total - video.total)).toBeLessThan(0.3);
    }
  });

  it('starts every audio rendition at the instant the video renditions start', async () => {
    const { file, objects } = await generate(sources.multi);
    const firstSegment = async (type: string) => {
      const variant = file.variants.find((entry) => entry.type === type);
      const uri = listing(String(objects.get(variant?.key ?? ''))).uris[0];
      const { streams } = await probe(objects, directoryOf(variant?.key ?? '') + uri);
      return Number(streams[0].start_time);
    };
    const video = await firstSegment('hls_360p');
    for (const type of ['hls_audio_0', 'hls_audio_1', 'hls_audio_2']) {
      // Within one AAC frame (21 ms): lip-sync is noticed from about 45 ms.
      expect(Math.abs((await firstSegment(type)) - video)).toBeLessThan(0.03);
    }
  });

  it('stores every playlist and segment the master leads to', async () => {
    const { master, masterText, objects } = await generate(sources.multi);
    const dir = directoryOf(master.key);
    const names = [
      ...[...masterText.matchAll(/URI="([^"]+)"/g)].map((match) => match[1]),
      ...masterText.split('\n').filter((line) => line && !line.startsWith('#')),
    ];
    expect(names).toHaveLength(5);
    for (const name of names) {
      expect(objects.has(dir + name)).toBe(true);
      const { uris } = listing(String(objects.get(dir + name)));
      expect(uris.length).toBeGreaterThan(0);
      for (const uri of uris) expect(objects.has(dir + uri)).toBe(true);
    }
  });

  it('records the tracks of the source, by stream index, and reports them to the API', async () => {
    const { file } = await generate(sources.multi);
    expect(file.metadata?.video).toMatchObject({
      audioTracks: [
        { index: 0, language: 'en', title: 'English', default: true },
        { index: 1, language: 'es', title: 'Español', default: false },
        { index: 2, language: 'en', title: 'English (audio description)', default: false },
      ],
    });
    expect(videoExtrasForWire(file).audioTracks).toEqual([
      { index: 0, language: 'en', label: 'English', default: true, inMaster: true },
      { index: 1, language: 'es', label: 'Español', default: false, inMaster: true },
      {
        index: 2,
        language: 'en',
        label: 'English (audio description)',
        default: false,
        inMaster: true,
      },
    ]);
  });

  it('starts the progressive renditions, and the player, on the default track', async () => {
    const { file, objects, masterText } = await generate(sources.defaultSecond);
    expect(masterText).toMatch(/NAME="English",LANGUAGE="en",DEFAULT=NO/);
    expect(masterText).toMatch(/NAME="Español",LANGUAGE="es",DEFAULT=YES/);
    expect(masterText.match(/DEFAULT=YES/g)).toHaveLength(1);

    // The progressive MP4 holds ONE audio stream: the default one (880 Hz).
    const mp4 = file.variants.find((variant) => variant.type === '360p');
    const streams = (await probe(objects, mp4?.key ?? '')).streams;
    expect(streams.filter((stream) => stream.codec_type === 'audio')).toHaveLength(1);
    expect(videoExtrasForWire(file).audioTracks?.map((track) => track.default)).toEqual([
      false,
      true,
    ]);
  });

  it('can be played from the first rung: the first published master already offers every track', async () => {
    let early: string | undefined;
    const { objects, store } = bucket();
    current = sources.multi;
    const id = await video();
    const spy = bucket(async (key) => {
      if (key.includes('/segment_720p_') && early === undefined) {
        const file = await findFileById(id);
        const partial = file?.variants.find((variant) => variant.type === 'hls_master');
        early = String(spy.objects.get(partial?.key ?? ''));
      }
    });
    void objects;
    void store;
    await new VariantService(spy.store).generateVariants(id);

    expect(early).toBeDefined();
    expect(early?.match(/#EXT-X-MEDIA:/g)).toHaveLength(3);
    expect(early?.match(/#EXT-X-STREAM-INF:/g)).toHaveLength(1);
    expect(early).toContain('hls_360p.m3u8');
    expect(early).not.toContain('hls_720p');
  });

  it('resumes after a failed rung without encoding the audio tracks again', async () => {
    current = sources.multi;
    const id = await video();
    let failing = true;
    const uploaded: string[] = [];
    const { objects, store } = bucket((key) => {
      uploaded.push(key);
      if (failing && key.includes('/segment_720p_')) throw new Error('storage unavailable');
    });
    const service = new VariantService(store);
    await expect(service.generateVariants(id)).rejects.toThrow('storage unavailable');

    failing = false;
    uploaded.length = 0;
    await service.generateVariants(id);

    const file = await findFileById(id);
    expect(file && hasCurrentVideoRenditions(file)).toBe(true);
    expect(
      uploaded.filter((key) => key.includes('hls_audio_') || key.includes('segment_hls_audio_')),
    ).toEqual([]);
    expect(file?.variants.map((variant) => variant.type).sort()).toEqual([
      '360p',
      '720p',
      'hls_360p',
      'hls_720p',
      'hls_audio_0',
      'hls_audio_1',
      'hls_audio_2',
      'hls_master',
      'poster',
    ]);
    const master = file?.variants.find((variant) => variant.type === 'hls_master');
    expect(String(objects.get(master?.key ?? '')).match(/#EXT-X-MEDIA:/g)).toHaveLength(3);
  });
});
