/**
 * The pure half of captions and custom posters (`videoCaptions.ts`,
 * `autoCaptions.ts`): language tags, caption files, WebVTT from timed cues, and
 * what `POST /assets/service/by-ids` adds for a video.
 */

import {
  buildWebVtt,
  canonicalCaptionLanguage,
  customPosterRevision,
  defaultCaptionLabel,
  fileCaptionTracks,
  isFileOwnedVariant,
  MAX_CAPTION_BYTES,
  MediaInputError,
  normalizeCaptionFile,
  normalizeCaptionLabel,
  videoExtrasForWire,
} from '../videoCaptions';
import { planAutoCaptions, shouldTranscribe, type SpeechTranscriber } from '../autoCaptions';
import type { FileRecord, FileVariantRecord } from '../../types/file.types';

function variant(
  type: string,
  metadata: Record<string, unknown> | null = null,
  readyAt: Date | null = new Date('2026-12-09T10:00:00.000Z'),
): FileVariantRecord {
  return {
    id: `v-${type}`,
    fileId: 'f1',
    type,
    key: `public/variants/2026/12/ab/${'a'.repeat(64)}/${type}`,
    width: null,
    height: null,
    readyAt,
    size: 10,
    metadata,
  };
}

function video(
  variants: FileVariantRecord[],
  overrides: Partial<FileRecord> = {},
): Pick<FileRecord, 'id' | 'mime' | 'variants' | 'visibility' | 'status'> {
  return {
    id: 'f1',
    mime: 'video/mp4',
    visibility: 'public',
    status: 'active',
    variants,
    ...overrides,
  };
}

describe('canonicalCaptionLanguage', () => {
  it('canonicalizes BCP 47 tags', () => {
    expect(canonicalCaptionLanguage('es')).toBe('es');
    expect(canonicalCaptionLanguage('pt-br')).toBe('pt-BR');
    expect(canonicalCaptionLanguage(' EN-us ')).toBe('en-US');
    expect(canonicalCaptionLanguage('zh-hant')).toBe('zh-Hant');
  });

  it('refuses what is not a language tag', () => {
    for (const value of ['', 'und', 'es_ES', '../x', 'a'.repeat(40), 'e s', 42, undefined]) {
      expect(canonicalCaptionLanguage(value)).toBeUndefined();
    }
  });
});

describe('labels', () => {
  it("defaults to the language's own name", () => {
    expect(defaultCaptionLabel('es')).toBe('Español');
    expect(defaultCaptionLabel('en')).toBe('English');
  });

  it('keeps one bounded line', () => {
    expect(normalizeCaptionLabel('  Español \n (España) ')).toBe('Español (España)');
    expect(normalizeCaptionLabel('   ')).toBeUndefined();
    expect(() => normalizeCaptionLabel('x'.repeat(81))).toThrow(MediaInputError);
  });
});

describe('normalizeCaptionFile', () => {
  it('keeps a WebVTT file, with LF endings and no BOM', () => {
    const vtt = normalizeCaptionFile('﻿WEBVTT\r\n\r\n00:00.000 --> 00:02.000\r\nHola');
    expect(vtt).toBe('WEBVTT\n\n00:00.000 --> 00:02.000\nHola\n');
  });

  it('converts SubRip to WebVTT', () => {
    const srt =
      '1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n';
    expect(normalizeCaptionFile(srt, 'srt')).toBe(
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n\n2\n00:00:03.000 --> 00:00:04.000\nWorld\n',
    );
  });

  it('refuses what is not a caption file', () => {
    expect(() => normalizeCaptionFile('hello')).toThrow('starts with "WEBVTT"');
    expect(() => normalizeCaptionFile('WEBVTT\n\nno cues here\n')).toThrow('no cues');
    expect(() => normalizeCaptionFile('')).toThrow(MediaInputError);
    expect(() => normalizeCaptionFile('WEBVTT\u0000')).toThrow('not text');
    expect(() =>
      normalizeCaptionFile(`WEBVTT\n\n00:00.000 --> 00:01.000\n${'x'.repeat(MAX_CAPTION_BYTES)}`),
    ).toThrow('at most');
  });
});

