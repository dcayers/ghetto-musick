/**
 * Lesson group 1, "Know your deck", as data. The page is deck-lesson.html,
 * the scoring deck-lesson-engine.js.
 *
 * Controls are named by role, not by channel:
 *   deck.cue       a control both decks have (deck1.cue and deck2.cue)
 *   channel.low    a control both mixer channels have
 *   this.low       the same, on the channel the player picked
 *   anything else  a control there is one of, by its part id in layout.js
 *
 * Every role ends up as a part of the picture, which is also what an answer
 * is compared by. A part can send more than one message (a paddle's two
 * directions, a knob that turns and presses); any of them finds it.
 */
import { SECTIONS } from "./controls.js";

// ---------------------------------------------------------------- what a control is called

const TURN = { how: "Turn it a little.", after: "Turn it back to where it was." };
const SLIDE = { how: "Slide it a little.", after: "Slide it back to where it was." };
const FLICK = { how: "Flick it across.", after: "Flick it back." };
const PRESS = { how: "Press it once.", after: "" };
const TOGGLE = { how: "Press it once.", after: "Press it again to put it back.", toggle: true };
const MODE = { how: "Press it once.", after: "Now press Hot Cue on that deck, so the pads are back in Hot Cue mode.", undo: "modeHotCue" };

/** What to do with each control, and how to undo it, by role. `toggle` marks a button that needs a second press to put it back, and `about` says what a control does when its name does not. */
const ACTIONS = {
  "channel.level": TURN,
  "channel.high": TURN,
  "channel.mid": TURN,
  "channel.low": TURN,
  "channel.filter": TURN,
  "channel.fader": SLIDE,
  "channel.pfl": TOGGLE,
  "channel.input": FLICK,
  "channel.paddle": { how: "Push it up or pull it down. Either counts.", after: "Bring it back to the middle." },
  "mixer.crossfader": SLIDE,
  "mixer.main": TURN,
  "mixer.booth": TURN,
  "deck.platter": { how: "Push the record back and forth.", after: "" },
  "deck.startStop": { how: "Press it once.", after: "Press it again to stop the record.", toggle: true },
  "deck.cue": PRESS,
  "deck.sync": TOGGLE,
  "deck.shift": PRESS,
  "deck.scroll": { how: "Turn it a few clicks. Do not press it: that loads a track.", after: "" },
  "deck.back": PRESS,
  "deck.search": { how: "Slide a finger along it.", after: "" },
  "deck.slip": TOGGLE,
  "deck.censor": PRESS,
  "deck.tempo": SLIDE,
  "deck.range": PRESS,
  "deck.bendMinus": PRESS,
  "deck.bendPlus": PRESS,
  "deck.stopTime": TURN,
  "deck.paramLeft": PRESS,
  "deck.paramRight": PRESS,
  "deck.loop": TOGGLE,
  "deck.loopHalve": PRESS,
  "deck.loopDouble": PRESS,
  "deck.modeHotCue": PRESS,
  "deck.modeSavedLoop": MODE,
  "deck.modeRoll": MODE,
  "deck.modeSampler": MODE,
  "deck.modeSlicer": MODE,
  "fx.depth": TURN,
  "fx.beat": { how: "Turn it a few clicks.", after: "Turn it back to where it was." },
  "fx.tap": PRESS,
  "front.deckContour": {
    how: "Turn it a little.",
    after: "Turn it back to where it was, or to the middle if you are not sure.",
    about: "It sets how the volume follows both channel faders. In the middle it follows them steadily, which suits blends. On fast, a track stays loud until its fader is nearly down, which suits quick cuts.",
  },
  "front.xfContour": { ...TURN, about: "It sets how sharply the crossfader cuts a deck in and out: sharp for scratching, gradual for mixing. The channel faders have a contour knob of their own." },
  "front.cueMix": TURN,
  "front.cueLevel": TURN,
  "front.mic1Level": TURN,
  "front.mic1Low": TURN,
  "front.mic1High": TURN,
  "front.mic2Level": TURN,
  "front.mic2Low": TURN,
  "front.mic2High": TURN,
  "front.deck1Reverse": FLICK,
  "front.deck2Reverse": FLICK,
  "front.xfReverse": FLICK,
  "front.splitCue": FLICK,
  "front.mic1On": FLICK,
  "front.mic2On": FLICK,
};
for (let i = 1; i <= 8; i++) ACTIONS[`deck.pad${i}`] = { how: "Tap it once.", after: "" };

