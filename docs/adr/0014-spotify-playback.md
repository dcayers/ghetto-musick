# ADR-0014: Spotify playback — the listener's own Spotify app plays, and mixes become cuts

- **Status:** Accepted
- **Date:** 2026-12-24
- **Plan reference:** §13.1, §13.3
- **Amends:** ADR-0013 (the connection now asks for two playback scopes), plan §13.1 (Spotify is used for audio, within the limits below)
- **Amended:** several times below. "The FlowGraph tab is a Spotify player" replaces what is said here about the SDK and about tokens in the browser. The last amendment, "effects on a song in the tab", replaces what is said about no sound of Spotify's passing through FlowGraph.

## Context

Play (PR 10) plays a set from local files through two `<audio>` decks, and skips any track that has no file. The DJ's library is almost entirely Spotify (ADR-0010, ADR-0013), so in practice Play skipped nearly every track. Hearing a set in order needs the Spotify tracks to sound.

Spotify's documentation, Developer Terms and Developer Policy (in force from 2027-01-07) were read on 2026-12-24. What they say decided the design:

1. **Spotify audio may not be mixed.** Policy III.7 forbids letting any device or system segue, mix, re-mix or overlap Spotify content with any other audio, other Spotify content included. A crossfade is exactly that. So is two things sounding at once for a moment by accident.
2. **Spotify audio must be shown as Spotify's.** Policy II.5 and II.4.2: playback is accompanied by the track's cover art, its metadata, Spotify attribution, and a link back to the track on Spotify.
3. **There are two ways for an app to make Spotify sound.** The Web API's player endpoints tell an existing Spotify app what to play. The Web Playback SDK turns the page itself into a Spotify device. Both need Spotify Premium. The February 2026 changelog lists the player endpoints among those still available.
4. **The SDK needs the access token in the page** (`getOAuthToken`), and protected-media support in the browser. ADR-0013 keeps tokens on the server, encrypted, and never returns them. The Claude desktop app's built-in browser, where this app is developed and checked, has no Widevine (`requestMediaKeySystemAccess` → `NotSupportedError`). Nothing Spotify publishes says whether the SDK works for a Personal-tier app.

## Decision

### 1. FlowGraph tells the listener's Spotify app what to play

No audio from Spotify passes through FlowGraph, and no Spotify token reaches the browser. Three routes under `/v1/integrations/spotify/player` (`SpotifyPlayerController`, `SpotifyPlaybackService`):

| Route | Does |
|---|---|
| `GET /` | What Spotify is playing now: device, playing or not, position, the track with cover art and link. Read live, never stored. |
| `PUT /play` `{trackId, positionMs}` | Plays one of the workspace's tracks from a position. Answers with the Spotify id, the link, and the device it went to. |
| `PUT /pause` | Pauses. Succeeds when there was nothing to pause. |

`trackId` is FlowGraph's own id, looked up inside the caller's workspace. The browser never names a Spotify id, so the only things these routes can play are tracks in that workspace's library that came from Spotify: a Spotify import, or a Serato streaming entry recorded under a Spotify id. An id that is not shaped like a Spotify id is refused before it is put in a URI.

A play command goes to the account's active device. Spotify stops calling a device active some time after it last played, so when there is none the open devices are listed and the command is aimed at one: a computer first, since the person pressing Play is at one.

### 2. Two more scopes, and existing connections must be made again

`user-modify-playback-state` and `user-read-playback-state` are added to what a connection asks for. Neither can change the listener's library, playlists or follows. Plan §13.1 said to add modification scopes only for an export-to-Spotify feature; playing a set is the feature that needed one instead.

A connection made before this keeps the scopes it was granted. The service checks, and answers 409 with a sentence saying to connect again. The import dialog shows "This connection can import but not play" with an **Allow playback** button, which runs the same authorization as connecting.

### 3. A planned mix with a Spotify track on either side is a cut

This is finding 1 applied. Where the plan has two tracks overlapping and either is a Spotify track, the outgoing track stops at the middle of the planned overlap and the incoming one starts there, that far into itself. Neither fades.

- The set clock does not change (`start(i+1) = start(i) + duration(i) − overlap(i)`). A set's length, and every position in it, is the same whether its tracks play from files or from Spotify.
- Two files beside each other still crossfade as before.
- A track with both a local file and a Spotify id plays from the file. The file can be mixed.
- Play says so once at the start of any set this applies to: "Mixes with a Spotify track play as a cut: Spotify does not allow its audio to be blended."

The plan carries this as data: each entry has a `medium` (`file`, `spotify`, or none) and the span over which it is heard (`soundFromSeconds`, `soundUntilSeconds`). `engine.ts` plays the file entries; `spotify-remote.ts` plays the Spotify ones.

### 4. Silence is preferred to overlap

A command to Spotify takes effect a moment after it is sent, and that moment is not known in advance. So the two directions of error are not treated alike:

- **Into Spotify**, the command is sent when the track is due. It starts late by the delay, leaving a short gap.
- **Out of Spotify into a file, or at the end of the set**, the pause is sent early, by the delay plus 0.4 s. Spotify falls silent slightly before the file begins.
- **Spotify to Spotify** is one command: the new track replaces the old.

The delay is assumed to be 0.6 s until the first look at Spotify's position measures it, and is capped at 2 s.

### 5. The transport watches Spotify, and yields to the listener

While a Spotify track is on, the app asks Spotify what it is doing: 2 s after a start, then every 5 s. That is how it learns the things the Web API will not push:

- **Paused in the Spotify app** → the transport pauses, and says "Paused in Spotify."
- **Something else was put on** → the transport pauses and leaves that music alone. FlowGraph never pauses music it did not start.
- **Spotify closed** → the transport holds with a sentence saying to open it.
- **The track ended sooner than the library's length for it** → the transport moves on to the next track.
- **Position more than 3 s from the set clock** → the track is put back, at most once every 10 s.

A failed command holds the transport where it is and shows the server's sentence. It is not retried until the DJ presses Play again; retrying on a 50 ms tick would send Spotify hundreds of commands.

### 6. Failures say what to do

Every way playback can be refused is a 409 with fixed text written by FlowGraph, none of it passed through from Spotify:

- no permission to control playback → connect again;
- Spotify not open on any device → open it, then press Play;
- account not on Premium;
- the track is not a Spotify track;
- Spotify no longer has the track, or not in this country.

A rate limit on a player command is waited out once, and only when the wait is 2 s or less. A Play that happens five seconds late is worse than one that says it could not.

The same holds before anything is sent. A set that only the Spotify connection is stopping (not connected, connection ended, connected without playback) keeps Play pressable, and pressing it says which and where to fix it: "Open Import from Spotify, in the library, to connect it." A set with no audio at all still has Play disabled, as before. The difference is that the first is one step from playing, and a greyed-out button cannot show a sighted DJ which step.

### 7. What is on screen while Spotify plays

Finding 2 applied. The transport strip shows the track's cover art, its title and artist, and "Spotify · {device}" as a link to the track on Spotify, at every width. In a narrow window, where a file's title is simply left out, a Spotify track's details wrap onto a row of their own under the controls. The cover art address is accepted only when it is HTTPS on Spotify's image hosts (`scdn.co`, `spotifycdn.com`), so a response cannot point the listener's browser anywhere else. The link is built from the track's id, not taken from a response.

## Consequences

