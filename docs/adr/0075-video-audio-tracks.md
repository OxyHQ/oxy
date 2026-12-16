# ADR 0075 — A video's audio tracks are HLS alternative renditions

- Status: accepted
- Date: 2026-12-16
- Decision: the owner (Nate, CEO): Mention Watch needs films with several dubbed audio tracks; built from the root, with nothing already transcoded or played changing.
- Builds on: [0043](0043-application-owned-files.md) (renditions, play sessions, the by-ids feed).

## Context

The video ladder mapped one audio stream, `0:a:0`, into every video rendition, and the
master playlist was bare `#EXT-X-STREAM-INF` entries. A film with a dub per language lost
every audio stream but the first, and nothing recorded that the others had existed.
Mention's catalog seed now uploads one MP4 per film that carries several AAC streams, each
tagged with a language and a label and the default disposition on the original.

## Decision

1. **The probe records every audio stream.** `files.metadata.video.audioTracks` is
   `[{ index, streamIndex?, language?, title?, default, channels?, codec? }]`, in stream
   order. `index` is the position among the AUDIO streams (what ffmpeg selects as
   `0:a:<index>`), so two tracks of one language stay two tracks. `language` is BCP 47: an
   ISO 639-2 code (what MP4 stores) becomes its ISO 639-1 form (`spa` → `es`), `pt-br` becomes
   `pt-BR`, and `und` says nothing. The label is the stream's `title`, else, for an MP4 (whose
   muxer keeps no per-stream title), its `handler_name` unless that is a muxer's default
   (`SoundHandler`).
2. **One stream, or none, keeps the ladder byte for byte.** Muxed audio in every video
   rendition, the same variant types, the same master, the same variant metadata. The
   layout is chosen by the probe, `video-v2` stays the profile, and no ladder already made
   is regenerated: nothing in the backlog or repair scripts selects on the layout.
3. **Two or more streams make a ladder with separate audio.**
   - Each video rung's progressive MP4 (`360p`, `720p`, `1080p`) carries the default track
     only. Its HLS rendition (`hls_360p`, …) is video only.
   - Each stream is `hls_audio_<index>`: AAC-LC, 128 kb/s (the audio ladder's `hls_a128`
     rung), 48 kHz, stereo at most (a 5.1 original is folded down), MPEG-TS segments of the video
     ladder's two seconds, loudness untouched (a film's dynamics are not ours to flatten).
     A stream shorter than the video is padded with silence to its length.
   - The master is `#EXT-X-VERSION:4` with `#EXT-X-INDEPENDENT-SEGMENTS`, one
     `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME,LANGUAGE,DEFAULT,AUTOSELECT,CHANNELS,URI`
     per track (exactly one `DEFAULT=YES`: the flagged stream, else the first; `NAME` unique) and
     every `#EXT-X-STREAM-INF` carries `AUDIO="audio"`, `RESOLUTION`, `FRAME-RATE` and
     `CODECS="avc1.…,mp4a.40.2"` (the H.264 profile and level read from the encoded
     stream), with `BANDWIDTH` and `AVERAGE-BANDWIDTH` counting the highest audio track.
   - The master's `metadata.audioTracks` is the track count: a retry resumes only a ladder of
     the same layout.
4. **The audio renditions share the video's timeline.** An MPEG-TS file starts at its first
   decode time, so a video that reorders frames (B-frames) is shown later than an audio-only
   file by the delay between its first frame's decode and display times: 83 ms at 24 fps, 400 ms
   at 5 fps. The audio renditions are shifted by that delay (`-output_ts_offset`, stored as
   `metadata.tsOffset`), measured from the first encoded rung; every later rung must
   agree within 20 ms or the generation fails, because a video whose sound is out of sync is
   worse than a video with no ladder (the progressive original still plays).
5. **Audio is made before anything is published.** The first partial master lists the first
   video rung and every language; a retry resumes the finished rungs and the audio tracks.
6. **The API reports the tracks.** `POST /assets/service/by-ids` adds, for a video that was
   probed and has audio, `audioTracks: [{ index, language, label, default, inMaster }]`
   (`language` is `null` when the source does not say; `inMaster` is whether the master lists the track).
   The library file record carries `metadata.video.audioTracks`. A player lists and switches
   tracks from the master itself.
7. **Sessions, deletion and repair treat a track as part of the ladder.** A play session's
   rendition allow-list names QUALITY rungs, so a session keeps every audio track (a
   language is not a quality; dropping them would leave the master's `AUDIO` group empty).
   Each track is encrypted under the session key like any rendition, and with an allow-list
   under its own derived key. Track renditions live in the ladder's directory, so purge,
   storage accounting and account deletion (a prefix delete of the variant directory) need no
   change. `rewrite-hls-master-playlists` also brings an `EXT-X-MEDIA` `URI` to its basename.

## Rejected

- **Muxing every track into every video rendition.** It multiplies the audio bytes by the
  number of rungs and cannot switch a language without switching the video.
- **fMP4 (CMAF) segments**, which keep the source timeline without a shift: the whole serving
  path (sessions, encryption, `EXT-X-MAP`) is `.ts` and a second segment format is a change
  of its own.
- **`-bf 0`** to remove the reorder delay: it aligns by costing every film its B-frame
  compression.
- **A new profile (`video-v3`)** so existing multi-audio files regenerate: it re-transcodes the
  whole library for a feature most of it does not use. A file with several audio streams made
  before this decision keeps its single-audio ladder (`inMaster: false`) until an explicit
  re-encode (`generateVariants(id, { reencode: true })`, as the repair scripts do) rebuilds it.

## Cost

Storage: one 128 kb/s AAC rendition per extra track (about 115 MB for a two-hour film),
once, not per rung. Encode time: one audio-only pass per track, a fraction of one video rung.
No new service, variable or secret.