/** Names that differ from the mapping pass, which asked for each move of a control by itself. */
const NAMES = {};
for (const n of [1, 2]) {
  NAMES[`ch${n}.paddle`] = `Channel ${n} FX paddle`;
  NAMES[`deck${n}.scroll`] = `Deck ${n} Scroll/Load knob`;
  for (const [key, mode] of [["modeHotCue", "Hot Cue"], ["modeSavedLoop", "Saved Loop"], ["modeRoll", "Roll"], ["modeSampler", "Sampler"], ["modeSlicer", "Slicer"]]) NAMES[`deck${n}.${key}`] = `Deck ${n} ${mode} button (pad mode)`;
  NAMES[`deck${n}.shift`] = "a Shift button"; // both send the same message, so there is no telling which
}

const LISTED = new Map();
for (const section of SECTIONS) for (const c of section.controls) if (!c.study && !LISTED.has(c.part)) LISTED.set(c.part, c);

/** The role a part belongs to: "deck1.cue" is a "deck.cue". */
export const roleOf = (part) => part.replace(/^deck[12]\./, "deck.").replace(/^ch[12]\./, "channel.");
/** A role as the parts that have it: two for "deck." and "channel.", otherwise one. */
export function partsOf(role) {
  if (role.startsWith("deck.")) return [1, 2].map((n) => role.replace("deck.", `deck${n}.`));
  if (role.startsWith("channel.")) return [1, 2].map((n) => role.replace("channel.", `ch${n}.`));
  return [role];
}
export const nameOf = (part) => NAMES[part] ?? LISTED.get(part)?.label ?? part;
export const whereOf = (part) => LISTED.get(part)?.where ?? "";
export const actionOf = (part) => ACTIONS[roleOf(part)] ?? PRESS;

// ---------------------------------------------------------------- lesson 1: find the control

const EMPTY_DECKS = "Eject the tracks from both decks in Serato. These buttons really work: with a track loaded, Cue or an empty pad can save a cue point in it.";

const find = {
  id: "find",
  number: 1,
  name: "Find the control",
  title: "Lesson 1: find the control",
  blurb: "The page names a control. Find it on your deck and move or press it, without looking for help if you can. The aim is to reach for it without searching.",
  steps: [
    "Pick an area and start a round.",
    "Read the name, then move or press that control on your deck. A small move is enough.",
    "Stuck? Press “Show me where” and it lights up on the picture. A wrong guess lights it up too.",
    "Put the control back, then press Next. Nothing moves on until you do.",
  ],
  size: 8, // prompts in a round, or the whole area if it has fewer
  areas: [
    {
      id: "mixer",
      name: "Mixer",
      before: ["Stop both decks, or turn the speakers down: these moves change what is heard.", "Small moves are enough. Go gently on Main and Booth."],
      roles: ["channel.level", "channel.high", "channel.mid", "channel.low", "channel.filter", "channel.fader", "channel.pfl", "channel.input", "mixer.crossfader", "mixer.main", "mixer.booth"],
      leftOut: "",
    },
    {
      id: "deck",
      name: "Deck",
      before: [EMPTY_DECKS],
      roles: ["deck.platter", "deck.startStop", "deck.cue", "deck.sync", "deck.scroll", "deck.back", "deck.search", "deck.slip", "deck.censor", "deck.tempo", "deck.range", "deck.bendMinus", "deck.bendPlus", "deck.stopTime"],
      leftOut: "Shift is not asked for: both Shift buttons send the same message, so the page cannot tell them apart.",
    },
    {
      id: "pads",
      name: "Pads and loops",
      before: [EMPTY_DECKS, "Press Hot Cue on both decks, so the pads start in Hot Cue mode."],
      roles: [...Array.from({ length: 8 }, (_, i) => `deck.pad${i + 1}`), "deck.paramLeft", "deck.paramRight", "deck.loop", "deck.loopHalve", "deck.loopDouble"],
      // The pads were only mapped in Hot Cue mode, so whatever changes the mode is asked for last.
      late: ["deck.modeHotCue", "deck.modeSavedLoop", "deck.modeRoll", "deck.modeSampler", "deck.modeSlicer"],
      leftOut: "",
    },
    {
      id: "effects",
      name: "Effects",
      before: ["Stop both decks, or turn the speakers down."],
      roles: ["fx.depth", "fx.beat", "fx.tap", "channel.paddle"],
      leftOut: "The six FX buttons are not asked for: pressed by themselves they send nothing. A paddle counts in either direction, because both send the same message.",
    },
    {
      id: "front",
      name: "Front panel",
      before: ["Stop both decks, and take your headphones off.", "If a microphone is plugged in, turn the speakers down."],
      roles: ["front.mic1On", "front.mic1Level", "front.mic1Low", "front.mic1High", "front.mic2On", "front.mic2Level", "front.mic2Low", "front.mic2High", "front.deck1Reverse", "front.deckContour", "front.deck2Reverse", "front.xfContour", "front.xfReverse", "front.cueMix", "front.splitCue", "front.cueLevel"],
      leftOut: "",
    },
  ],
};