describe('buildWebVtt', () => {
  it('orders cues, drops empty ones and keeps cue text from ending a cue', () => {
    expect(
      buildWebVtt([
        { startMs: 3_723_004, endMs: 3_725_000, text: 'Later --> on' },
        { startMs: 0, endMs: 1_500, text: ' First\n\nline ' },
        { startMs: 2_000, endMs: 2_000, text: 'zero length' },
        { startMs: 2_000, endMs: 3_000, text: '   ' },
      ]),
    ).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nFirst\nline\n\n01:02:03.004 --> 01:02:05.000\nLater -> on\n',
    );
  });
});

describe('what a video reports', () => {
  it('lists caption tracks, with their URL only while the file is served publicly', () => {
    const tracks = [
      variant('captions_es', { auto: false, fileOwned: true }),
      variant('captions_en', { auto: true, label: 'English (auto)', fileOwned: true }),
      variant('captions_fr', { fileOwned: true }, null),
      variant('w1280'),
    ];
    expect(fileCaptionTracks(video(tracks))).toEqual([
      { lang: 'en', label: 'English (auto)', auto: true, readyAt: '2026-12-09T10:00:00.000Z' },
      { lang: 'es', label: 'Español', auto: false, readyAt: '2026-12-09T10:00:00.000Z' },
    ]);
    const wire = videoExtrasForWire(video(tracks));
    expect(wire.captions?.[0].url).toMatch(
      /\/f1\?variant=captions_en&revision=2026-12-09T10%3A00%3A00\.000Z$/,
    );
    const hidden = videoExtrasForWire(video(tracks, { visibility: 'unlisted' }));
    expect(hidden.captions?.[0]).not.toHaveProperty('url');
  });

  it('reports a custom poster revision, and nothing for the automatic poster', () => {
    const custom = variant('poster', { fileOwned: true, profile: 'poster/x' });
    expect(customPosterRevision(video([custom]))).toBe('2026-12-09T10:00:00.000Z');
    expect(videoExtrasForWire(video([custom]))).toEqual({
      posterRevision: '2026-12-09T10:00:00.000Z',
      posterUrl: expect.stringMatching(/\/f1\?variant=poster&revision=/),
    });
    expect(videoExtrasForWire(video([variant('poster', { type: 'poster' })]))).toEqual({});
  });

  it('adds nothing for a file that is not a video', () => {
    expect(
      videoExtrasForWire(
        video([variant('captions_es', { fileOwned: true })], { mime: 'image/png' }),
      ),
    ).toEqual({});
  });

  it('knows which renditions belong to the row', () => {
    expect(isFileOwnedVariant(variant('captions_es'))).toBe(true);
    expect(isFileOwnedVariant(variant('poster', { fileOwned: true }))).toBe(true);
    expect(isFileOwnedVariant(variant('poster'))).toBe(false);
    expect(isFileOwnedVariant(variant('hls_master', { encodingProfile: 'video-v2' }))).toBe(false);
  });
});

describe('automatic captions', () => {
  const transcriber: SpeechTranscriber = {
    transcribe: () => Promise.resolve({ language: 'es', cues: [] }),
  };

  it('do not run without a transcriber or past the length ceiling', () => {
    expect(shouldTranscribe(null, 10)).toEqual({ kind: 'skip', reason: 'disabled' });
    expect(shouldTranscribe(transcriber, 31 * 60)).toEqual({ kind: 'skip', reason: 'too-long' });
    expect(shouldTranscribe(transcriber, 60)).toBeNull();
  });

  it("store the heard language's track, never over the owner's own", () => {
    const cues = [{ startMs: 0, endMs: 1000, text: 'Hola' }];
    expect(planAutoCaptions({ language: 'ES', cues }, [])).toEqual({
      kind: 'store',
      lang: 'es',
      cues,
    });
    expect(
      planAutoCaptions({ language: 'es', cues }, [
        { lang: 'es', label: 'Español', auto: true, readyAt: '' },
      ]),
    ).toMatchObject({ kind: 'store' });
    expect(
      planAutoCaptions({ language: 'es', cues }, [
        { lang: 'es', label: 'Español', auto: false, readyAt: '' },
      ]),
    ).toEqual({ kind: 'skip', reason: 'owner-track' });
    expect(planAutoCaptions({ language: 'es', cues: [] }, [])).toEqual({
      kind: 'skip',
      reason: 'no-speech',
    });
    expect(planAutoCaptions({ language: '??', cues }, [])).toEqual({
      kind: 'skip',
      reason: 'unknown-language',
    });
  });
});
