# ADR-0017: Waveforms are read in the browser, one file at a time, and kept there

- **Status:** Accepted
- **Date:** 2026-12-24
- **Plan reference:** §15.1, §19
- **Builds on:** ADR-0011 (graph render budget), ADR-0014 (Spotify playback)

## Context

Every clip, library row, graph node and inspector shows a waveform, and all of them were made up: a fixed pattern worked out from the track's id. That was enough for a thumbnail. The Timeline is now an editor where a DJ lays an effect on the breakdown and a mix on the outro, and for that the drawing has to be the song.

What shaped the answer:

1. **The files are already served to the page.** `/v1/tracks/{trackId}/audio` sends a local file to its signed-in owner, from the same origin, because Play needs it.
2. **Spotify's audio never reaches the browser**, and its policy forbids analysing its content (ADR-0014). *(Since 2026-12-25 the DJ can send a tab's sound through live effects. It is not measured, and no waveform is made of it.)*
3. **Decoding is the expensive part.** Browsers decode a file whole, into 32-bit samples: 21 MB for each minute of 44.1 kHz stereo, held twice while the browser hands the result to the page.
4. **A library is thousands of tracks**, and a graph can show a thousand at once.

## Decision

### 1. The browser reads the file, not the server

The page fetches the file, decodes it with Web Audio, and reduces it to 4,096 buckets in a worker. The API is unchanged.

Each bucket keeps two numbers, the loudest sample and the average power (RMS). The peaks of a modern master are near full level nearly everywhere, so peaks alone draw a breakdown and a drop as the same block. Both are drawn, the power in front of the peak. Both are scaled by the same gain, which takes the file's loudest moment to full height, except in a file that never gets above -20 dB.

A bar shows the audio at its own time. The width of a drawing stands for the length the library gives the song, so where the file's own length differs the shape is placed by time and not stretched.

### 2. Only what is on screen, one at a time

A waveform asks for its file when it comes on screen, and stops asking when it leaves. The Timeline's clips, the inspector and the bottom set panel ask. The library and the graph do not: they pass `ask="kept"`, which shows a shape that was read before and never opens a file.

Files are read one at a time. The inspector's goes to the head of the queue. A song nobody is waiting for is dropped from the queue, or its fetch is called off. A decode cannot be called off, so it is finished and its result kept, and the next one waits for it.

A file is refused before it is fetched when it is longer than 15 minutes or larger than 200 MB. The decoded audio is handed to the worker rather than copied, and the worker is stopped as soon as it has answered, which is what frees it.

Measured in Chromium on Apple Silicon, with 44.1 kHz stereo WAV files, as what the page's process grew by over holding the file itself:

| Length | At its peak | Decoded in |
|---|---|---|
| 6 minutes | 283 MB | 0.1 s |
| 15 minutes, the longest read | 705 MB | 0.3 s |

Decoding at a lower rate was tried and is worse on both counts: the browser decodes at the file's own rate first and then converts. For the same reason a 96 kHz file takes more than its length suggests. Compressed files take the same memory and longer to decode.

### 3. Kept in IndexedDB, for the file it was read from

One record for each track, about 8 KB: the shape, the file's size and its modification date. The track DTO carries neither, so the page asks the audio route for the first byte of the file and reads them from the response's headers. A kept shape whose size and date do not match is read again. So is one made by an older version of the reduction.

A kept shape is drawn at once and checked afterwards, so a set seen before is right from the first moment. If the file is out of reach (a drive that is not plugged in) the kept shape stays, because it is still that file's.

In front of the database, memory holds the last 200 shapes, and more only while more than that are on screen.

A file that cannot be decoded, or is too long, is remembered until the page is reloaded and not tried again. A file that is only out of reach is asked about again the next time the song comes on screen.

### 4. A made-up shape says that it is one, and why

A track whose file has not been read shows the placeholder, in the same box, so nothing moves when the real shape arrives. The inspector says which it is in a sentence:

| Track | What it says |
|---|---|
| read | "Read from this track's file." |
| waiting, or being read | a placeholder until then |
| streamed, Spotify included | a placeholder: it is streamed, so there is no file here |
| file missing, not readable, or too long | a placeholder, with that reason |
| demo | a placeholder: a demo track has no file |

The accessible name leads with "Waveform" only for a shape read from the file, and with "Placeholder waveform" for every other.

## Consequences

- A clip, a card, a row and a node of the same song show the same shape once it has been read anywhere.
- The graph pays nothing for it. On ADR-0011's scene of 1,000 nodes, with every track a local file, a pan step's p95 was 12 to 13 ms at fit view and 2 ms at a working zoom, whether the nodes drew kept shapes, drew placeholders, or had none of this in them. No file was asked for.
- The first visit to a long set fills in over some seconds, a song at a time.
- A file replaced while the app is open is noticed at the next load, not before.
- A song whose length the library does not know has its shape drawn across a clip of an assumed length, so times within it are only as right as that assumption. The file's true length is known by then and could replace it.
- What the browser cannot decode has no shape. In Chrome that includes AIFF and Apple Lossless. Play has the same limit.
- Another browser, or a cleared one, reads the files again. Nothing about a song's shape is sent to the server.
- The kept shapes stay in the browser after signing out. They hold a track id, a size, a date and the shape, and no title or path.

## Alternatives considered

**Work the peaks out on the server.** Every client would share one result, and the import could do it. The API has no decoder: it would need ffmpeg or a native library installed beside it, a job, a table and a route, to do what the page can do with what it already has. Reconsider with the desktop bridge (ADR-0006), whose native analyser is meant to produce peaks along with loudness and beat grids.

**Read Serato's own overview** from the file's tags. It is already there and costs nothing, but it is about 240 columns for the whole song, and only in files Serato has analysed. That is one column every twelve pixels of a six-minute clip at the closest zoom, where four bars are drawn.

**Decode in pieces**, to lift the length limit. MP3 can be cut anywhere and WAV needs only a header, but M4A and FLAC need their containers parsed. Reconsider if hour-long mixes turn out to be planned in sets.

**A waveform library** such as wavesurfer.js, which the plan names. It draws a player of its own and decodes the same way. What was missing here was the queue and the cache.

## Amendment (2026-12-25): a finer shape for the closest zoom

The Timeline now zooms in to 72 pixels a second, where a six-minute song is 26,000 pixels wide and 4,096 buckets are one for every six pixels. A drum hit is about as wide as that, so single beats could not be seen in the shape.

**The same read makes a second shape**, of 72 buckets a second: one for every pixel at the closest zoom, and two for every bar drawn there. The file is still fetched and decoded once, and both are reduced from the same samples in the same worker, with the same gain, so a bar has the same height in either and nothing jumps when the finer one arrives.

**It is asked for only where it can be seen**: by a clip on screen that is drawn with more bars than the coarse shape has buckets. A song that was read before this, or whose finer shape has been let go, is read again then, once, in the same queue. Until it is there the coarse shape is drawn, stretched.

**It is kept apart**, in a database of its own (`flowgraph-fine-waveforms`), because it is about 52 KB for six minutes where the coarse one is 8, and most songs never need it. The last 300 are kept, about 16 MB, and the oldest goes first. Memory holds 24, and more only while more are on screen. The coarse shapes, which every view uses, are not touched by either limit.

**Only the stretch in the window is drawn**, as SVG strokes 2 pixels apart, for a song more than 3,000 pixels wide. No element is as wide as the song, so no browser's limit on the size of a picture comes into it.