// ---------------------------------------------------------------- lesson 2: read the mixer

/*
 * A setting asks for one or more places. `at` is 0 to 1 along the control's
 * scale, or:
 *   "centre"  the middle detent of a knob
 *   "mine"    the crossfader's end on the chosen channel's side
 *   "other"   its end on the other channel's side
 * In the words, {ch} is the chosen channel, {other} the other one, and
 * {side} and {otherSide} are left or right.
 */
const mixer = {
  id: "mixer",
  number: 2,
  name: "Read the mixer",
  title: "Lesson 2: read the mixer",
  blurb: "The page asks for a setting and you put the mixer there. First the picture shows where it should be, then you get the words alone.",
  steps: [
    "Pick a channel and a set, and start. Have a track playing in Serato if you want to hear what each setting does.",
    "First half: match the yellow mark on the picture. It goes green when you are on it.",
    "Second half: the same settings in another order, in words only. The control is lit, but not where to put it.",
    "Press “Check it” when you are happy, see how near you were, then press Next. Nothing moves on until you do.",
  ],
  sets: [
    {
      id: "faders",
      name: "Faders",
      settings: [
        {
          key: "half",
          words: "Channel {ch} fader halfway up",
          places: [{ role: "this.fader", at: 0.5 }],
          sound: "The track is still there but sits behind anything at full level. This is where a blend starts to be heard as two tracks.",
          tip: "Look at the slot, not the numbers beside it: as much of it below the cap as above.",
        },
        {
          key: "up",
          words: "Channel {ch} fader all the way up",
          places: [{ role: "this.fader", at: 1 }],
          sound: "The track plays at its full level, the one you set with the level knob.",
          tip: "Push until it stops.",
        },
        {
          key: "xmid",
          words: "Crossfader in the middle",
          places: [{ role: "mixer.crossfader", at: "centre" }],
          sound: "Both channels come through in full, so the channel fader alone decides how loud each one is.",
          tip: "Feel for the same length of slot either side of the cap.",
        },
        {
          key: "quarter",
          words: "Channel {ch} fader a quarter of the way up",
          places: [{ role: "this.fader", at: 0.25 }],
          sound: "The track is only just under the other one: heard if you listen for it, and easy to miss if you do not.",
          tip: "Find halfway first, then halve what is left below it.",
        },
        {
          key: "xmine",
          words: "Crossfader all the way {side}, to channel {ch}",
          places: [{ role: "mixer.crossfader", at: "mine" }],
          sound: "Only channel {ch} is heard. Channel {other} is cut off, wherever its own fader is.",
          tip: "Slide it until it stops.",
        },
        {
          key: "down",
          words: "Channel {ch} fader all the way down",
          places: [{ role: "this.fader", at: 0 }],
          sound: "The track is silent in the room, but still playing, and you can still hear it in your headphones.",
          tip: "Pull until it stops.",
        },
      ],
    },
    {
      id: "knobs",
      name: "EQ and filter",
      settings: [
        {
          key: "lowOut",
          words: "Channel {ch} bass EQ (low) fully left",
          places: [{ role: "this.low", at: 0 }],
          sound: "The kick and bassline drop out and the rest of the track stays. It makes room for another track's bass.",
          tip: "Turn it left until it stops.",
        },
        {
          key: "filterHigh",
          words: "Channel {ch} filter halfway between the centre and fully right",
          places: [{ role: "this.filter", at: 0.75 }],
          sound: "The bottom of the track is filtered away and it sounds thin. Further right leaves only the very top.",
          tip: "Turn it fully right to feel the end, then come back half the way to the centre click.",
        },
        {
          key: "lowBack",
          words: "Channel {ch} bass EQ (low) back at its centre",
          places: [{ role: "this.low", at: "centre" }],
          sound: "The bass is as the record was made, neither cut nor boosted.",
          tip: "Turn slowly near the middle and stop at the click.",
        },
        {
          key: "highHalf",
          words: "Channel {ch} high EQ halfway between fully left and the centre",
          places: [{ role: "this.high", at: 0.25 }],
          sound: "The hi-hats and the air on top are turned down, so the track sounds duller and sits further back.",
          tip: "Turn it fully left to feel the end, then come back half the way to the centre click.",
        },
        {
          key: "filterOff",
          words: "Channel {ch} filter back at its centre",
          places: [{ role: "this.filter", at: "centre" }],
          sound: "The filter is off and the whole track comes through. A little to either side and it is on.",
          tip: "Turn slowly near the middle and stop at the click.",
        },
        {
          key: "filterLow",
          words: "Channel {ch} filter halfway between fully left and the centre",
          places: [{ role: "this.filter", at: 0.25 }],
          sound: "The top of the track is filtered away and it sounds muffled, like music through a wall. Further left leaves only the bass.",
          tip: "Turn it fully left to feel the end, then come back half the way to the centre click.",
        },
      ],
    },
    {
      id: "channel",
      name: "A whole channel",
      settings: [
        {
          key: "full",
          words: "Channel {ch} playing in full: fader up, filter and bass EQ (low) at their centres",
          places: [{ role: "this.fader", at: 1 }, { role: "this.filter", at: "centre" }, { role: "this.low", at: "centre" }],
          sound: "Nothing is taken away: this is the track as it was made, at full level.",
          tip: "Set the fader first, then find the click on both knobs.",
        },
        {
          key: "ready",
          words: "Channel {ch} ready to come in: fader down, bass EQ (low) fully left, filter at its centre",
          places: [{ role: "this.fader", at: 0 }, { role: "this.low", at: 0 }, { role: "this.filter", at: "centre" }],
          sound: "Silent for now. When the fader goes up the track arrives without its bass, so it does not fight the one playing.",
          tip: "Fader and bass both go to their ends. Then check the filter is on its click.",
        },
        {
          key: "under",
          words: "Channel {ch} sitting under another track: fader halfway, bass EQ (low) fully left",
          places: [{ role: "this.fader", at: 0.5 }, { role: "this.low", at: 0 }],
          sound: "The drums and melody are heard behind the other track, and only one bassline is playing.",
          tip: "Turn the bass out first, then bring the fader to the middle of its slot.",
        },
        {
          key: "thin",
          words: "Channel {ch} thinned right out: fader up, filter halfway between the centre and fully right",
          places: [{ role: "this.fader", at: 1 }, { role: "this.filter", at: 0.75 }],
          sound: "Loud but with no weight. Bringing the filter back to its centre from here is what makes the track land.",
          tip: "Feel the filter's right-hand end, then come back half the way to the click.",
        },
      ],
    },
  ],
};

export const DECK_LESSONS = [find, mixer];
export const deckLessonById = (id) => DECK_LESSONS.find((l) => l.id === id) ?? null;
