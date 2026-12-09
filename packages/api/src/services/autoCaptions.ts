/**
 * Automatic captions: speech-to-text on a video's audio, stored as a WebVTT
 * track for the language the transcriber heard (`captions_<lang>`, `auto`).
 *
 * ## Off until a transcription route exists
 *
 * Oxy never names a provider or a model, and holds no provider key: one-shot
 * inference goes Oxy → Kaana (`docs/inference/request-routing.md`). Two things
 * are missing before this can run, and both are decisions rather than code:
 *
 * 1. **Timed output.** `POST kaana.ai/v1/audio/transcriptions` answers with the
 *    whole `text` and the detected `language` — no cue timings, and captions
 *    are nothing without them. Kaana's contract needs an additive timed
 *    response (segments with start/end), from a route whose provider returns
 *    them.
 * 2. **A metered relationship.** Only Alia's relationship admits
 *    `audio_transcriptions` today (`config/inferenceEconomicPolicy.ts`). The
 *    asset worker would need its own, with a per-request audio ceiling and a
 *    price ceiling the owner approves.
 *
 * Until then {@link AUTO_CAPTION_TRANSCRIBER} is `null` and the pipeline step
 * is a no-op. Wiring it is one implementation of {@link SpeechTranscriber}
 * (a Kaana client) assigned here; nothing else in the pipeline changes.
 */

import type { CaptionCue, CaptionTrack } from './videoCaptions';
import { canonicalCaptionLanguage } from './videoCaptions';

/** What a transcriber heard in one audio file. */
export interface TranscribedSpeech {
  /** The language heard, as the transcriber reports it (any BCP 47 spelling). */
  language: string;
  cues: CaptionCue[];
}

/**
 * Speech-to-text over a local audio file (mono Opus, 16 kHz, in an Ogg
 * container — what {@link AUTO_CAPTION_AUDIO_ARGS} extracts). Implementations
 * resolve the route themselves (Kaana); the pipeline never chooses a model.
 */
export interface SpeechTranscriber {
  transcribe(input: { audioPath: string; durationSec?: number }): Promise<TranscribedSpeech>;
}

/**
 * The configured transcriber. `null`: automatic captions are off (see the
 * module comment for what turning them on needs).
 */
export const AUTO_CAPTION_TRANSCRIBER: SpeechTranscriber | null = null;

/** The longest video transcribed (Kaana's single-request audio ceiling is 30 minutes). */
export const AUTO_CAPTION_MAX_DURATION_SEC = 30 * 60;

/**
 * ffmpeg output arguments for the transcriber's input: the first audio stream,
 * mono, 16 kHz, Opus at 24 kb/s (30 minutes ≈ 5.4 MB, under Kaana's 20 MiB).
 */
export const AUTO_CAPTION_AUDIO_ARGS = [
  '-vn',
  '-map',
  '0:a:0',
  '-ac',
  '1',
  '-ar',
  '16000',
  '-c:a',
  'libopus',
  '-b:a',
  '24k',
  '-f',
  'ogg',
] as const;

/** Why a video got no automatic track, or the track to store. */
export type AutoCaptionPlan =
  | {
      kind: 'skip';
      reason: 'disabled' | 'too-long' | 'no-speech' | 'unknown-language' | 'owner-track';
    }
  | { kind: 'store'; lang: string; cues: CaptionCue[] };

/** Whether to run the transcriber at all for a video of `durationSec`. */
export function shouldTranscribe(
  transcriber: SpeechTranscriber | null,
  durationSec: number | undefined,
): AutoCaptionPlan | null {
  if (!transcriber) return { kind: 'skip', reason: 'disabled' };
  if (durationSec !== undefined && durationSec > AUTO_CAPTION_MAX_DURATION_SEC) {
    return { kind: 'skip', reason: 'too-long' };
  }
  return null;
}

/**
 * What to store from a transcription. An owner's own track for the heard
 * language always wins: an automatic one never replaces it, while a previous
 * automatic track is replaced.
 */
export function planAutoCaptions(
  speech: TranscribedSpeech,
  existing: readonly CaptionTrack[],
): AutoCaptionPlan {
  const cues = speech.cues.filter((cue) => cue.text.trim().length > 0 && cue.endMs > cue.startMs);
  if (cues.length === 0) return { kind: 'skip', reason: 'no-speech' };
  const lang = canonicalCaptionLanguage(speech.language);
  if (!lang) return { kind: 'skip', reason: 'unknown-language' };
  if (existing.some((track) => track.lang === lang && !track.auto)) {
    return { kind: 'skip', reason: 'owner-track' };
  }
  return { kind: 'store', lang, cues };
}
