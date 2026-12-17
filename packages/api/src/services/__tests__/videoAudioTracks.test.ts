/**
 * A video's audio tracks (ADR 0075), below the encoder: what a probe makes of
 * its streams, the BCP 47 language, the master playlist that lists the tracks
 * and the wire shape Mention reads.
 */

import type { FileRecord, FileVariantRecord } from '../../types/file.types';
import {
  audioTrackIndexOf,
  audioTrackLabels,
  audioTracksForWire,
  audioTrackVariantType,
  avcCodecString,
  defaultAudioTrack,
  isAudioTrackVariantType,
  multiAudioMasterPlaylist,
  normalizeAudioLanguage,
  packagesSeparateAudio,
  parseAudioTracks,
  type AudioTrackProbe,
} from '../videoAudioTracks';

describe('normalizeAudioLanguage', () => {
  it.each([
    ['eng', 'en'],
    ['spa', 'es'],
    ['fra', 'fr'],
    ['fre', 'fr'],
    ['deu', 'de'],
    ['ger', 'de'],
    ['zho', 'zh'],
    ['chi', 'zh'],
    ['jpn', 'ja'],
    ['cat', 'ca'],
    ['por', 'pt'],
  ])('maps the ISO 639-2 code %s to %s', (raw, expected) => {
    expect(normalizeAudioLanguage(raw)).toBe(expected);
  });

  it('keeps the three-letter code of a language that has no two-letter one', () => {
    expect(normalizeAudioLanguage('fil')).toBe('fil');
    expect(normalizeAudioLanguage('ast')).toBe('ast');
  });

  it('puts an extended tag in canonical case and accepts an underscore', () => {
    expect(normalizeAudioLanguage('pt-br')).toBe('pt-BR');
    expect(normalizeAudioLanguage('zh_hant')).toBe('zh-Hant');
    expect(normalizeAudioLanguage('EN')).toBe('en');
    expect(normalizeAudioLanguage('eng-US')).toBe('en-US');
  });

  it('says nothing for "undetermined", private use and what is not a tag', () => {
    for (const raw of [
      'und',
      'zxx',
      'mul',
      'mis',
      'qaa',
      '',
      '  ',
      undefined,
      null,
      'not a language',
      '!!',
    ]) {
      expect(normalizeAudioLanguage(raw)).toBeUndefined();
    }
  });
});