- A set of Spotify tracks can be heard in order from Play, with the planned timings, on whatever device the listener has Spotify open on. Their phone's speaker counts.
- Mixes are not heard. For a set that is mostly Spotify, Play is a way to check order, pacing and where each track comes in. It is not a preview of the mix. That needs local files.
- The listener needs Spotify Premium and a Spotify app open somewhere. FlowGraph cannot open it for them.
- Sound and transport are a second or so apart at each start, and the app corrects only large drift. Nothing here is beat-accurate, and with cuts it does not need to be.
- Closing the tab while Spotify plays sends one last pause (`keepalive`). If that does not arrive, Spotify plays on to the end of the track.
- The player routes add Spotify requests in proportion to listening time: one start per track, one look every 5 s.
- A track Spotify refuses (removed, or not available in the listener's country) holds the transport with that sentence. Next moves past it. It is not skipped automatically: the refusals carry no code the web app can tell apart, and skipping on "Spotify is not open" would run through the whole set in silence.

### Not verified against the live API

There was no Premium account to test with, and no request in development or in any test reaches Spotify. These are read from documentation and from the error bodies these endpoints have long returned:

- the 404 `NO_ACTIVE_DEVICE` and 403 `PREMIUM_REQUIRED` reasons, and that a pause while nothing plays answers 403;
- that an open, idle app appears in the device list and accepts a command aimed at it;
- that commands answer with an empty body;
- what Spotify does at the natural end of a single track started this way (stops, or carries on with autoplay), and what it says of its place in the track then. Neither was observed; what is assumed is under "a loop on the Timeline" below;
- the real size of the command delay.

The first evening of real use should be treated as the test of these.

### Readings of the policy that Spotify has not confirmed

- That a cut at a planned time, with nothing overlapping, is not a "segue" in the sense of III.7. The word is not defined. If Spotify means any automated transition from its content to other audio, a set that alternates files and Spotify tracks breaks the rule and only all-Spotify or all-file sets would be allowed.
- That playing files and Spotify tracks in one set does not make FlowGraph a service "integrated with" another service's streams (III.5).
- That personal use by the app's owner is within III.10.

## Re-decide if

- Spotify says or shows that an automated cut is a segue. Then: a pause for the DJ to press Play between a Spotify track and a file.
- The player endpoints are withdrawn for Personal-tier apps, as other endpoints were in 2024 and 2026.
- Hearing mixes becomes the point. That cannot be done with Spotify audio under any design; it needs files.

## Alternatives considered

**The Web Playback SDK, playing in the page.** No separate app to open, and a position event instead of polling. Rejected for now on finding 4: it needs the token in the browser, which ADR-0013 rules out; it cannot be developed or checked in the environment this app is built in; and its availability to a Personal-tier app is undocumented. It would not change the cut rule, and it would reuse the server routes added here, so it can be added later without undoing this. *(It was, on 2026-12-25: see the last amendment.)*

**Spotify Soloist**, the headless player with a local WebSocket API. Needs an install and an API key, and its builds expire after 90 days. Too much standing work for one user.

**Fade Spotify's volume through the Web API** to soften the cuts. A fade out followed by a fade in is still a segue, the volume endpoint does nothing on many devices, and it would leave the listener's Spotify quiet if the app closed mid-fade.

**Compensate for the delay when starting**, by asking for a position slightly ahead. It would hide the gap at the cost of skipping the first half second of every track. Starts are left honest.

## Deferred

- Choosing the device in FlowGraph. It plays where Spotify is active; changing that is done in Spotify.
- Tidal, Beatport and the other services Serato records streaming entries for. `medium` has room for them; nothing else does yet.

## Amendment (2026-12-24): what a review of playback found

A review ran the real transport against stand-ins for Spotify and for the audio elements. It found no fault in the design and several in how it was carried out. This is what changed in the behaviour described above. No command, scope or route was added.

**A file waits until Spotify has said it stopped (§4).** The early stop covered only the planned end of a song. Pressing Next, seeking into a file, or hearing a mix that opens on a file sent the pause and started the file in the same moment, and the two were heard together until the pause landed. Now a file that is due while Spotify may be sounding something FlowGraph started is loaded and held. The set clock stands still with it, so none of the file is lost. The planned end works as before, and has this behind it for a pause that is slower than it was measured to be.

- When the pause fails, or 8 seconds pass without an answer, the file is not started. The transport holds and says: "Spotify did not pause. {reason} Pause it there, then press Play."
- The next Play asks Spotify what it is doing before it sends anything. Our song still playing: it is paused, and the file follows. Quiet: the file starts. Something else playing: it is not ours to stop, and the file is not started over it either; the transport holds and says so.
- If Spotify cannot be asked, the press of Play is taken as the DJ's word that it is quiet. Otherwise a lost connection would take the files with it, in a room where the files are all that is left. It is their word only after a message that ended in "Pause it there, then press Play." No other message asked them to see to Spotify, so after any other the file is held once more, with that message.

**A song has run out only near the end of Spotify's copy of it (§5).** Whether a song that stopped had ended by itself was judged by where the plan stops it. With an out point, a cut or a mix heard on its own, that is somewhere in the middle of the song, and there a pause made in Spotify was read as the end: the set jumped on, and music the listener had put on was paused. It is now judged by the length Spotify gives, or the library's until Spotify has said. With neither, a song that stopped was stopped by the listener. (The clock alone was not enough either: see "What is taken for the end of a song" below.)

**A start that fails late is not held against anything (§5).** A failure that arrives after the transport was paused, was stopped, or went to another song no longer pauses that song, and no longer leaves the next Play silent. It is not announced: if it still matters, the next Play meets it again.

**The clock is read by a worker.** Every command to Spotify is sent from a tick of the transport's clock, every 50 ms. While Spotify plays, the page itself makes no sound, and Chromium slows the timers of a hidden page that makes none. A 50 ms timer in a hidden tab, measured over eight minutes in Chromium 153:

| Hidden for | the page's timer | a dedicated worker's |
|---|---|---|
| up to 5 minutes | every 1.0 s | every 50 ms (longest gap 129 ms) |
| longer | every 60 s | every 50 ms (longest gap 175 ms) |

So an out point, a change of song or the end of the set could come a minute late. The tick now comes from a dedicated worker (`tick-worker.ts`), with the page's own timer until the worker is heard from and wherever there is none. The position is read from the clock at each tick and never counted from ticks. Playing silent audio would also keep the timers going. It was not used: it tells the browser, and the listener's tab strip, that the page is making a sound when it is not.

**Still so.** What Spotify is doing is known from a look every 5 seconds. If the listener puts on music of their own and FlowGraph sends a planned pause before the next look, that music is paused. Asking before every pause would close the gap and make every stop later by the length of a question.

## Amendment (2026-12-24): when FlowGraph may pause, and three other corrections

A second review found four faults in how the above was carried out. The first broke the rule in §5 that FlowGraph never pauses music it did not start. No command, scope or route was added.

**The rule for a pause.** A pause is sent only when something FlowGraph started may be sounding. That is a song Spotify said it started for us, or a start that has been sent and may have arrived. It is over when Spotify has said that a pause landed, or when a look has shown the listener in control. A start that fails used to be followed by a pause whatever the reason, so the listener's own music stopped because a set could not start. Now it depends on what the failure leaves on:

| The start | Before it | What is sent |
|---|---|---|
| was refused | nothing of ours | Nothing. Whatever is on is the listener's. |
| was refused, or was not heard from | our song, on until now | A pause. |
| was not heard from | nothing of ours | A look, and a pause only if our song is what is on. |
| was refused, or was not heard from | our song, which could not be paused earlier | A look, and a pause only if our song is what is on. |

- *Refused* means FlowGraph's API answered that nothing came of it: a 4xx, or a 503 for a limit on requests. Anything else (a lost connection, a timeout, a 502) leaves open whether the start arrived.
- The answer to a start is what carries Spotify's id for the song. Without the answer, the song is recognised by the id from an earlier start in this page, or else by the library's title and artist. When it is not recognised it is left on: a song too many can be stopped by hand, and music that was stopped without being asked for is what the rule is about.
- When Spotify cannot be asked either, nothing is sent. A file that is due then is not started: the transport holds and says "Spotify may still be playing, and could not be asked." with what to do. The next Play goes by the rule for a pause that failed, above. That Play is the DJ's word that Spotify is quiet, so it counts only once they have been told to pause it there: however often a question fails before that, no file is started over a song that may be ours. "Press Play to go on.", as a loop says when it pauses, is not that. When Spotify has said since that our song is on, they have to be told again.
- A pause for a file can fail before the file is due. It is said once, and it names the press: "Spotify did not pause. {reason} Pause it there, then press Play."
- Pause or Stop pressed while the start is on its way changes nothing in this. The failure is judged when it arrives.

**A pause that fails late is not held against anything.** The twin of the start above. When the DJ has pressed Play again before the failure arrives, on the same Spotify song or another, the transport goes on and the start that is due is sent. It replaces what did not stop. With a file due instead, the transport still holds, as before.

**Opening another set only stops.** The lengths learned from files are put back on the songs while the store is still telling its subscribers about the new set. That second change reached the transport first, and looked like an edit to the set that was playing: a song of the new set could be started for a moment, and the old set's cursor was cut to the new set's length. The transport now compares the store with what it last followed, and not with what one notification says changed.

**A place past a song's real end is moved on from every time.** A song whose audio is shorter than the library says is moved on from when it runs out. Going back into the stretch it does not have used to be silence. It is now answered as the first time: a file moves on to the start of the mix or of the next song, and a Spotify song to where the plan has the next one come in. Both by the same rule, at most twice a second, so that a loop with nothing in it does not spin. The length of Spotify's copy is kept by track for as long as the page is open, so no start is sent for a place that Spotify is known not to have.

**Still so.**

- The five seconds between looks, as above: a planned pause can still stop music the listener has just put on.
- Closing the tab while a start is unanswered sends the last pause without waiting to hear. The DJ had just asked for the listener's music to be replaced, and there is no page left to hear the answer.
- A start that is lost on the way can arrive after Spotify has said it is quiet. If a file was due it has begun by then.
- Before Spotify has said how long its copy is, a start past the end of it is sent, and is moved on from at the first look, two seconds later. If Spotify has gone on to something by itself by then, that reads as the listener's choice, and the transport pauses.

## Amendment (2026-12-24): a loop on the Timeline

A DJ can mark a stretch of the set on the Timeline's ruler and have Play go round it. A Spotify song can be in that stretch. No command, scope or route was added. Two reviews found faults in the first version, which undid at every pass what the listener had done in Spotify. A third found nine more, among them a file that started over a Spotify song, a fourth ten, among them one more way to that, and a fifth eight, among them a loop that got stuck. This is how it works since 2026-12-25.

**A jump is one "play this track at this position".** It is what a press on the ruler sends, sent when the clock reaches the loop's end and Spotify has said that the music is still ours. What each pass sends depends on what the loop goes from and to:

| At the loop's end | At its start | Sent for the jump |
|---|---|---|
| a Spotify song | a Spotify song, the same or another | One play, at the start's position. No pause: the play replaces what is on. |
| a Spotify song | a file | One pause, early, as before any file (§4). The file waits until Spotify has stopped. |
| a file | a Spotify song | One play. |
| a file | a file | Nothing. |

Inside the loop the set sends what it always sends there. Setting, moving, turning on or off and clearing a loop send nothing by themselves, except when the playhead has to go to the loop's start. **A loop that is put behind the playhead is the DJ's own action.** Its one play is sent as a press, to the device on screen. It is the one action of the DJ's that Spotify is asked before, because what was pressed is not Play: music that the listener put on during a file is left on, with the usual message. When Spotify cannot be asked, the loop is paused, as before any other jump. Whose music it is, and what may be paused, goes by the same rules as everywhere in this record. When the listener takes over during a loop, the transport pauses and their music is left on.

**Spotify is asked before each jump.** A look every 5 seconds is good enough for a set. In a loop it is not: whatever the listener did since the last one was undone by the next jump. So every command that a loop comes to by itself, a play or a pause, waits for one more look, and is sent in the same moment as the answer arrives.

**This begins when the clock reaches the loop's start.** Before that the set goes by the set's rules, and no message speaks of a loop that is not being played. A loop further on, even one over files only, used to have every command on the way to it asked about: when Spotify could not be asked for just over a second, the set stopped minutes ahead with "The loop is paused". What starts exactly where the loop does belongs to the loop. A Spotify song there is asked about, and so is the pause for a file there. A stretch just before it in which nothing can be heard makes no difference.

- The answer is that our song is playing: the command goes. Paused, something else on, or closed: nothing is sent, and the transport pauses and says so, as at any other look.
- It is one question a pass for a loop inside one song, and one for every other command in the pass. Only one question is ever on its way, so a regular look that would still be out when it is time for this one is left out. It is taken to need as long as the slowest of the last five answers, and a second at the least.
- The question is sent as long before the jump as the quickest of the last five answers took, so the answer is there just after the clock reaches the loop's end. Until it is, the clock stands still at the loop's start and Spotify plays on a little past the end. An answer from before that is not gone by, and Spotify is asked again. The same goes for one that took over a second longer than the last, but only once: the second answer after the jump was due counts however long it took. How late that makes a pass is in the table below.
- When Spotify cannot be asked, it is asked once more, a second later: a connection that goes for a moment is back by then. When that fails too, nothing is sent and the transport holds: "The loop is paused, because Spotify could not be asked whether it is still playing the set. It may still be playing there. Press Play to go on." The same happens when there is no answer at all for 8 seconds, and then it says that Spotify "has not said". The 8 seconds begin again with every answer, also with the one to a play or a pause that was still on its way: a Spotify that takes 5 seconds for each is slow, and not silent. It may still be playing, because no pause was sent either, for the music could be the listener's.
- The clock waits at a jump, and never short of it. It is seen a tenth of a second early that a jump is due, and a clock that stopped there, with a start still on its way, never came to the loop's end. A loop that ended 0.3 to 1 second after a song had started hung on that when Spotify took two seconds to answer, and stopped with a reason that was not true.
- When the loop comes round before Spotify has answered for a pause just before its end, the play waits for that answer instead, and the pause is not needed any more.
- After a file in the loop, music that is not ours is found by the same question. The transport then says what to press, as in a set (the amendment after this one), and one press of Play starts the song.
- What the DJ presses in FlowGraph is sent at once, as before. So is every command of a set that does not repeat, but for a song after a file, what comes of an edit, and the pause at the end of the set (all in the amendment after this one). A mix heard on its own with its loop on does repeat, and asks.
- **Whether somebody pressed is passed in, and never worked out from where the clock is** (`MovedBy` in `lib/playback/plan.ts`). The clock is moved by a press (Play, Next, Previous, a place on the ruler), by an edit (also one that nobody made: a file that failed, a length that was found out), by the set itself (a song that is over, a loop that is put behind the playhead), or by time. While a question is out, only a press ends it. An edit keeps it and changes where the song will start. Before, a song that was trimmed at its start while Spotify was asked was sent without the answer, over the listener's music. A press of Play at the very place the clock waits at is a press as well, and starts the song.
- In a loop, Spotify is not put back in its place (§5) in the 10 seconds before a jump. The jump does that. Nor is it in the last 10 seconds of a set, for the reason under "When the set is over".

**How late the loop comes round.** Measured on the real transport against a stand-in for Spotify, for loops of 10 to 30 seconds. "Late" is by how much a pass was longer than the loop.

| Answers take | Late |
|---|---|
| the same every time, up to half the loop | Under 0.2 s, at every pass |
| the same every time, longer than that | By what two answers take beyond the loop: with 7.5 s in a loop of ten seconds, 5 s. The play and the question of a pass come one after the other. |
| 0.2 to 0.6 s, uneven | 0.25 s on average, 0.6 s at most |
| 0.2 to 1.2 s, uneven | 0.5 s on average, 1.2 s at most |
| 0.2 to 3 s, uneven | 1.7 s on average, 5.3 s at most |
| 0.2 to 7.5 s, uneven | 5 s on average, 14.6 s at most |
| 0.3 s, and from some moment on much longer | Up to two answers at the first pass, then up to one, for four passes at most. Then as in the first two rows. |

Uneven answers are not made up for. The question goes out by the quickest of the last five, so a slower one is waited for. Asking earlier would have the answer in hand sooner and would make it older, and what the listener did since would be undone (next paragraph). Late is preferred to that. While it waits Spotify plays on past the loop's end, so nothing falls silent, unless the song is over there too.

**What is left is 0.3 to 1.4 seconds of each pass, and more when Spotify is slow.** Spotify looks at its player, the answer comes back, the play is sent, and it gets there. What the listener does in Spotify between the first and the last of these is undone, once, by that play. If they pause again it stays paused. The tests hold it to these numbers (`playback-spotify-loop.test.ts`):

| An answer takes | Spotify looks after | A play gets there in | A pause is undone during |
|---|---|---|---|
| 0.3 s | 0.15 s | 0.2 s | 0.35 s |
| 0.6 s | 0.3 s | 0.4 s | 0.7 s |
| 1.0 s | 0.5 s | 0.5 s | 1.0 s |
| 1.0 s | 0.1 s | 0.5 s | 1.4 s |
| 3.0 s | 1.5 s | 0.5 s | 2.0 s |
| 5.0 s | 2.5 s | 0.5 s | 3.0 s |

It is the way back of the answer and the way there of the play, to the nearest tick. No question closes it, because each has the same way back. In a loop of ten seconds it is 3 to 14 % of the time with answers of up to a second, and up to 30 % with the slowest here. In one of a minute it is under 3 %, and 5 %. It is not capped: with a cap a loop would never come round at all while Spotify is that slow. A pause that a loop comes to has the same gap, and there it can stop music the listener has just put on.

**What is taken for the end of a song.** Spotify's reference does not say what the player answers when a track that was started this way is over: whether its place is back at 0, at the track's length, or missing. By the clock alone, a pause in the last seconds of a song was taken for its end, and a loop there started it again. Now a song that is not playing is over only when both agree: the clock is within 4 seconds of its end, and Spotify gives a place under half a second or at the track's length. Any other place, or none, is a pause by the listener. When another song is on, it is the listener's, always. If Spotify turns out to answer something else at a song's end, a loop up to that end stops and says "Paused in Spotify." It does not play over anybody.

**At most six plays a minute that nobody pressed for, so at least ten seconds of it heard.** Spotify takes up to a second to do what it is told, so in a short loop most of what is heard is the wait, and every pass is a command. Six a minute is a budget for everything that is sent without a press: going round, the next song in the loop, what comes of edits, and putting a song back in its place (§5). It is one budget for all of them together.

- It is counted in what is heard. A song with no audio to play is passed over, so a loop of 32 seconds with 2 of a Spotify song in it came round every 2 seconds.
- It goes up with the songs on Spotify that a pass starts, because each is played at every pass: ten seconds for each of them, so 20 with two, 30 with three and 70 with seven.
- That is six a minute on average. Where the songs start close together it can still be more in one minute, the end of one pass and the start of the next: three songs of a second each and a long one, in a loop of 40 seconds, came to eight. Such a loop has to be as long as it takes to be six, here 58 seconds. When more than six start within a minute of one pass, no length is enough and it is refused: "More than 6 of the 7 Spotify songs in this loop start within one minute, and Spotify is not told to play more often than that. Loop fewer of them."
- An edit waits for room in the budget ("What is pressed or edited while a song is on", below). Putting a song back in its place is what gives way. Before it is sent, the plays of the last minute and those that the clock comes to in the next are counted. When that would be more than six in any minute it is left out, and the song stays as far behind as it is until the next play. With a Spotify that begins every song 3.5 seconds late, a loop over three songs sent eight or nine a minute, and sends six.
- Spotify's copies can be shorter than the library says, so that a loop comes round sooner than it was allowed to. In a loop with such a copy the next one after six plays in a minute waits, with the clock standing still, for two seconds at the most. When it would have to wait longer, the loop stops and says why, in the words for a pass that is too short (below). It used to wait however long it took: a loop of six songs whose copies were all short was silent for 42 seconds of a minute, with the transport showing that it played.
- A loop in which every copy is as long as it should be is as long as it has to be, so by itself it never has to wait. When edits, corrections or other loops have used up the six, its next play waits for its turn as an edit does. The clock stands at the place that is to be played, and the song plays on past the loop's end. For more than two seconds that is said, once: "Spotify is told to play 6 times a minute at the most. The loop goes on in about 45 seconds, or at once when you pause and press Play." When the song is over in Spotify before that, or there is nothing on to wait with, as after a file in the loop, it is held: "The loop is paused, because Spotify is told to play 6 times a minute at the most. Press Play to go on from here." Turned off while it waits, the set goes on from there, as after an edit. The passes used to be counted by themselves: six edits, and then a loop of ten seconds, were 11 plays in a minute that nobody had pressed for.
- It is not stopped with the words for a pass that is too short. It used to be, after a few edits or loops in a row, with a message about a song that is over sooner when none was. A copy counts as shorter when it ends more than a quarter of a second before the loop needs it to.
- Whether a pass is too short goes by the plays since the clock came into the loop, and anew after a press. Its turn goes by all plays of the last minute that nobody pressed for. The one that was pressed for is counted in neither: Play can be pressed anywhere in a loop, and a loop is only as long as it has to be from its start.
- In a set that does not repeat, the songs' own starts are not held back. A set with seven short songs in a minute sends seven. The corrections are left out there by the same count.
- A shorter one is refused with the reason and what to do. When an edit makes a loop too short, or a file in it can no longer be played, the loop is kept and not played round, and the transport says why.

**A mix heard on its own goes by the same rules (ADR-0016 §7).** With its loop on, it repeats when it is long enough. One bar of a mix at 174 BPM with four on either side is 12.4 seconds, and with two songs on Spotify in it that was ten plays a minute. It is now played once, and the transport says why: "It plays once: with 2 Spotify songs in it, it has to be at least 20 seconds long to repeat." It is not refused, because it can be heard. When an edit makes a repeating mix too short, that is said as it ends: "End of the mix into Night Drive. It plays once now: with 2 Spotify songs in it, it has to be at least 20 seconds long to repeat." With Spotify at both ends the jump is one play and no pause, as in the table above.

**A pass that is too short stops the loop.** Spotify's copy of a song can be shorter than the library says, and then the loop comes round sooner than was allowed, at every pass. When a whole pass with Spotify in it lasted under the shortest allowed, the transport stops: "The loop has stopped. A song in it is over sooner than your library says, and what is left is under 10 seconds, which is too short with a Spotify song in it. Move the loop, or turn it off." A pass that was started in the middle, paused in, moved in or edited is not counted, but a wait of more than two seconds (above) stops those too. The stop goes by the same rule as a jump: Spotify is asked before it is paused. A mix heard on its own ends there as well, and the set is back where it was: "The mix does not repeat. A song in it is over sooner than your library says", with the rest as above.

**Pause and Play.** From a pause, Play goes on where it was, in the loop or out of it. A pause that comes just after the end of a pass, before the clock has been seen to go round, is a place at the start of the loop and not past its end. Only from a stop does Play go to the loop's start, unless the cursor is in the loop. Either is one play.

**An edit never brings music into a loop that was not in it.** The loop is on a stretch of music, and after an edit it is where that music is now heard. It starts where the song it started in is heard, and goes on for as long as its own music does without a break.

- Another song put between two that it runs over, or one of the two moved away: it is round the song it starts in, up to where that goes out. By its two ends alone, a loop of 22 seconds had become one of 222, over songs nobody had looped.
- The song it starts in taken out, as with the outgoing one of a mix: it is round what is left, which is the next song's part of it.
- Nothing left: it is gone, and does not move on to the next song, which nobody looped and Spotify would be told to play.
- While a mix is heard on its own, the place that the set goes back to is taken along in the same way, so that Play is in the loop then as it was before.

The tests make 1,500 runs of random edits over files, and as many while a set with Spotify songs plays, and hold each edit to this.

**Undo gives the old loop back.** It leads back to a set that there has been, and the loop is what it was in that one, whatever has been done to it in between: a mix, a trim, a move, or a song taken out. The playhead is put back with it when nobody has moved it since, and after a Stop the cursor is.

**Its end belongs to the song heard just before it.** A loop up to the end of a song ended where the next one began, and went with the next one: moved to the end of the set, that stretched a loop of 16 seconds to minutes. Now it ends with its own song, whatever comes after that. When it ends in a mix, it goes with the song it started in for as long as that one is heard. A loop in the second part of a split song stays where it is when the two are joined, because the first part has that music now.

**It is approximate, and says so.** The clock goes back at the right moment and the music follows when Spotify gets there, so a loop set on bar lines does not stay in time with the bars. The transport says "Approximate: Spotify takes a moment to jump back." beside the loop. The clock goes round by the time that has passed, so the delay does not add up from pass to pass.

A loop of files alone is on the audio clock and is exact (ADR-0016 §8). A loop with a Spotify song in it goes round on the page's clock throughout, the files in it included, because they have to wait for each other.

**Still so.**

- A set that does not repeat goes by the look every 5 seconds, as above, so its planned pause before a file can still stop music the listener has just put on.
- With Autoplay on, Spotify goes on to a song of its own choosing when ours is over. In a loop up to the very end of a song, an answer that is later than usual by more than Spotify's own delay finds that song on. It cannot be told from the listener's, so the transport pauses, and says that Spotify is playing something else. A loop that ends a second before the song does is not affected.
- Six a minute is what is sent without a press. Every press of Play or on the ruler is one more.
- A pause that is undone, for as long in each pass as the table above says.
- With answers now quick and now slow, a loop is late by about as much as they differ.

## Amendment (2026-12-25): a set that comes to Spotify from a file

While a song of ours is on, Spotify is looked at every five seconds (§5), and a listener who takes over is found. While a file played it was not looked at at all. A DJ who put on their own music in Spotify during a file had it replaced when the set came to its next Spotify song, and nobody had pressed anything. FlowGraph never replaces music it did not start. The rules below are decisions the owner may change.

**Before a song that the set starts by itself, after a stretch with none of ours on Spotify, the player is looked at once.**

| The player | What happens |
|---|---|
| Nothing is playing, or Spotify is not open | The song is sent for, as before |
| Our own song from before the file, which was paused less than five seconds ago | The same: Spotify can be late to say that it stopped |
| Anything else is playing, and still is when the clock is at the song | No play is sent. The file plays to its end, and the set is held at the start of the song: "Spotify is playing something else. Press Play to play Night Drive there." |
| The look failed, or was not answered in time | The song is sent for. A set that was playing from files does not stop because Spotify could not be asked. |

- **Play is the DJ's word.** It starts the song at once, over whatever is on. No press is ever asked about: not Play, not Next, not a place on the ruler.
- **The message stays up while the set is held**, because nobody pressed anything and it must not be missed. It goes when that is over in any way, and not only when the set plays again: after a Stop, after Next, when the song is taken out or another put in its place, and when another set is opened. What it says to press for would be something else then. The same goes for every other message that the transport is held with, with two exceptions. "Spotify did not pause." and "Spotify may still be playing." are about music that is still on, so they stay until the set plays. The messages about devices go by their own rules (the amendments after this one).
- **"There" is the device the music is on.** A Play names the device that is known, and the listener's music can be on another. So the device list is read once when the set is held for it, and one press is enough.
- **A song that the listener has put on again is theirs**, also when the set played it before the file. When it is the very song that is due, by Spotify's id for it, or by its title and artist while that is not known, the message is "Night Drive is already on in Spotify, and the set did not start it. Press Play to go on with the set there."
- **The song is not late for it.** The look goes out two seconds ahead, or half a second more than the slowest of the last five answers took when that is longer, and eight seconds at the most. The answer is there by then, or it is not waited for.
- **Only a fresh answer holds the set.** Something else was on when Spotify was asked ahead of the song, and by the time of the song it can be over. So Spotify is asked once more when the clock is there, and the clock waits for it as it does without a warning. When this second look fails or takes too long, the first word stands and the set is held.
- **Without a warning the song waits for the answer**, for two seconds at the most from when the clock is at it. A file that fails in the middle, or that is taken out while it plays, has the set at the next song at once. The two seconds hold however slow Spotify has been: more patience than that is only for asking ahead, where nobody hears it. It used to be up to seven seconds of silence.
- **An edit while the song waits changes where it will start, and not what was asked.** Only a press sends it without the answer.
- It goes for a mix that is heard once on its own, too, and for a set on its way to a loop. A loop from its start on, and a mix that repeats, ask before every command already, and hold when Spotify cannot be asked. That has not changed.
- Between two songs on Spotify nothing was added. The look every five seconds is what there is.

**What it costs** is one read for each change from a file to Spotify, and two when something else is on. A set that is all files sends none. In 3,600 random sets of files and Spotify songs of 3 to 60 seconds there were never more than 14 reads in a minute, with the one at the end of the set (below), and there had been 13 before. That is what was measured on those sets, and no limit. A review found 20 with files and Spotify songs of three seconds in turn, and 31 with files of one second between the songs.

The songs' own starts are not held to six a minute in a set, as the amendment before this one says of short songs. A set of songs of a few seconds is the DJ's own doing, and it is over soon.

**What is left.** The listener can still put something on after the look. That is replaced, once, by the song. It takes the two seconds, less the time until Spotify looks at its player, and then the time until the song is there. The tests hold it to that (`playback-listening.test.ts`):

| Spotify looks after | A play gets there in | Their music is replaced during |
|---|---|---|
| 0.15 s | 0.2 s | 2.1 s |
| 0.5 s | 0.5 s | 2.0 s |
| 0.1 s | 0.5 s | 2.4 s |

A loop has a gap like this at every pass, and there it is worth asking as late as can be. Here there is one for a whole song, and being ready for a slow first answer is worth more: after a long stretch of files the server may have to renew its access first. When that answer takes longer than two seconds all the same, the song is sent for without it, and the next look goes out that much earlier.

### What is pressed or edited while a song is on

Two reviews of this part found that the transport could play with nothing heard, and that it could leave out most of a song. **A set that says it is playing is heard, or something that will be heard is on its way.** When a rule forbids sending it, the set is held with the true reason, and Play goes on from there. This and the four rules with numbers in them, which are the half second between presses, the hold when the six are used up, the time that the question goes ahead of the end, and what is said when, are decisions the owner may change.

- **A press is never dropped.** Only one command is on its way at a time. A DJ who presses Play, then chooses another device, Pause and Play while Spotify still has to answer the first, was left with the song on the old device to its end: the pause was forgotten, and the song counted as being where it should. Now a start that was paused before it was answered does not count for the next Play. That one is sent when the first is answered, to the device on screen. When the first is refused, the second is refused with it, and the reason is on screen.
- **A press is carried out whenever the DJ could tell the difference.** That is always when another device was chosen since the song started (a song that the DJ has moved in Spotify itself stays there), and otherwise when the place asked for is more than 0.35 seconds from where the song is. Only a press for the same place on the same device sends nothing. The limit used to be 1.5 seconds for a press as well: "Play from here" with the phone chosen left the song on the computer, and one beat back at 120 BPM did nothing at all. Each such press is one play. It is the DJ's own and not in the budget of six a minute.
- **Many presses in a row are two plays a second.** The first is sent at once, and the next no sooner than half a second after it. What is sent then is the place that is wanted by that time, so the newest press wins and the last one is always sent. A Pause goes at once, and a press that has not been sent yet is taken back by it, or by one that returns to where the song is. When the song that was pressed for is not on, the clock waits until the press is sent, so that the song starts at the place that was pressed for and no part of it is left out. That is for the half second, and also for as long as Spotify still has to answer what it was told before: Next twice in a row with answers of 1.5 seconds used to start the second song 1.0 seconds in. When Spotify has said nothing for 8 seconds by then, the set is held: "The set is paused, because Spotify has not answered. Press Play to go on from here." An arrow key held on the cursor for ten seconds used to be as many plays as Spotify answered, 101 with answers of 0.1 seconds, and is 21. After a Stop the next Play is a first one again.
- **An edit is no word on what is on in Spotify.** When an edit has Spotify do something else than it does, which is to play the song from another place, to play another one, or to pause, it is asked first. What the listener has paused, moved to another device or replaced since the last look is seen then, where it used to be undone. A set goes on with its next song, or with the song in its new place, when Spotify cannot be asked or has not said in two seconds, as above. A pause is not sent without an answer. It is waited for as long as in a loop, which is 8 seconds, and the song plays on for that time. A file that is due waits with it.
- **Edits in a row are gathered, for a song that is to play on from another place.** They are asked about, and carried out, once there has been no other for 0.7 seconds. A key that is held down begins to repeat after half a second or so, and then goes on many times a second, so it is one question and one play, at its end. The song plays on where it was meanwhile, and the clock goes on with the edits. An arrow key held on a clip's edge used to be a play as often as Spotify answered, up to 150 a minute. That goes on for as long as the song is heard where it was, and the rule for its end is below.
- **The set's own next song is never an edit.** When the clock comes to it, it is sent for by the rules it always had, also when a press or a start is still being answered, when an edit is waiting, and when the six a minute are used up. Neither is an edit that leaves what is heard here as it was: one somewhere else in the set, or one that moves the clock along with the song. **An edit that moves where the set is in the song is one, whatever else stays as it was**, so it is asked about and counts in the six. A song in a loop that is trimmed at its end, to before the playhead, sends the clock to the loop's start. That was not taken for an edit, and it played over what the listener had put on. The next song used to be gathered as if it had been edited in. A press half a second before it made it 2.3 seconds late in place of 1.0, a key held on a song further on kept it from starting, and with the six used up it never came: the transport played and nothing was heard.
- **When the song is over where it was, it goes on from where the set is, at once.** That is seen coming, from the length of Spotify's copy, so the question is asked while the key is still held, and the play counts in the six. The set used to go to the end of the song then, as when the song itself is over: an arrow key held for eight seconds near the end skipped 58 seconds of it.
- **When there may be no more plays by then, the set is held at that place**, and one message says why and what to press: "The set is paused, because the song had about 3 seconds left where it was before your edit, and Spotify is told to play 6 times a minute at the most. Press Play to go on from here." That is while the song is still on, because Spotify has to be asked and told in time for it not to go on to a song of its own. The slower it answers, the more is left. Only when the song has run out does it say "the song is over where it was before your edit". The six are a hard limit for what comes of edits, and nothing is ever sent as a seventh. So a song that an edit brings under the playhead during a file, or in a silence, has the set held in the same way when they are used up. Room that comes within two seconds is waited for.
- **An edit that could not be heard before the set's next command is not sent**, because it would only make that one late. That is when the next command is nearer than the slowest of the last five answers took, or than two seconds when nothing is heard until then.
- **What comes of edits is nobody's press, and counts in the six a minute.** When they are used up, or needed for what the clock comes to in the next minute, the song plays on where it was until there is room. For more than two seconds that is said, once, and it says what comes first. Each message begins "Spotify is told to play 6 times a minute at the most.":

| What comes first | What the DJ is told |
|---|---|
| There is room for one more play | "This edit is heard in about 12 seconds, or at once when you pause and press Play." |
| The next song, or the end of the set | "This edit is not heard before the next song starts. Pause and press Play to hear it now." |
| The next pass of a loop | "This edit is heard the next time round, or at once when you pause and press Play." |
| The song is over in Spotify, where it was | "The set is paused in about 25 seconds, before the song is over in Spotify. Pause and press Play to hear this edit now." |
| There is room for a loop's next play | "The loop goes on in about 45 seconds, or at once when you pause and press Play." |
| The song that plays on past a loop's end is over | "The loop is paused in about 25 seconds, before the song is over in Spotify. Pause and press Play to go on now." |

  It used to be the first one always, with 52 seconds for a song that was over after 44, or with the time to the next song for a number.
- **Just after a start Spotify can still say what was on before.** So for two seconds from the answer to a start, a look counts only when it says that our song is on or over. For anything else Spotify is asked again when the two seconds are over. They used to be counted from when the start was sent, so with a start that took 1.8 seconds an edit soon after it stopped the set with "Spotify is playing something else".

### When the set is over

**Only a press of Pause or Stop pauses Spotify without a question.** A set also ends at its end, when its last song is taken out or trimmed to before the playhead, and when another set is opened. Music that the listener had put on since the last look was paused then. Now Spotify is asked first, as before a loop's pause, and only what is ours is paused.

- At the end of the set the question goes out ahead, by half a second more than the slowest of the last five answers took, and by two seconds when there has been none. The answer that our song is on is good until the pause is due, so the pause goes out on time, and it is one more read for each set. It used to go by the quickest of the five, and an answer that was about a second slower than that came too late: Spotify's own next song stayed on after 14 of 60 sets with answers of 0.3 to 1.5 seconds, with nothing said. That is 0 of 60 now. With answers that jump between 0.3 and 2.5 seconds it was still 6 of 120, and the DJ was told each time.
- When the answer is even later than that, our own song plays on past the end for as long as the answer takes and no longer. The question that is out by then is the one that is gone by.
- **Nothing is put back in its place (§5) in the last 10 seconds of the set.** With answers of a second, the question ahead of the end found a song that the listener had moved a little, and it was played again about a second before its end, and heard for up to 1.2 seconds past it. A song that is a few seconds out of place there is better than a play. Before the next song of a set it is still put back.
- The price is that the answer is older when the pause goes. What the listener puts on after Spotify has looked, and before the pause, is paused once. That is under a second with quick answers, and as long as an answer takes with slow ones. An edit that ends the set has Spotify asked anew, because nothing was asked for that end.
- When our song is over by then and something else is on, that may be Spotify's own choice or the listener's. It is not paused, and the DJ is told once: "Spotify is still playing something that FlowGraph did not start, so it is left on. You can pause it there."
- When Spotify cannot be asked, or does not say that our song is on within two seconds of its start, nothing is paused, and the DJ is told which song it is about: "Spotify may still be playing Night Drive, and could not be asked. Pause it there." That stays up until the set plays, like the other messages about music that is still on. Nothing else would show that a song of ours plays on after the end of a set.
- That message can be about a song that is not on any more, because FlowGraph could not find out. It is not shown for one that has run out by itself by then, when Spotify says that it is quiet.

## Amendment (2026-12-24): devices, and a Play that has none

The first Play on a real account failed four times with "Spotify is not open anywhere on this account", and nobody could tell why. Four different situations ended in that sentence, and nothing was written down about which it had been. The DJ believed they were connected, and they were: the connection and the open app are two things, and the sentence did not say so.

### What Spotify is sent and asked

This is all of it. Nothing else goes to Spotify for playback.

| | Request | When |
|---|---|---|
| Sent | play this track from this position, optionally on a named device | Play, and every jump, change of song or pass of a loop that lands on a Spotify song |
| Sent | pause | Pause, Stop, the end of a set, a file that is due |
| Read | the player's state | §5; and before a song starts by itself on a device that has been waited for, by the app and again by the server (the last amendment); and once before a song that a set comes to after a file, before what an edit makes of the song that is on, and before the pause at the end of a set (the amendment before this one) |
| Read | the device list | when the web app asks for it (the next amendment says when); after a Play that was refused; before a Play that names a device Spotify has not spoken of for a minute; before a Play that names none, to decide where it goes |

Nothing moves playback from one device to another, changes the volume, or touches the queue. No scope was added.

### What the reference says about the assumptions

Spotify's Web API reference was read again on 2026-12-24, in its general and its Personal-tier edition. They say the same about the player.

| Assumed | The reference | Now |
|---|---|---|
| A 404 with `NO_ACTIVE_DEVICE` means nowhere to play | **Silent.** Play and pause list 204, 401, 403 and 429. A 404 is not listed for them, and the only `reason` documented anywhere is `QUOTA_EXCEEDED`. | Kept. Listeners' reports show this body. The log records the status and the reason. |
| A 404 "Device not found" means a named device has gone | **Silent.** | No longer relied on alone. After the refusal the device list is read again, and a device that is not in it has gone, however Spotify put it. |
| A 403 with `PREMIUM_REQUIRED` means a free account | That Premium is required is stated. How a refusal says so is not. | Kept. |
| An open, idle app is in the device list | **Silent.** It says only that "some device models are not supported" and are left out. [Listeners report](https://community.spotify.com/t5/Spotify-for-Developers/v1-me-player-devices-returns-empty-array/m-p/5224904) an empty list with the desktop app open, until something was played in it. | An empty list is no longer called "not open". |
| A restricted device can be the one to play on, if it is active | **Wrong.** A restricted device accepts no Web API commands. | It is never picked. When the active device is restricted and Play is refused, the command is aimed at another as if none were active. |
| A command can be aimed at a listed device that is not active | Not said either way. `device_id` is "the device this command is targeting". Moving playback is a request of its own, nowhere called a condition, and the order of two player requests is "not guaranteed". | Kept, with nothing sent first. When Spotify will not wake the device the DJ is told to play something on it, and the log shows it. |
| An unreadable device list means no devices | (Ours, not Spotify's.) | **Wrong.** It is now a failure of its own. |

### A Play with nowhere to go says which

Still a 409 with a sentence. Beside it, `code` says which case it is, and `details.devices` what Spotify listed.

| `code` | When |
|---|---|
| `no-device` | Spotify lists nothing for the account. Closed, open under another account, or idle and not listed: Spotify does not say which, so the sentence covers all three. |
| `device-unusable` | The device this Play named, or every device when it named none, takes no commands from other apps. |
| `device-gone` | The device this Play was going to is not there any more, and another one is. With none there at all it is `no-device`. |
| `no-active-device` | Spotify says it has no active device, and the list does not explain it or could not be read. Also when it turns down a named device that is listed and idle, in words we do not know. |
| `device-not-chosen` | The Play named no device, and none that is open is one to start on without asking (the last amendment). Or nobody pressed Play and the list could not be read. |
| `in-use` | A song that has waited was about to start by itself, and Spotify is playing something (the last amendment). |

A 404 that is in none of the words we know is not taken to be about the track until the list has been read. With no active device in it, or with the named one gone or idle, it is one of the cases above. Otherwise, or when the list cannot be read either, the track is what is missing.

The other refusals (no connection, no permission, no Premium, a track Spotify does not have) are as they were and carry no code. A 503 has `details.retryAfterSeconds` when Spotify is to be left alone for a while. Device names are in `details` and not in the sentence, because the sentence is also written to the log.

### What Spotify said is written down

One line in the API log for every Play or pause in which Spotify turned something down, just above the line for the request itself:

```
[2026-12-24T12:44:18.410Z] Spotify player command failed: {"command":"play","case":"no-device","refused":[{"request":"play","device":"active","status":404,"reason":"NO_ACTIVE_DEVICE","wording":"no active device"}],"deviceCount":0,"devices":[]}
```

- `refused` has each request that was turned down, in order. `status` is null when Spotify did not answer. `reason` is Spotify's, when it is shaped like a code. `wording` is which of the sentences we know it used; an unknown one is null, and is not quoted.
- `devices` has each device's type and flags. `deviceCount` is null when the list was not read, which is not the same as 0.
- "recovered" in place of "failed" means that the DJ got what they wanted: an idle app was woken by naming it, or there was nothing to pause. That line is what will confirm the assumptions above.
- There is no token, account, device name or id in it, and none of Spotify's own text.

### The DJ can choose a device, by a name of ours for it

`GET /v1/integrations/spotify/player/devices` lists the open devices: name, type, whether it is active, whether it takes commands, and a `ref`. `defaultRef` is where a press of Play goes with none chosen: the active device, else a computer. Without either it is null, and the DJ is asked. Play takes an optional `deviceRef`.

`ref` is a digest of the workspace and Spotify's id for the device. It is not the id itself, although the id is no secret of the kind the token is:

- The rule so far, that Spotify's identifiers for the listener's hardware stay on the server, holds without an exception to remember.
- Nothing that comes from the browser is put in a request to Spotify. A `ref` is only compared with the devices Spotify has just listed for this account.
- Nothing has to be stored for it to hold. The same id gives the same `ref`, after a restart as well. What each `ref` last stood for is kept in memory, so that the list is not read before every Play (the last amendment).

A device that is named is used or the Play fails. It is never swapped for another: sound from a speaker nobody asked for is worse than a sentence. For the same reason nothing is sent when the device is not in the list.

This replaces "Choosing the device in FlowGraph" under Deferred, and the last point under Consequences that the refusals carry no code, as far as devices go. The API has it here, and the transport in the amendment after this one.

### Still not known

- What the owner's four failures were. The next one will be in the log.
- Everything marked silent above, until a real account has shown it.

## Amendment (2026-12-25): what the DJ gets when there is no device

The amendment before this one made the server say what is missing. This is the other half: what stands on screen, what can be done from there, and the device that Play will use.

### One message

Four failed presses of Play stood on screen as a pile of the same sentence. That was not Spotify's doing: every announcement was a card of its own, and moving the cursor beside "Loop off." filled the corner as well. The rule is now the region's, for every message there is (`lib/status-cards.ts`):

- **A failure is one card.** When the same thing fails again the card stays where it is and says how many times: "Failed 4 times". Counted, and not only refreshed: a card that did not change would leave the DJ wondering whether the press did anything.
- **An ordinary message takes the place of the one before it.** Messages said in the same moment stay together.
- Everything is still read aloud, a repeated message too.

A start that fails also takes back "Playing Friday from the start.", which was said when it was pressed and is not true.

### The way on, under the message

The message is the server's sentence with, when Spotify gave a name, "FlowGraph is connected as Ada Vale." An app that is open under another account is one of the things `no-device` can mean, and only the DJ can see it. Below it:

- **Try again** is Play again, from where the transport is.
- **Open Spotify** is a `spotify:` link, which the operating system hands to the app. A browser cannot be asked whether anything answers to it, so **Open the web player** is always beside it. Neither is a request to Spotify's API.

When Play began at the song, the transport goes back to where it began, and not to where the clock had got to when the answer came. Nothing was heard of those tenths of a second. A set that gets to such a song by itself is held a few tenths into it: to move a transport that is paused is to move the place Stop goes back to, and that is not the app's to change.

### Waiting for a device

After such a failure the app looks for a device, and starts the song when one appears: "Spotify opened on Ada's MacBook. Playing." On which device it may do that, and what it asks first, is in the amendment after this one.

| | |
|---|---|
| Pace | One read of the device list every 5 seconds |
| Limit | 3 minutes from the press of Play, so 35 reads at the most |
| When a read is turned away | The gap doubles, up to 40 seconds, until one is answered. When Spotify said how long to wait, it is at least that. |

Spotify counts an app's requests over the last 30 seconds and does not publish how many are too many. Five seconds is what the transport already asks at while a song is on (§5), and nothing is on while this waits, so waiting is never heavier than playing. Three minutes is enough to find a phone and sign in on it.

A device counts as having appeared when it was not in the list at the time of the failure, or was in it idle and is active now. One that was listed and still is, the same way, is not tried again: it would fail as it did before, every five seconds.

The song starts by itself, so it has to be a song somebody asked for. The wait is over when:

- its message leaves the screen, or the DJ presses **Stop waiting**;
- Stop is pressed, the cursor or the set is changed, or another song is under the cursor;
- anything else is played;
- Spotify access was withdrawn, or the DJ is signed out.

If the app's own start fails, it goes on waiting for what is left of the three minutes and no longer. Not waited for: Spotify closing while a song is on. That is something the listener did (§5), and opening it again an hour later is not a wish to hear the set. The transport is held with "Spotify is no longer active on any device. Open it, then press Play."

A loop is no exception. Spotify is asked before each jump, so one that was closed during a pass is found then: there is that message, no wait and no next pass. Only when it closes between that answer and the jump does the pass's own play find no device. Then it is as after any other Play, with one message and one wait.

### Where Spotify will play

For a set with Spotify songs the transport says "Spotify: Ada's MacBook" or "Spotify is not open" before Play is pressed. While Spotify is playing, the credit with its link says it instead (§7).

The list behind it is read when the workspace opens, when the window gets the focus again, when the DJ opens the choice of devices, after a Play that failed, and after one that started on another device than the one shown. There is no timer. A set that is played from files alone shows none of this and asks nothing.

The DJ's choice holds until they make another, also while that device is gone from the list. It lives as long as the page does, and is not carried over to another account.

### Left as it is

- The transport is on screen over the Timeline, and in the other views once something plays. In the Graph and the List a stopped set does not show where Spotify will play.
- The store of messages still holds three, and a fourth pushes the oldest out before the region sees it. With three different failures up, one that repeats can cost the DJ another. The place to change that is `pushMessage` in `state/workspace.ts`.

## Amendment (2026-12-25): the app starts nothing that was not asked for

An independent review of the two amendments before this one found ten faults, two of them serious: the wait could start the set over music the DJ had just put on, and it could start it on a device they had not chosen. All ten were reproduced or confirmed before they were changed. What follows are decisions, made where the review left a choice, and the owner may change them.

### The wait never starts over other music

A device that was idle and is active now counts as having appeared. Playing something on it is how that happens, and "Play any song in the Spotify app for a moment" is what the DJ had just been told to do. So before the wait starts anything it reads the player:

| The player | What happens |
|---|---|
| Nothing is playing, on any device | The song starts |
| Something is playing on the device | "Spotify is ready on Ada's MacBook and is playing something else. Press Try again to play the set." |
| Something is playing on another device of the account, which would fall silent | The same, and it names that device |
| The read failed | The same: it did not say whether it is playing something else |

In the last three the wait is over. There is one press to go on, and what is pressed is not asked about: Try again and Play replace what is on, as they always have. The sentence takes the place of the one about the device that was missing, which is not true any more.

The transport, the choice of device and the time are looked at again after the answer. A Stop, another song, another device or the end of the three minutes in the meantime means that nothing starts.

**Two tabs do not start one over the other.** Both see the device appear, and for a moment after the first one's start Spotify does not say yet that anything is on. A start that nobody pressed is therefore made only by the tab that has the turn, a lock that the browser keeps for all tabs of the app (Web Locks), until ten seconds after the song was sent. The other rests, and says so. A press takes the turn from whoever has it. Two browsers, or two computers, do not know of each other: there the read of the player is all there is.

### The wait starts only where the DJ would expect it

| | Starts by itself on | Offers, with a button |
|---|---|---|
| A device was chosen | that device | another one, when the chosen one is gone or takes no commands |
| None was chosen | the device the set was on or was shown to go to; when there was none, the only computer that is open | a phone, a speaker, a TV, another computer, or anything else that appears |

The second row is as the last amendment has it.

"Kitchen speaker is open. Play there?" Saying yes makes it the choice. The wait goes on beside the offer, and the offer goes when its device does. What was chosen is read when a list arrives, not when the wait starts, so choosing a device during the wait works.

**The choice holds until the DJ makes another.** Moving the song in the Spotify app is making another (the next amendment). Until now the choice was dropped when the device was gone from the list, and the next Play went to whatever Spotify had. Now the transport says "Spotify is not open on Ada's phone", Play names the phone and is refused with `device-gone`, and the devices that are open are offered. A device that takes no commands any more is said to be that, and not closed; it stays the choice as well.

Spotify does not promise that a device keeps its id. One that comes back with a new one is another device to us, and costs the DJ one press.

### It plays where the screen says

The transport showed the device from its last look, and a Play with no choice made went to whichever was active by then. Now every Play names the device that is shown. If that one has gone the server refuses, and the DJ is asked.

- It cost one read of the device list before each start. The next amendment does without it nearly always.
- When nothing was known to be open nothing can be named. The server decides then, by the rules of the last amendment. Wherever the song starts that the screen did not say, the DJ is told: "Playing on Ada's phone."
- A song that the DJ moves to another device in Spotify is followed there, for the songs after it as well. The transport's look at the player (§5) sees it, and `device` in that answer has a `ref` for it. The next amendment has the rule.

**Only a choice has a tick.** The device that Play goes to without one says "Default". It could not be chosen before: it was ticked already, and pressing it did nothing.

### Spotify is left alone for as long as it says

- `Retry-After` is kept on the server for each workspace. Until it is over, reads of the player and of the devices are answered from it, with a 503 and the seconds that are left, and nothing is sent. That covers every tab. When Spotify does not say how long, it is 30 seconds, and 5 minutes for a quota that is used up.
- Play and Pause are still sent, and so is the read of the devices that a Play needs. A press is worth that, and a Pause that is held back would leave music on. A 429 to one of them counts for the reads after it.
- The browser has the seconds too. The wait looks again when they are over, and not before.
- A window that gets the focus reads the list only when the last read was five seconds ago or more, and not while Spotify is to be left alone. After other failures the gap doubles, as in the wait.

Spotify counts requests for the app and not for a listener, so a limit met in one workspace holds for all. It is kept for each workspace for now: with one owner that is the same thing.

### Three minutes are three minutes

The limit was measured with a clock that may stand still while the machine sleeps, and was looked at only by a timer. A laptop opened in the morning could start last night's song. The time that has passed is now what the time of day or the page's own clock says, whichever is more, and it is looked at when a list arrives and again when the player has answered.

### When waiting ends, it says so

- Spotify access that was withdrawn, or a DJ who is signed out, ends the wait with the reason. So does any other 4xx except 408 and 429: asking again changes nothing. A 408, a 429, a 5xx and no answer at all are waited out.
- "Not waiting for Spotify." is on the card and is read aloud, whichever way the wait ended, and also when the message was dismissed. The last that was heard is that the song would start by itself.
- **Stop waiting** and **Play there** disappear when they are pressed. The keyboard is then on **Try again**. Left on nothing, the next press of Space was Play.

### Still not known

Nothing here was tried on a real account. In particular: how long after a start Spotify says that it is playing, for which the ten seconds are a guess on the safe side; and whether the page's clock stands still in sleep on the owner's machine, which no longer matters.

## Amendment (2026-12-25): a set plays on, and follows the DJ

A second review found that naming the device in every Play had broken two things that worked before it. Both are decisions the owner may change.

### A set does not stop because the device list cannot be read

A Play names its device by `ref`, and the server read the list to find the id behind it. One failed read at a change of song stopped the set.

The server now keeps, for each workspace and in memory only, which device each `ref` last stood for. It learns that from every device list and from every answer about the player, which a set that plays asks for every five seconds anyway.

| Spotify last spoke of the device | A Play that names it |
|---|---|
| less than a minute ago | goes to it, and the list is not read |
| longer ago | reads the list first. When that fails or takes over 2 seconds, or Spotify is to be left alone for a while, it goes to the device as it was known |
| never, or it was not in the last list | reads the list, and fails when that does |

The table is out of date: the amendment on a list that leaves a device out has the rule that replaced it.

- What is on screen is still where it plays. If the device has gone or takes no commands any more, Spotify refuses the Play, the list is read then, and the DJ is told which it is.
- The id still goes to Spotify and to nobody else. It is not in an answer, not in the log and not in the database. A restart of the API forgets it.
- A loop of ten seconds with a Spotify song in it took 30 requests a minute, 6 of them lists. It takes 24, and none of them is a list.

### Moving the song in Spotify is the DJ's newest word

A song that was moved to the phone in the Spotify app was pulled back to the MacBook: by a loop's jump, by a correction of its place, and by the next song after one failed read. The next Play went by the device list, and that was older than what the player had just said.

- The device that the player's answer names for our song is the one the next Play names. It counts from the moment the answer is there, without a request more.
- It counts over a device that was chosen in FlowGraph as well. The move is newer than the choice, so the choice follows it. A device chosen here after that is newer again.
- It is said once: "Playing on Ada's phone." So is a song that Spotify put elsewhere than it was sent, at the first look after the start.
- Only our own song counts. Where the listener's own music is on says nothing about where the set goes.
- When the set is not playing, nothing of ours can be moved. Then a device list that has another active device is the newest there is, and the transport shows that one.

## Amendment (2026-12-25): a start that nobody pressed

The same review found that sound could still start on a device the DJ had neither chosen nor been shown. A set that came to its first Spotify song by itself played on whatever was open: a speaker in the kitchen, or the phone that somebody was listening to. The rules below are decisions the owner may change.

### Every Play says what it comes from

`startedBy` goes with it. The browser knows it, and the server decides by it where the song may go.

| `startedBy` | What it is | With no device named it goes to |
|---|---|---|
| `press` | The DJ pressed Play, a place on the ruler, Next, Try again or Play there | the active device, else a computer |
| `set` | A set that is playing comes to the song: from a file, from another song, at a loop's jump | the only computer that is open, while no other device is the active one |
| `wait` | A song that found no device, now that there is one | (always names one) |

Left out, it is `press`.

A named device is used or refused, as before. What changed is what gets named:

- A press names the device on screen.
- A set that goes on names the chosen device, or else the one it was last on, also when a list has left that out since (the next amendment). A device that was on screen when the DJ pressed Play counts as that, also when the first Spotify song is an hour away. The DJ saw it and pressed. When the app was still looking for a device at the press, the one it then shows counts.
- A press with no device on screen forgets where an earlier set was. That device was not what the DJ saw.
- When there was none of those, nothing is named and the table decides.
- A press counts for the song that it was for, and for ten seconds. After that the same song in the set is a start that nobody pressed. Starts that the app makes by itself are never a press.
- A loop that is set or turned on behind the playhead is a press for the song at its start (see the loop's own part above for the question that goes before it). One around the playhead or ahead of it is not, and neither are the loop's jumps.

**Nothing else is started on.** The server answers `device-not-chosen` and the set is held: "The set is paused here. It is not clear on which device Spotify should play, so nothing was started. Choose a device for it." The device that is open is offered below it. **Play there**, or a choice where the transport says "Spotify: no device chosen", goes on from there with one press.

The only computer is started on because it is the common case: the DJ opens Spotify on the machine they sit at. Not while another device is the active one, because a start on the computer would silence what is on there.

**When nothing is listed, or the list cannot be read, a press still plays.** It goes to Spotify with no device, which is the one that is active, and the DJ hears of it at the first look at the player. Spotify leaves some models out of its list and may be playing on one, so an empty list is not the last word for a press. When Spotify then says that nothing is active, the answer is `no-device` or `no-active-device`, as before.

A start that nobody pressed is held in both cases, with one exception. When the song before it was started that way, and nothing that Spotify said since could be named in a Play, the next one goes the same way. That is so when neither the list nor the player could be read, and when the device has no id (the next amendment). The DJ hears the set on that device, and a set that plays is never stopped because of what a list does not say.

### The wait goes to a device that was known, and asks about any other

- Another computer than the one that was on screen is offered, not started on. So is either of two that are open.
- After a Play that failed, choosing a device that is open and was not tried starts the song on it. Nobody has to press twice. When nobody can say which one was tried, the chosen one is.
- After `device-not-chosen` the wait says "The song starts on the device you choose, or by itself when it is ready on a computer." Once the wait is over it says that it is, and a choice starts nothing.
- The app's own try on the device that came back is not a press. What is on screen at that moment, such as a phone that is the active one, does not become the set's device.
- "Spotify is ready on Ada's MacBook … Press Try again to play the set." means that device. **Try again** goes there, also when the phone is the active one by then, unless the DJ has chosen another since.
- An offer keeps its device for as long as it is listed. The question does not change under the DJ's finger when the list has another order.
- The device that Spotify calls the active one "is active in Spotify" and not "is open".
- A choice made while Spotify is being asked does not end the wait. The song goes on waiting for that device.

### Three looks before the song that waited

The listener can put something on between the app's look at the player and the song. The gap was as long as a read of the device list, and Spotify may be late to say that something plays.

1. The app reads the player when the device has appeared.
2. When the device was already the active one, somebody has just used it. The app reads the player again a second and a half later.
3. The server reads it once more, after the device list and right before the song. When something is on it answers `in-use` with the device it is on, and the DJ is told as after the first look.

When one of them fails, nothing is started. The gap that is left is one request to Spotify, and it cannot be closed from outside. This is for the wait only. A set that goes on from one song on Spotify to the next has its own look (§5). One that comes from a file had none, and music that the listener had put on by then could be replaced by the song. The engine looks there now ("a set that comes to Spotify from a file", above).

### Many tabs ask Spotify once

Two tabs that waited sent 24 reads of the device list a minute. The server now gives a read that is on its way to everyone who asks, and its answer for four seconds after that, so two tabs send 12. It is kept for each workspace and account. A Play does not go by such an answer: it reads the list itself, or knows its device (the amendment before this one). The answer is dropped as soon as Spotify is heard to be active on another device than it says.

A DJ who opens the choice of devices, presses **Look again** or comes back to the window has just opened Spotify somewhere, and an answer from four seconds ago would not show it. Those three ask with `fresh=true`, and Spotify is asked each time, except while it has said to be left alone.

### Smaller corrections

- The time to leave Spotify alone never lasts longer than Spotify said, also when the server's clock is set back. A refusal that gives no time does not cut short one that did.
- A tab that waits long for an answer keeps its turn until the song was sent. The turn ran out after ten seconds before, and another tab was blamed for it. When Spotify does not say within 20 seconds what is on, nothing is started. A read of the device list that is not answered in that time has failed, and the wait goes on with the next.

### Still not known

Nothing here was tried on a real account either. How late Spotify is to say that something plays is not documented, so the second and a half is a guess.

## Amendment (2026-12-25): a list that leaves a device out

A third review looked at the two amendments before this one. Three of its findings stopped sets that had nothing wrong with them, or undid what the DJ had just chosen. The rules below are decisions the owner may change.

### A list that does not have a device is no proof that it has gone

Spotify leaves some models out of its device list, and may be playing on one. On such a device a set stopped at the next Spotify song after a minute of files, and Play after a pause of 70 seconds was refused. Each new list made the server forget what the player had said.

- When the server knows the device behind the `ref`, the song goes there, and no list is read first. Spotify refuses when the device really has gone. Then the list is read, and the DJ is told what there is. A list is only read first for a device that the server has not heard of, or that took no commands when it last did.
- No list makes the server forget a device. One that Spotify has not spoken of for a day is forgotten.
- The browser goes by the same rule (the next amendment).

A device that has closed costs one refused Play more than before. In return no list, missing, late or wrong, stops a set.

### A set always says where it was going

A list that had missed a device once, while a file played, closed it for the browser. The set then came to its Spotify song without naming a device, and with two computers open it was held, although its own was there.

- A set names the device it was going to, whether or not the browser thinks that it is open.
- When this one has gone, and the DJ did not move the song there in Spotify, the set goes on where a set goes without a device: to the only computer that is open, while no other device is the active one. The DJ hears of it: "Playing on Office iMac." `mayGoElsewhere` in the Play allows it. The browser leaves it out for a device that the DJ chose, which is used or refused, and for every press.
- It has gone when Spotify refuses the song there and does not list the device either. A device that Spotify was not asked about may still be there: after a restart of the server that is one it has not heard of. One that is refused and listed at once is not gone for certain. In both cases the set is held, and the DJ is asked.
- Before the set goes elsewhere the server reads the player. When something is on, or Spotify does not say, the set is held as well: "The device Spotify was going to play on is no longer there …", with "Office iMac is active in Spotify. Play there?" below it. The first version of this rule did not look, and started the set over music that the DJ had put on at that computer.
- A press on a paused set with no device on screen does not make the set forget where it was going. Starting one that was stopped does, as before.
- When the wait begins without anything having been tried on the device that the set was going to, that device gets its try as soon as it is seen.

**What the message promises is true.** "The song starts by itself when it is ready" is only shown while that can happen. While the device takes no commands, while two computers are open, while somebody is on another device, or while the DJ is being asked about the only computer there is, it says "Waiting for Spotify. The song starts on the device you choose." A device that Spotify calls gone and lists in the same moment is one that may be ready soon, so it is tried again after ten seconds.

### The newest word wins, by time

The device that the player names used to count over the choice whenever it was another than before. A look is made every five seconds, so what it sees first can have happened before the choice.

- The time of a choice is kept. A move counts over it only when the choice is older than the look before the one that sees the move. Otherwise the choice was made in between, and it stays: the song goes on where it is, and the next one goes to the chosen device.
- When the player names the device that was the active one before, within five seconds after FlowGraph has sent a song to another, it is late. That is not followed and not announced. The looks are two and seven seconds after a start, so a real move back in that time is seen by the second. Any other device it names is a move, and the next press goes there. "Before" is two devices: the one that Spotify last named as the active one, in a list or in any look at the player, and the one that a song was sent to less than five seconds before.
- Moving the song in Spotify is the DJ's word on where the set plays, also when they have chosen nothing in FlowGraph. When that device has gone, the set is held and the DJ is asked. It does not go back to the computer they moved it away from.

What this cannot tell apart: a move made between the last look and a choice, and one made between the choice and the next look. The choice wins both.

### A choice is for what comes next

When Spotify had fallen behind, the song was put back in its place on the device that had been chosen meanwhile. It moved in the middle, or stopped when that device was closed.

- A start of the very song that is on already, which nobody pressed and no loop came to, goes to the device the song is on. It is not a move, and nothing is said. A song that is split in two is one song, and an edit that moves it in the set is not a loop.
- The choice counts from the next song, the next jump of a loop, or the next press.

### What the DJ says yes to is what is done

- **Play there** uses the device that the question names. It took the device from the list on screen before, and did nothing when that list was old: for example while Spotify had said to be left alone.
- Play can be pressed while the app's own start is on its way. When that start is then not made because something else is on, the press is still carried out. A press may replace what is on, as always. A Pause pressed in that time is the newest word as well, and nothing starts.

### A device without an id

Spotify may name a device and give no id for it. A Play cannot name it, so the only way there is a Play that names none. A set that was started on such a device was held at its next song, because the player had said something about it. Now it goes on the same way for as long as Spotify is active on it. As soon as Spotify names another active device, or says that none is, the rules for a set decide. So they do a quarter of an hour after the set was last heard there: a Play that names no device goes wherever Spotify is active, and by then that can be somebody's phone with their own music on it. After any time it is still that device when Spotify, asked right before the song, names it again and says that nothing is on.

### Smaller corrections

- After a start that the app made by itself has failed, the next one on the same device comes no sooner than ten seconds later. That is six a minute at the most in each tab, as in a loop. A device that came and went in the list was tried every five seconds, and the DJ heard of each. A device that the DJ chooses meanwhile is tried at once. While it is too soon for one that they did not choose, the DJ is asked about the next best.
- When the player says that it is active nowhere, the message says that and no more: "Spotify is no longer active on any device." The device list is read at once, and the transport shows what is open.
- What the server remembers of a workspace's devices belongs to one connection. When Spotify is disconnected or connected again, it is forgotten: it may be another account.

### Still not known

- Nothing here was tried on a real account. The five and ten seconds and the quarter of an hour are guesses.

## Amendment (2026-12-25): a device is closed when Spotify says so

A fourth review found that the words on screen still went by the rule that the amendment before this one gave up. The rules below are decisions the owner may change.

### One rule for a list without a device, in words as in deeds

A chosen phone that one list left out was "no longer open", the DJ was told to open it again, and the next song played on it. FlowGraph did not believe that list, and passed it on all the same.

| What is known | On screen | Where Play goes |
|---|---|---|
| Spotify has refused to play there, or has stopped being active there | "Spotify is not open on Ada's phone" | there when the DJ chose it, and otherwise to the device that the list points to |
| A list does not have it | "Spotify: Ada's phone", and once: "Spotify does not list Ada's phone right now. The set still goes there. If Spotify is closed on it, open it again or choose another device." | there |
| A list has it, and it takes no commands | "Spotify: Ada's phone cannot be used" | nowhere, and the DJ is told |

- What was refused is closed until Spotify names it again, in a list or as the device it plays on.
- **A device that nobody chose is given up when it leaves the list while the set is not playing.** The transport then names the one that Play goes to instead. A web player that is loaded again is a new device to Spotify, and the first Play after it would be refused. It has left when an earlier list had it, also when it went while the set was still playing. A device that Spotify never lists stays the one that Play goes to, after a pause as well.
- While the set plays, the transport names the device that the set goes to, listed or not. So a loop that is set behind the playhead goes there too. It went to another computer when one list had missed the device.
- The price is a press in the middle of a file (Next, or a place on the ruler) when that device really has closed. It is refused, and the DJ is asked about the one that is open. Without a press the set would go there by itself. A press is still not sent to another device than the one on screen.
- In the choice of devices, one that is not listed is shown with "Spotify does not list it right now. Play still goes there."

### What a message says is what will happen

- **The app's own tries on one device are ten seconds apart, always.** They were spaced out by doubling, and "The song starts by itself when it is ready" could come true 80 seconds late, or never. When the three minutes are over, the message says so and names the press: "Stopped waiting for Spotify after 3 minutes. Press Try again to play the set."
- **The question about another device goes by the newest look.** When the server holds a set because something is on, the device that the player named is the active one in the list that goes with the refusal. The words are "is active in Spotify", because that is what Spotify says. "In use" was a guess: it was also said of a phone with only our own paused song on it.
- **A limit on requests names the press**: "Spotify is limiting requests right now. Wait a minute, then press Play again." The time is what Spotify said, rounded up. When it said none it is FlowGraph's guess: a minute, or five for a quota that is used up.
- **A refusal that may be about the device does not blame the track alone.** When Spotify answers a Play with a 404 in words we do not know and the list cannot be read either, the message names both causes, and what to check.

### Left as it is

- **A set can be held when the player is late to say that a closed computer has stopped.** The computer closes in the last seconds of a song. Spotify refuses it and does not list it, and still says that it plays there. That counts as somebody's music, so the set does not go to another computer, and the DJ is asked. To take that answer for our own song would let the set go on. But if it is right, starting elsewhere stops music that FlowGraph did not start. One press too many is the smaller fault.
- A song that is moved in the Spotify app to a device without an id is not followed. The transport keeps naming the old device, and the next song goes there. To follow it, a start would have to name no device, and so could go to any. Spotify's reference does not say whether a song can be moved to such a device at all.

## Amendment (2026-12-25): the FlowGraph tab is a Spotify player

The owner asked why FlowGraph needs the Spotify app open beside it, when Serato does not. The answer is that Decision 1 chose it. They were told what the other way costs, a Spotify access token in the page, and said: "Yes, try it". So Spotify's Web Playback SDK now plays in the tab. This is a trial: nothing of it has been heard on a real account yet.

### What changes, and what does not

The SDK makes the page one more device of the account. A Play still goes from the browser to FlowGraph's server and from there to Spotify, with a device, a track and a position. So everything this ADR says about cuts, silence, the listener's own music and moving a song holds as it is. FlowGraph uses the SDK to open the device and for nothing else: it does not play, pause, seek or skip with it.

- **The sound is still not FlowGraph's.** The SDK plays in a frame of its own, protected, and gives the page no audio. Files and Spotify are not mixed, faded into each other or overlapped, and no effect touches a Spotify song. ADR-0016 and ADR-0017 stand. *(Effects can, since the amendment after this one. The rest is still so.)*
- **Play goes to the tab when the DJ has not said otherwise.** That goes before the active device and before "a computer". A device that is chosen here, or that the song is moved to in Spotify, counts over it as before.
- **The screen names the tab from the moment that Spotify says it is ready**, a second or two after the page has loaded. A Play before that goes where it went without the tab. When that is nowhere, the song waits as it does for any device, and starts in the tab once it is ready.
- **Without it everything is as it was**: for a connection that was never asked, a browser that cannot, and an account that may not.

### The key

This replaces "no Spotify token reaches the browser" in Decision 1 and "never returned by any endpoint" in ADR-0013, for the access token and for this purpose.

- `POST /player/tab/token` answers with the access token, `Cache-Control: no-store`. The page hands it to the SDK and keeps it nowhere: not in a store, not in local storage, not in a log.
- **Only the user who began connecting Spotify gets it**, and only when the connection was granted `streaming`. Somebody else in the same workspace does not. That this is also the user who said yes at Spotify is not checked (see "Re-decide if"). The key is that of the connection the question was asked of: when another takes its place while Spotify is renewing the key, the old one is neither stored nor given out, and the question is asked again.
- **No other site can read it.** The API sends no CORS headers, the session cookie is `SameSite=Lax`, and the route is a POST. In development Vite allows other pages on this computer to read what needs no cookie, and does not allow credentials. A browser test holds this for the route.
- **It leaves the server only for a browser that is going to play.** The page first asks the browser whether it can decode protected sound (`canPlaySpotify`). One that cannot, such as the Claude app's own, loads no script, asks for no key and adds no device. It shows no message either. The choice of devices says why the tab is not in it. In one that can, the key is asked for when a set with a song for Spotify opens, and not at the first Play: opening the player takes a second or two, and Play is not to wait for that.
- The refresh token, which makes new ones, stays on the server, encrypted. The access token is good for an hour at most. The SDK asks for another when it needs one, and is not given one with less than five minutes left.
- **What it can do in that hour is everything the connection may do**: read the playlists and the saved songs, read and control playback, play in a browser, and read the account's email and subscription. It is the connection's ordinary key, not one for playing alone. It cannot change the library or the playlists, and it cannot make another key. A script in the page can ask FlowGraph's route for the next one, though, for as long as the session lasts. One that was handed out stays good until its hour is over, also after Spotify is disconnected here.
- **A smaller key would take a second grant**: another trip to Spotify that asks for `streaming` alone, another stored refresh token, and its own expiry and reconnecting. Spotify does not say whether a second grant to the same app leaves the first as it is. Left for later, and worth it before anybody but the owner uses this.
- Who could take it: anything that runs as script in the page. That is FlowGraph's own code, its packages, and Spotify's script, which comes from `sdk.scdn.co` and cannot be pinned to a version. The script is loaded only for a set with a song for Spotify, on a connection that allows it, in a browser that can play it.

### Three more scopes

A new connection asks for `streaming`, `user-read-email` and `user-read-private`. The last two are in Spotify's instructions for the SDK. Its list of scopes names only `streaming`, and it does not say what happens without the others. FlowGraph reads neither the email nor the subscription, and stores neither. If the trial shows that they are not needed, they should go.

A connection from before keeps what it has and goes on playing in Spotify's apps. The choice of devices has **Play in this tab**, and so has the message of a Play that found no device. Both run the same authorization as connecting, and come back to the set. Such a connection is not marked as one that has to be made again.

### The device

- `POST /player/tab` takes the id that Spotify gave the tab and answers with a `ref` for it, as in the device list. This is the one device id that starts in the browser. The server remembers it like any other, so a Play finds the tab before Spotify's list has it, or when the list leaves it out.
- It is called "FlowGraph tab", also in Spotify's apps. By that name the server knows any such tab in Spotify's list, and gives it the type "Tab".
- **When a song is not played in the tab**, it is opened again: after the computer has been asleep Spotify may have forgotten it. That is so when Spotify does not know the tab, when it lists the tab and says that nothing is active, and when it takes the song and is then active nowhere. A song that was refused then starts by itself, as on any device that comes back. When the next song is not heard from the tab either, the tab is given up until the page is loaded again. That Spotify took a song does not count as hearing it. That it says that the song is playing there does.
- **The first ten seconds of a song in the tab are not held against it.** The first look at what Spotify plays comes two seconds after a start, and "nothing active" then counts as closed. Spotify's app is open already when it is told to play. The player in the tab may have to begin with this song. So for ten seconds an answer that nothing is on, that the song has not begun, or that what was on elsewhere before is still on, counts as no answer. That is so only while Spotify's player says that the tab is ready and has reported nothing wrong, and until the song has been heard once. The looks at two and at seven seconds are within it, and the one at twelve decides. Ten seconds is a guess, for the trial to correct.
- **When Spotify does not take the key** (`authentication_error`), the tab is opened once more with a new one, which the server makes for it whatever was left of the last (`?fresh=true`). A key that ran out while the computer was asleep needs no more than that. When the new one is not taken either, the tab is given up. The message names loading the page again first, and connecting again after that.
- **A tab that is given up, and what the set does then.** When the set went to the tab because nothing else was said, songs go to the other devices, the one that waits too. When the DJ sent it there, by choosing the tab or by moving the song to it in Spotify, it is as with any other device they chose: the set is held at its next song for Spotify, the message says so, and a device that is open is offered. Nothing is sent to Spotify until they say yes.
- **"Pause it there" is not said of a song in the tab**, where there is nothing of Spotify to press. When FlowGraph could not pause such a song, or could not ask about it, the message says "Reload the page to stop it" in that place. That takes Spotify's player away with the page, and works without the server too. The rest of the message stays, with ", then press Play." where a file is due, and that Play still lets the file start. The same goes for "You can pause it there.", which is said when Spotify goes on to a song of its own after the set. Which of the two is said goes by where Spotify was last seen to play, and not by where our song was sent: the listener may have put on something on their phone since.
- **When Spotify's player says itself that it has lost the connection**, Play goes to the other devices, and the next press opens the tab again. If there is no other device, the song that was pressed for waits for the tab. A set that went to the app because of this, or because the tab was not ready, stays there until it is stopped. The next one goes to the tab.
- When FlowGraph's server is away while the player wants a new key, it is asked again for as long as the tab is open. A song that is on does not stop because of that.
- Loading the page again makes a new device. The old one can stay in Spotify's list for a while.
- Found on the way, and older than the tab: a song that was cut off on one device went back to that device when another set came to the same song by itself, whatever was chosen since. Opening another set now ends that.
- Closing the tab stops the song, which it did not do when an app played it.
- A browser lets sound start only after a press on the page. The SDK is told of each press of Play (`activateElement`), because the song itself starts a moment later, by way of the server.

### FlowGraph in two windows

Each window that can play is a device of its own, and Spotify plays on one at a time.

- **A Play is heard from the window it was pressed in**, or from the app when that window cannot play. Without a device that is named, the server never picks a FlowGraph tab, not even the active one. The choice of devices shows the other tab and does not let it be chosen: "Another tab, or one that was closed. Press Play in it to play there."
- **The other window lets go.** When a set plays in one and Play is pressed in the other, the first says that Spotify is playing in another FlowGraph tab, and pauses there. From when it has seen that, it sends Spotify nothing, also when both have the same song on, which it would otherwise take for its own and follow.
- **It sees that at its next look, which can be five seconds later**, as with the listener's own music. When the first set comes to its next song in that time, the song starts in the first window and is taken from the second. When it comes to a file, or the window is closed, its pause stops the second one. Pressing Play again puts it right.
- **It does not see it when the second window plays the same song in the app**, because it was chosen there or the window cannot play. That looks like a song that the DJ moved to the app in Spotify, so the first window follows, and the two may each put the song in their own place. Two windows that both play in the app did that before this amendment.
- When Spotify's list is empty or cannot be read, a Play that names no device goes to whatever Spotify has active, as before this amendment. That can be another tab.

The windows could tell each other when Play is pressed. That would close the first two within one browser, and not between two. Left until it is missed.

### Read on 2026-12-25, and not tried

- Spotify's pages for Personal access list the Web Playback SDK and say that everything in them works with it. Finding 4 said that nothing was published on this.
- The SDK needs Premium, and a browser with protected media. Chrome, Firefox, Safari and Edge are named. The Claude app's built-in browser is not one.
- Spotify does not say in so many words that a Play may name the tab's id as its device. It is what the id is for, and it is what the trial has to show first.
- How long a song takes to start in the tab, and whether the cuts of Decision 4 are early enough for it.
- What is left of a song in the tab when the computer goes to sleep.
- The tests use a stand-in for the SDK. None of them loads Spotify's script.

### Re-decide if

- Spotify does not play in the tab, or not reliably. Then this goes, with the three scopes and the route for the key.
- FlowGraph gets users who are not its owner. A token in the page is a different risk with other people's accounts. Before anybody else has an account, these have to be closed:
  - **The page has no Content-Security-Policy.**
  - **The way back from Spotify is not tied to a session.** The callback stores the grant under the user who began connecting, whoever said yes at Spotify. Somebody could begin, send the link to another person, and would then hold a connection to that person's Spotify. Before this amendment they could use it through FlowGraph's few routes. Now they can fetch its key. It takes a cookie on the callback, or finishing the exchange from a call that has a session. On the owner's computer the link leads to that computer only.
  - **Another member of the workspace gets Spotify's script and a message** each time a set with a song for Spotify opens, because the connection's status does not say whose it is. They get no key.

## Amendment (2026-12-25): effects on a song in the tab

Asked for by the owner, after a trial on their own account. The effects laid over a song that Spotify plays in the FlowGraph tab can be heard. Off until the DJ turns it on. No command, scope or route was added.

**What the rules say.** Policy III.7 forbids mixing and overlapping, and that is not done. Neither the Developer Policy nor the Developer Terms (read again on 2026-12-25) mentions a filter or an effect. The nearest is Terms IV.2.1(b), which forbids "modifying, editing, altering" Spotify content. It may be meant to cover this. The owner was told that, and that Spotify could take away FlowGraph's access, and decided to have it for their own use. **This has to be decided again before anybody else uses FlowGraph.**

**What is held to:**

- **Only live.** The sound goes from the tab to the speakers by way of the effects and nowhere else. It is not recorded, kept, measured for the library or sent.
- **Only effects.** A mix with a Spotify song on either side is still the cut of §3, and techniques are not heard on one. An echo or a reverb **ends with its song**: what rings on over the next would be an overlap.
- **Nothing is broken open.** The browser's own way to share a tab is used, with the browser's own question. If a browser or Spotify gives silence, that is the end of it.
- **Only when the DJ says so**, and until they turn it off or leave FlowGraph.

**How it works.** The SDK gives the page no sound. `getDisplayMedia` lets the DJ share a tab with its sound, and `suppressLocalAudioPlayback` keeps the tab itself quiet meanwhile. Tried in Chrome 159: a tab that shares itself also gets what comes out of its own effects, with `restrictOwnAudio` as well, and goes round and round. So a small window beside the tab does the sharing (`lib/effects-window.ts`). It is a window of the same page, which the page works itself. The sound of the tab goes through the same `EffectChain` as a file's (`lib/spotify-effects.ts`), on an `AudioContext` of that window.

- Everything in the tab goes through it, the songs from files too. Those have been through their own effects, and nothing more is done to them.
- The effects go by where Spotify's player says the song is (`getCurrentState`, asked in the page four times a second), and by the set's clock until it has said. The set's clock is ahead of the song by as long as Spotify took to start it.
- The picture that comes with a shared tab is dropped at once. It is first asked which tab it is of (`setCaptureHandleConfig`), and one that is not FlowGraph's is let go of, with a word to the DJ.
- Closing the window, "Stop sharing" in the browser and closing the tab all turn it off, and the tab is heard as before. The song plays on.
- **It stays on when the page is loaded again** (asked for by the owner on 2026-12-26). The window keeps the shared sound, lets it past the effects while there is no page, and gives itself to the new one, which it finds as its `opener`. When none has come after 30 seconds, as when the tab went on to another site, it closes. What it does in that time is a script of its own: a browser runs nothing that a page has left in another window once the page is gone.
- An effect that says it is planned only has "Turn them on" beside the reason, where that would change it.
- The plan says whether these effects are heard (`hasSpotifyEffects`), so the Timeline and the inspector promise what Play does. When it is off, or Spotify plays on another device, a clip says "Planned only".
- The button is in the transport, only where it can work: with a Spotify song in the set, playing in this tab, in a browser that can keep a shared tab quiet. Chrome and Edge can.

**Checked** in Chrome 159 with a public clip that is protected as Spotify's songs are (Widevine): the sound arrives, a filter takes out what it should, and it goes back to how it was afterwards. The owner heard a filter on a Spotify song with a trial page that worked in the same way. **The sound is about 60 ms later** than it is without this, measured with a tone in the tab: 45 ms until it has been through the effects, and 16 ms more for the window's own output. The effects are on the sound itself, so they do not get out of step by it.

**If FlowGraph is packaged.** Sharing a tab is what a web page has to do, and the DJ meets it as a video call's question. Nothing in the effects depends on it: `SpotifyEffects` takes a sound and does not ask where it came from. Two ways without the question, neither of them tried:

- **An app with a browser of its own (Electron)** answers `getDisplayMedia` itself (`setDisplayMediaRequestHandler`) and can give the sound of its own window. It needs a build with Widevine (castLabs makes one, and signs the packaged app). Tauri uses the system's web view and has no such handler. ADR-0006 turned Electron down as the shell, and that would have to be decided again.
- **The Mac helper of ADR-0006** could take the sound of the Spotify app itself, with Core Audio's process taps (macOS 14.2 and later, one permission). The effects would have to be written again in it.

Neither changes Spotify's rules. An app that plays Spotify's songs may not be sold or carry advertising (Developer Policy, streaming applications), an app in development mode has at most five users, and no app may mix the songs. A packaged FlowGraph for other people has its mixes and effects from files.
