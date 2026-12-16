/**
 * A play session's rendition allow-list, below the route (ADR 0043 stage 4c):
 * the master keeps only the allowed renditions, whatever else it declares, and
 * a rung's key is bound to that rung.
 */

import type { FileRecord } from '../../types/file.types';
import {
  encryptedRenditionPlaylist,
  readyRenditions,
  renditionContentKey,
  resolveStreamObject,
  restrictedMasterPlaylist,
} from '../hlsStreamServing';

describe('restrictedMasterPlaylist', () => {
  it('keeps each allowed STREAM-INF with its URI and drops the rest', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360',
      'hls_360p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080',
      'hls_1080p.m3u8',
      '',
    ].join('\n');
    expect(restrictedMasterPlaylist(master, new Set(['hls_360p.m3u8']))).toBe(
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360',
        'hls_360p.m3u8',
        '',
      ].join('\n'),
    );
  });

  it('matches a URI by its basename and drops a tag naming a URI that is not allowed', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio_hi.m3u8"',
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="https://cdn.example/x/hls_1080p_iframes.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=70000,CODECS="mp4a.40.2"',
      'https://cdn.example/x/hls_a64.m3u8?v=1',
      '#EXT-X-STREAM-INF:BANDWIDTH=265000,CODECS="mp4a.40.2"',
      'hls_a256.m3u8',
    ].join('\n');
    const out = restrictedMasterPlaylist(master, new Set(['hls_a64.m3u8']));
    expect(out).toContain('https://cdn.example/x/hls_a64.m3u8?v=1');
    expect(out).not.toContain('hls_a256');
    expect(out).not.toContain('audio_hi');
    expect(out).not.toContain('iframes');
    expect(out.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
  });

  it('lists nothing when nothing is allowed', () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhls_a64.m3u8\n';
    expect(restrictedMasterPlaylist(master, new Set())).toBe('#EXTM3U\n');
  });
});

describe('a rung’s key', () => {
  it('is deterministic per session and rung, and differs from the session key and other rungs', () => {
    const sessionKey = Buffer.alloc(16, 7);
    const a64 = renditionContentKey(sessionKey, 'hls_a64');
    expect(a64).toHaveLength(16);
    expect(renditionContentKey(sessionKey, 'hls_a64').equals(a64)).toBe(true);
    expect(renditionContentKey(sessionKey, 'hls_a128').equals(a64)).toBe(false);
    expect(renditionContentKey(Buffer.alloc(16, 8), 'hls_a64').equals(a64)).toBe(false);
    expect(a64.equals(sessionKey)).toBe(false);
  });

  it('is named in the rung’s playlist when the session has a list', () => {
    const playlist = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6.0,\nsegment_a64_000.ts\n';
    expect(encryptedRenditionPlaylist(playlist, 'hls_a64.key')).toContain(
      '#EXT-X-KEY:METHOD=AES-128,URI="hls_a64.key"\n#EXTINF:6.0,',
    );
    expect(encryptedRenditionPlaylist(playlist)).toContain('#EXT-X-KEY:METHOD=AES-128,URI="key"');
  });
});

describe('a video with audio tracks, in a session limited to some rungs', () => {
  const variant = (type: string) => ({
    type,
    key: `variants/2026/12/ab/${'a'.repeat(64)}/${type}.m3u8`,
    readyAt: new Date(),
  });
  const file = {
    variants: [
      variant('hls_360p'),
      variant('hls_720p'),
      variant('hls_audio_0'),
      variant('hls_audio_1'),
    ],
  } as unknown as FileRecord;
  const noPlaylist = async () => {
    throw new Error('not read');
  };

  it('keeps every audio track: an allow-list names quality, a language is not one', () => {
    expect(readyRenditions(file, new Set(['hls_360p'])).map((entry) => entry.type)).toEqual([
      'hls_360p',
      'hls_audio_0',
      'hls_audio_1',
    ]);
    expect(readyRenditions(file).map((entry) => entry.type)).toHaveLength(4);
  });

  it('serves a track’s playlist and its own key, and still refuses a rung that is not allowed', async () => {
    const allowed = new Set(['hls_360p']);
    expect(await resolveStreamObject(file, 'hls_audio_1.m3u8', noPlaylist, allowed)).toMatchObject({
      kind: 'rendition',
    });
    expect(await resolveStreamObject(file, 'hls_audio_1.key', noPlaylist, allowed)).toEqual({
      kind: 'key',
      rendition: 'hls_audio_1',
    });
    expect(await resolveStreamObject(file, 'hls_720p.m3u8', noPlaylist, allowed)).toBeNull();
  });

  it('keeps the master’s audio entries and drops only the rung that is not allowed', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="hls_audio_0.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Spanish",DEFAULT=NO,AUTOSELECT=YES,URI="hls_audio_1.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=700000,AUDIO="audio"',
      'hls_360p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1300000,AUDIO="audio"',
      'hls_720p.m3u8',
      '',
    ].join('\n');
    const names = new Set(
      readyRenditions(file, new Set(['hls_360p'])).map((entry) =>
        entry.key.slice(entry.key.lastIndexOf('/') + 1),
      ),
    );
    const out = restrictedMasterPlaylist(master, names);
    expect(out).toContain('hls_audio_0.m3u8');
    expect(out).toContain('hls_audio_1.m3u8');
    expect(out).toContain('hls_360p.m3u8');
    expect(out).not.toContain('hls_720p');
  });
});