describe('parseAudioTracks', () => {
  const streams = [
    { index: 0, codec_type: 'video', codec_name: 'h264' },
    {
      index: 1,
      codec_type: 'audio',
      codec_name: 'aac',
      channels: 6,
      tags: { language: 'eng', title: 'English 5.1' },
      disposition: { default: 1 },
    },
    {
      index: 2,
      codec_type: 'audio',
      codec_name: 'aac',
      channels: 2,
      tags: { language: 'spa', title: 'Español' },
      disposition: { default: 0 },
    },
    { index: 3, codec_type: 'subtitle' },
    { index: 4, codec_type: 'audio', codec_name: 'ac3', tags: { language: 'und' } },
  ];

  it('lists every audio stream with its position among the audio streams', () => {
    expect(parseAudioTracks(streams)).toEqual([
      {
        index: 0,
        streamIndex: 1,
        language: 'en',
        title: 'English 5.1',
        default: true,
        channels: 6,
        codec: 'aac',
      },
      {
        index: 1,
        streamIndex: 2,
        language: 'es',
        title: 'Español',
        default: false,
        channels: 2,
        codec: 'aac',
      },
      { index: 2, streamIndex: 4, default: false, codec: 'ac3' },
    ]);
  });

  it('reads an MP4 stream’s label from its handler name, where the muxer keeps it', () => {
    const tracks = parseAudioTracks([
      {
        codec_type: 'audio',
        tags: { language: 'eng', handler_name: 'English (audio description)' },
      },
      {
        codec_type: 'audio',
        tags: { language: 'eng', handler_name: 'Español', title: 'Castellano' },
      },
      { codec_type: 'audio', tags: { language: 'spa', handler_name: 'SoundHandler' } },
      { codec_type: 'audio', tags: { handler_name: 'ISO Media file produced by Google Inc.' } },
    ]);
    // A title wins, and a muxer's own default is not a label.
    expect(tracks.map((track) => track.title)).toEqual([
      'English (audio description)',
      'Castellano',
      undefined,
      undefined,
    ]);
    // Two tracks of one language stay two tracks, told apart by index and label.
    expect(tracks.slice(0, 2).map((track) => [track.index, track.language])).toEqual([
      [0, 'en'],
      [1, 'en'],
    ]);
  });

  it('is empty for a silent source and for no streams at all', () => {
    expect(parseAudioTracks([{ codec_type: 'video' }])).toEqual([]);
    expect(parseAudioTracks(undefined)).toEqual([]);
  });

  it('cleans a title: no quote, control character or runaway length', () => {
    const [track] = parseAudioTracks([
      { codec_type: 'audio', tags: { title: `  "Dub"\n\tof  the   film ${'x'.repeat(200)}` } },
    ]);
    expect(track.title).not.toMatch(/["\n\t]/);
    expect(track.title?.startsWith('Dub of the film')).toBe(true);
    expect(track.title?.length).toBeLessThanOrEqual(64);
  });
});

describe('the layout is chosen by the number of audio streams', () => {
  const track = (index: number): AudioTrackProbe => ({ index, default: false });

  it('packages separate audio from two streams, never for one or none', () => {
    expect(packagesSeparateAudio([])).toBe(false);
    expect(packagesSeparateAudio([track(0)])).toBe(false);
    expect(packagesSeparateAudio([track(0), track(1)])).toBe(true);
  });

  it('starts at the stream flagged default, else the first', () => {
    expect(defaultAudioTrack([track(0), { ...track(1), default: true }])?.index).toBe(1);
    expect(defaultAudioTrack([track(0), track(1)])?.index).toBe(0);
    expect(defaultAudioTrack([])).toBeUndefined();
  });

  it('names a track rendition by its audio stream index', () => {
    expect(audioTrackVariantType(2)).toBe('hls_audio_2');
    expect(isAudioTrackVariantType('hls_audio_2')).toBe(true);
    expect(audioTrackIndexOf('hls_audio_12')).toBe(12);
    for (const type of ['hls_a64', 'hls_720p', 'hls_master', 'hls_audio_', 'hls_audio_x', '720p']) {
      expect(isAudioTrackVariantType(type)).toBe(false);
      expect(audioTrackIndexOf(type)).toBeUndefined();
    }
  });
});

describe('audioTrackLabels', () => {
  it('prefers the title, then the language name, then the position', () => {
    expect(
      audioTrackLabels([
        { index: 0, default: true, language: 'en', title: 'Original' },
        { index: 1, default: false, language: 'es' },
        { index: 2, default: false },
      ]),
    ).toEqual(['Original', 'Spanish', 'Audio 3']);
  });

  it('keeps every label unique, as an EXT-X-MEDIA NAME must be within its group', () => {
    const labels = audioTrackLabels([
      { index: 0, default: true, title: 'English' },
      { index: 1, default: false, title: 'english' },
      { index: 2, default: false, language: 'en' },
    ]);
    expect(new Set(labels.map((label) => label.toLowerCase())).size).toBe(3);
    expect(labels[0]).toBe('English');
  });
});

describe('avcCodecString', () => {
  it.each([
    ['High', 31, 'avc1.64001f'],
    ['High', 40, 'avc1.640028'],
    ['Main', 30, 'avc1.4d401e'],
    ['Constrained Baseline', 30, 'avc1.42e01e'],
    ['Baseline', 21, 'avc1.420015'],
  ])('names a %s stream at level %i as %s', (profile, level, expected) => {
    expect(avcCodecString(profile, level)).toBe(expected);
  });

  it('refuses a stream it cannot name rather than guess', () => {
    expect(() => avcCodecString('High 4:4:4 Predictive', 40)).toThrow('codec');
    expect(() => avcCodecString('High', undefined)).toThrow('codec');
    expect(() => avcCodecString(undefined, 31)).toThrow('codec');
  });
});

describe('multiAudioMasterPlaylist', () => {
  const tracks: AudioTrackProbe[] = [
    { index: 0, language: 'en', default: false },
    { index: 1, language: 'es', default: true },
    { index: 2, default: false },
  ];
  const labels = ['English', 'Español', 'Audio 3'];
  const audio = tracks.map((track, position) => ({
    playlistKey: `variants/2026/12/ab/${'a'.repeat(64)}/video-v2/x/hls_audio_${track.index}.m3u8`,
    track,
    label: labels[position],
    bandwidth: 140_000 + position * 1000,
    averageBandwidth: 130_000 + position * 1000,
    channels: 2,
  }));
  const rungs = [
    {
      playlistKey: `variants/2026/12/ab/${'a'.repeat(64)}/video-v2/x/hls_360p.m3u8`,
      width: 640,
      height: 360,
      fps: 23.976,
      videoCodec: 'avc1.64001e',
      bandwidth: 600_000,
      averageBandwidth: 500_000,
    },
    {
      playlistKey: `variants/2026/12/ab/${'a'.repeat(64)}/video-v2/x/hls_720p.m3u8`,
      width: 1280,
      height: 720,
      videoCodec: 'avc1.64001f',
      bandwidth: 1_200_000,
      averageBandwidth: 1_000_000,
    },
  ];
  const playlist = multiAudioMasterPlaylist(rungs, audio);
  const lines = playlist.split('\n');

  it('declares protocol version 4 and independent segments', () => {
    expect(lines.slice(0, 3)).toEqual([
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-INDEPENDENT-SEGMENTS',
    ]);
  });

  it('lists one audio rendition per track, in one group, with exactly one default', () => {
    const media = lines.filter((line) => line.startsWith('#EXT-X-MEDIA:'));
    expect(media).toEqual([
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_0.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Español",LANGUAGE="es",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_1.m3u8"',
      // A track with no language says none: LANGUAGE is optional, "und" would be a claim.
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio 3",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="hls_audio_2.m3u8"',
    ]);
  });

  it('points every video rendition at the group, with both codecs and the audio in its bandwidth', () => {
    const inf = lines.filter((line) => line.startsWith('#EXT-X-STREAM-INF:'));
    expect(inf).toEqual([
      '#EXT-X-STREAM-INF:BANDWIDTH=742000,AVERAGE-BANDWIDTH=632000,CODECS="avc1.64001e,mp4a.40.2",RESOLUTION=640x360,FRAME-RATE=23.976,AUDIO="audio"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1342000,AVERAGE-BANDWIDTH=1132000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720,AUDIO="audio"',
    ]);
    expect(lines).toContain('hls_360p.m3u8');
    expect(lines).toContain('hls_720p.m3u8');
  });

  it('names every rendition by its basename, a sibling of the master', () => {
    const uris = [
      ...[...playlist.matchAll(/URI="([^"]+)"/g)].map((match) => match[1]),
      ...lines.filter((line) => line && !line.startsWith('#')),
    ];
    expect(uris).toHaveLength(5);
    for (const uri of uris) expect(uri).toMatch(/^[A-Za-z0-9_.]+$/);
  });

  it('makes the first track the default when none says so', () => {
    const none = multiAudioMasterPlaylist(
      rungs,
      audio.map((entry) => ({ ...entry, track: { ...entry.track, default: false } })),
    );
    expect(none.match(/DEFAULT=YES/g)).toHaveLength(1);
    expect(none).toMatch(/NAME="English",LANGUAGE="en",DEFAULT=YES/);
  });
});

describe('audioTracksForWire', () => {
  const variant = (type: string, readyAt: Date | null = new Date()) =>
    ({ type, readyAt }) as unknown as FileVariantRecord;
  const file = (overrides: Partial<FileRecord> & { audioTracks?: unknown }) =>
    ({
      mime: 'video/mp4',
      variants: [],
      metadata: { video: { codec: 'h264', audioTracks: overrides.audioTracks } },
      ...overrides,
    }) as unknown as FileRecord;
  const recorded = [
    { index: 0, language: 'en', title: 'English', default: true, channels: 2 },
    { index: 1, language: 'es', default: false },
  ];

  it('reports each track as { index, language, label, default, inMaster }', () => {
    expect(
      audioTracksForWire(
        file({ audioTracks: recorded, variants: [variant('hls_audio_0'), variant('hls_audio_1')] }),
      ),
    ).toEqual([
      { index: 0, language: 'en', label: 'English', default: true, inMaster: true },
      { index: 1, language: 'es', label: 'Spanish', default: false, inMaster: true },
    ]);
  });

  it('says a track is not in the master until its rendition is ready', () => {
    const wire = audioTracksForWire(
      file({
        audioTracks: recorded,
        variants: [variant('hls_audio_0'), variant('hls_audio_1', null)],
      }),
    );
    expect(wire.map((track) => track.inMaster)).toEqual([true, false]);
    expect(
      audioTracksForWire(file({ audioTracks: recorded })).map((track) => track.inMaster),
    ).toEqual([false, false]);
  });

  it('gives a track with no language a null one, and flags exactly one default', () => {
    const wire = audioTracksForWire(
      file({
        audioTracks: [
          { index: 0, default: false },
          { index: 1, default: false },
        ],
      }),
    );
    expect(wire.map((track) => track.language)).toEqual([null, null]);
    expect(wire.filter((track) => track.default)).toHaveLength(1);
    expect(wire[0].default).toBe(true);
  });

  it('is empty for what has no recorded tracks, and for anything that is not a video', () => {
    expect(audioTracksForWire(file({}))).toEqual([]);
    expect(audioTracksForWire(file({ audioTracks: 'nope' }))).toEqual([]);
    expect(audioTracksForWire(file({ audioTracks: [{ index: -1, default: true }] }))).toEqual([]);
    expect(audioTracksForWire(file({ mime: 'audio/mpeg', audioTracks: recorded }))).toEqual([]);
  });
});
