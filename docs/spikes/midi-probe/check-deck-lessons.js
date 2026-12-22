/* global console, process, URL */
/**
 * Checks lesson group 1, "Know your deck", against simulated hands, sending
 * the messages FINDINGS.md says the Rane One sends.
 * Run from the repo root: node docs/spikes/midi-probe/check-deck-lessons.js
 */
import { readFileSync } from "node:fs";
import { PARTS } from "./layout.js";
import { createDeckState, messageOf } from "./deck-state.js";
import { DECK_LESSONS, actionOf, deckLessonById, nameOf, partsOf, roleOf, whereOf } from "./deck-lessons.js";
import { CENTRE, areaParts, changeSince, createFindRound, createMixerRound, fill, lastTimeFor, missText, pickFindRound, placesOf, ratingOf, summariseFind, summariseMixer, twinOf, wordsOrder } from "./deck-lesson-engine.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail !== "" ? `  (${detail})` : ""}`);
};

const map = JSON.parse(readFileSync(new URL("./rane-one-map.json", import.meta.url)));
const find = deckLessonById("find");
const mixer = deckLessonById("mixer");
const areaOf = (id) => find.areas.find((a) => a.id === id);

/** A repeatable random number, so a failure can be looked at again. */
function seeded(seed) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

// ---------------------------------------------------------------- a simulated Rane One

/** Sends messages the way the unit does, to whichever round is listening. */
function rig() {
  const deck = createDeckState(map);
  const at = {}; // where each knob and fader really is, 0 to 127, known to the page or not
  const r = { deck, round: null, now: 1000, events: [], at };
  const byPart = (part) => deck.byPart.get(part)[0];

  r.send = (...bytes) => {
    const msg = messageOf(Uint8Array.from(bytes));
    const owners = deck.handle(msg, r.now);
    const e = r.round?.hear(owners, msg, r.now) ?? null;
    if (e) r.events.push(e);
    return e;
  };
  const message = (key) => {
    const [, kind, ch, n] = key.match(/^(note|cc) ch(\d+) (?:n|cc)(\d+)$/);
    return [(kind === "note" ? 0x90 : 0xb0) + Number(ch) - 1, Number(n)];
  };
  r.wait = (ms) => (r.now += ms);
  /** One value of a knob, fader or switch. */
  r.value = (part, v) => {
    const c = byPart(part);
    at[part] = v;
    r.wait(5);
    r.send(...message(c.keys[0]), v);
    if (c.keys.length > 1) r.send(...message(c.keys[1]), 0);
  };
  /** Travel there one step at a time. */
  r.slide = (part, to) => {
    let v = at[part] ?? 60;
    while (v !== to) r.value(part, (v += Math.sign(to - v)));
  };
  r.press = (part) => {
    const c = byPart(part);
    r.wait(5);
    r.send(...message(c.keys[0]), 127);
    r.wait(80);
    r.send(...message(c.keys[0]), 0);
  };
  r.clicks = (part, n) => {
    const c = deck.byPart.get(part).find((x) => x.cat === "encoder");
    for (let i = 0; i < Math.abs(n); i++) r.send(...message(c.keys[0]), n > 0 ? 65 : 63);
  };
  const tick = { 1: 0, 2: 0 };
  /** Turn a record by so many ticks, two at a time, as pitch bend and CC 6 pairs. */
  r.turn = (n, ticks) => {
    for (let i = 0; i < Math.abs(ticks); i += 2) {
      tick[n] = (tick[n] + (ticks > 0 ? 2 : -2) + 128) % 128;
      r.wait(1);
      r.send(0xe0 + n - 1, i % 128, 64);
      r.send(0xb0 + n - 1, 6, tick[n]);
    }
  };
  /** A paddle: the FX Depth value, the six lit notes, then its own note. */
  r.paddle = (n, { depth = 54, lit = [1, 4] } = {}) => {
    const six = (on) => [1, 2, 3, 4, 5, 6].forEach((i) => r.send(i <= 3 ? 0x98 : 0x99, i - 1, on && lit.includes(i) ? 127 : 0));
    r.send(0xbf, 4, depth);
    six(true);
    r.send(0x98 + n - 1, 16, 127);
    r.wait(100);
    r.send(0x98 + n - 1, 16, 0);
    six(false);
  };
  /** The right small move for any part, whatever kind of control it is. */
  r.work = (part) => {
    if (part.endsWith(".paddle")) return r.paddle(part.startsWith("ch1") ? 1 : 2);
    const c = byPart(part);
    if (c.cat === "platter") {
      const n = part.startsWith("deck1") ? 1 : 2;
      r.turn(n, 200);
      return r.turn(n, -200);
    }
    if (c.cat === "encoder") return r.clicks(part, 3);
    if (c.cat === "switch") return r.value(part, at[part] ? 0 : c.top);
    if (c.cat === "button") return r.press(part);
    return r.slide(part, (at[part] ?? 60) + 20);
  };
  r.find = (...parts) => {
    r.round = createFindRound(parts, deck);
    r.events.length = 0;
    r.round.start(r.now);
    return r.round;
  };
  r.next = () => r.round.next(r.now);
  r.types = () => r.events.map((e) => e.type).filter((t, i, a) => t !== a[i - 1]).join(" ");
  return r;
}

// ---------------------------------------------------------------- the lessons as data

console.log("Lessons as data");
check("two lessons, in order", DECK_LESSONS.map((l) => `${l.number} ${l.id}`).join() === "1 find,2 mixer");
{
  const parts = find.areas.flatMap(areaParts);
  const mapped = new Set(map.controls.map((c) => c.part));
  check("the two contour knobs say what they do", ["front.deckContour", "front.xfContour"].every((p) => parts.includes(p) && actionOf(p).about));
  check("every part asked for is on the picture, in the map, named and described", parts.every((p) => PARTS[p] && mapped.has(p) && nameOf(p) !== p && whereOf(p) && actionOf(p).how), parts.length);
  check("no part is in two areas", new Set(parts).size === parts.length);
  check("no two parts asked for share a name", new Set(parts.map(nameOf)).size === parts.length);
  const left = [...mapped].filter((p) => !parts.includes(p)).sort();
  check("left out: the six FX buttons and the two Shifts, nothing else", left.join() === "deck1.shift,deck2.shift,fx.1,fx.2,fx.3,fx.4,fx.5,fx.6", left.join());
  const keys = parts.map((p) => map.controls.find((c) => c.part === p).messages[0].key);
  check("no two parts asked for send the same message", new Set(keys).size === keys.length);
  check("a role names both decks or channels", partsOf("deck.cue").join() === "deck1.cue,deck2.cue" && partsOf("channel.low").join() === "ch1.low,ch2.low" && partsOf("fx.tap").join() === "fx.tap" && roleOf("ch2.low") === "channel.low");
}
{
  const settings = mixer.sets.flatMap((s) => s.settings.map((x) => [s, x]));
  check("every setting has words, a sound and a tip", settings.every(([, x]) => x.words && x.sound && x.tip));
  check("every setting names knobs or faders", settings.every(([, x]) => [1, 2].every((ch) => placesOf(x, ch).every((p) => PARTS[p.part] && ["knob", "vfader", "hfader"].includes(PARTS[p.part].shape) && p.at >= 0 && p.at <= 1))));
  check("no words are left unfilled", settings.every(([, x]) => [x.words, x.sound].every((t) => !/[{}]|undefined/.test(fill(t, 1)))));
  const mine = mixer.sets[0].settings.find((s) => s.key === "xmine");
  check("the crossfader's end follows the channel", placesOf(mine, 1)[0].at === 0 && placesOf(mine, 2)[0].at === 1 && fill(mine.words, 2).includes("right, to channel 2"));
}

// ---------------------------------------------------------------- lesson 1

console.log("\nFind the control: right answers");
{
  // Every control there is, worked once, with nothing known about any of them beforehand.
  const missed = [];
  for (const part of find.areas.flatMap(areaParts)) {
    const r = rig();
    const round = r.find(part);
    r.work(part);
    if (!round.item().first || r.types() !== "found") missed.push(`${part}: ${r.types()}`);
  }
  check("each of the controls answers its own prompt, first time", missed.length === 0, missed.join("; "));
}
{
  const r = rig();
  const round = r.find("ch1.mid", "deck1.cue");
  r.wait(2000);
  r.slide("ch1.mid", 80);
  check("the time is from the prompt to the move", round.item().ms >= 2000 && round.item().ms < 2100, round.item().ms);
  r.press("deck1.cue");
  check("nothing moves on by itself", round.items.length === 1 && round.phase === "answered");
  r.next();
  check("next opens the next prompt, and an earlier press does not answer it", round.phase === "open" && round.item().part === "deck1.cue");
  r.press("deck1.cue");
  r.next();
  check("next after the last prompt ends the round", round.phase === "done" && round.items.every((i) => i.first));
}
{
  const r = rig();
  const round = r.find("ch1.paddle");
  r.paddle(1);
  check("a paddle's burst finds the paddle and nothing else", round.item().first && r.types() === "found");
}
{
  const r = rig();
  const round = r.find("deck1.scroll");
  r.press("deck1.scroll");
  check("pressing the Scroll/Load knob instead of turning it still finds it", round.item().first);
}

console.log("\nFind the control: wrong answers");
{
  const r = rig();
  const round = r.find("ch1.mid");
  check("the picture is dark until then", round.lit === false);
  r.slide("ch1.high", 90);
  check("another knob is a wrong answer, named, counted once however long it turns", round.item().wrongs.join() === "ch1.high" && r.events.filter((e) => e.type === "wrong").length === 1);
  check("a wrong answer lights the control, and the prompt stays open", round.lit && round.phase === "open");
  r.slide("ch1.high", 60);
  check("putting the wrong one back is not another wrong answer", round.item().wrongs.length === 1);
  r.slide("ch1.mid", 90);
  check("then the right one is found, but not first time", round.phase === "answered" && !round.item().first && round.item().ms !== null);
}
{
  const r = rig();
  const round = r.find("deck1.cue");
  r.press("deck2.cue");
  check("the same button on the other deck is wrong, and known as its twin", round.item().wrongs[0] === "deck2.cue" && twinOf("deck2.cue") === "deck1.cue" && twinOf("ch1.low") === "ch2.low");
}
{
  const r = rig();
  const round = r.find("fx.depth");
  r.slide("fx.depth", 40);
  const again = r.find("fx.depth");
  r.paddle(1, { depth: 90 });
  check("a paddle's burst does not answer for FX Depth, even with a new value", round.item().first && again.phase === "open" && again.item().wrongs.join() === "ch1.paddle");
  r.paddle(2, { depth: 90 });
  check("nor do the FX buttons it reports", again.item().wrongs.join() === "ch1.paddle,ch2.paddle");
}
{
  const r = rig();
  const round = r.find("deck1.sync");
  r.press("deck2.shift");
  check("a Shift is one wrong answer, not two, and not blamed on a deck", round.item().wrongs.length === 1 && nameOf(round.item().wrongs[0]) === "a Shift button");
  r.send(0x9f, 65, 127);
  r.send(0x94, 54, 127);
  check("a message no control in the map sends is ignored", round.item().wrongs.length === 1);
}
{
  const r = rig();
  const round = r.find("deck1.cue", "ch1.low", "deck2.cue");
  round.hint();
  check("a hint lights the control", round.lit);
  r.press("deck1.cue");
  check("and the answer no longer counts as first time", round.item().ms !== null && round.item().first === false);
  r.next();
  check("the next prompt starts dark", round.lit === false);
  round.skip(r.now);
  check("a skipped prompt has no time and is not found", round.phase === "answered" && round.item().ms === null && !round.item().first);
}

console.log("\nFind the control: putting things back");
{
  const r = rig();
  const round = r.find("ch1.fader", "ch1.pfl", "deck1.slip", "deck1.cue", "deck1.sync");
  r.slide("ch1.fader", 100);
  r.next();
  r.slide("ch1.fader", 60);
  check("the last control going back after Next is not a wrong answer", round.item().wrongs.length === 0 && r.events.at(-1).type === "putback");
  r.press("ch1.pfl");
  r.press("ch1.pfl");
  r.next();
  r.press("ch1.pfl");
  check("nor is a toggle being pressed again", round.item().wrongs.length === 0);
  r.press("deck1.slip");
  r.next();
  r.press("deck1.cue");
  r.next();
  r.press("deck1.cue");
  check("but a plain button from the last prompt is, since it needs no putting back", round.item().wrongs.join() === "deck1.cue");
}
{
  const r = rig();
  const round = r.find("deck1.pad3", "deck1.pad4");
  r.press("deck1.modeRoll");
  r.press("deck1.modeHotCue");
  check("Hot Cue after a wrong pad mode puts the pads back, and is not a second wrong", round.item().wrongs.join() === "deck1.modeRoll");
}

console.log("\nFind the control: what the unit sends by itself");
{
  const twitchers = [["ch1.fader", 1], ["ch2.level", 1], ["deck2.stopTime", 1], ["front.xfContour", 1], ["front.deckContour", 3]];
  for (const [part, steps] of twitchers) {
    for (const [target, what] of [[part, "asked for"], ["deck1.cue", "not asked for"]]) {
      const r = rig();
      const round = r.find(target);
      for (let i = 0; i < 400; i++) r.value(part, 72 + (i % 2) * steps);
      check(`${part} twitching by ${steps}, ${what}: no answer`, round.phase === "open" && r.events.length === 0 && !round.hasMoved(part));
    }
  }
}
{
  const r = rig();
  const round = r.find("deck1.cue");
  r.turn(1, 20000);
  check("a running platter is not a wrong answer", r.events.length === 0);
  r.press("deck1.cue");
  check("and does not get in the way of the right one", round.item().first);
}
{
  const r = rig();
  const round = r.find("deck1.platter");
  r.turn(1, 20000);
  check("a running platter does not answer for itself", round.phase === "open");
  r.turn(1, -40);
  check("nor does a touch that hardly turns it back", round.phase === "open");
  r.turn(1, -100);
  check("a hand pulling it back does", round.item().first);
}
{
  const r = rig();
  const round = r.find("deck1.startStop", "ch1.low");
  r.press("deck1.startStop");
  r.next();
  r.turn(1, 5000);
  r.press("deck1.startStop");
  r.turn(1, 300);
  check("starting and then stopping the record leaves no wrong answers", round.item().wrongs.length === 0);
}
{
  const r = rig();
  const round = r.find("deck1.scroll");
  r.clicks("deck1.scroll", 1);
  check("one click of an endless knob is not an answer", round.phase === "open");
  r.clicks("deck1.scroll", 1);
  check("two are", round.item().first);
}
{
  const r = rig();
  r.slide("ch1.low", 30);
  const round = r.find("ch1.low");
  r.slide("ch1.low", 37);
  check("a nudge of 7 steps is not yet an answer", round.phase === "open");
  r.slide("ch1.low", 38);
  check("8 steps is", round.item().first);
}
{
  const r = rig();
  const round = r.find("deck1.cue");
  r.deck.handle(messageOf([0x90, 1, 127]), 0);
  round.hear(r.deck.byKey.get("note ch1 n1"), messageOf([0x90, 1, 127]), r.now - 50);
  check("a press sent before the prompt opened does not answer it", round.phase === "open");
}

console.log("\nFind the control: choosing a round and its numbers");
{
  const pads = areaOf("pads");
  let ordered = true;
  let sized = true;
  for (let seed = 0; seed < 200; seed++) {
    const round = pickFindRound(pads, find.size, [], seeded(seed));
    sized &&= round.length === 8 && new Set(round).size === 8;
    const rank = round.map((p) => (!p.includes(".mode") ? 0 : p.endsWith("HotCue") ? 1 : 2));
    ordered &&= rank.every((x, i) => i === 0 || x >= rank[i - 1]);
  }
  check("a round is eight different controls", sized);
  check("the pad modes come after the pads, Hot Cue before the others", ordered);
  check("a small area asks for all of it", pickFindRound(areaOf("effects"), find.size, [], seeded(1)).sort().join() === "ch1.paddle,ch2.paddle,fx.beat,fx.depth,fx.tap");
}
{
  const area = areaOf("mixer");
  const rounds = [];
  const rand = seeded(5);
  const asked = new Set();
  for (let i = 0; i < 3; i++) {
    const parts = pickFindRound(area, find.size, rounds, rand);
    parts.forEach((p) => asked.add(p));
    rounds.push({ items: parts.map((part, k) => ({ part, first: i > 0 || k > 0, ms: 1000, wrongs: [], hinted: false, skipped: false })) });
  }
  check("three mixer rounds cover the whole mixer", asked.size === areaParts(area).length, `${asked.size} of ${areaParts(area).length}`);
  check("a control missed in one round is in the next", rounds[1].items.some((i) => i.part === rounds[0].items[0].part));
}
const findItem = (part, ms, extra = {}) => ({ part, ms, wrongs: [], hinted: false, skipped: false, first: ms !== null && !extra.wrongs && !extra.hinted, ...extra });
{
  const before = { items: [findItem("ch1.low", 9000), findItem("ch1.mid", 7000, { wrongs: ["ch1.high"] }), findItem("ch1.high", 6000), findItem("mixer.main", null, { skipped: true })] };
  const after = { items: [findItem("ch1.low", 3000), findItem("ch1.mid", 2000), findItem("ch1.high", 4000), findItem("mixer.main", 6000, { hinted: true })] };
  const a = summariseFind(before);
  const b = summariseFind(after);
  check("half found first time: not complete yet", !a.complete && a.first === 2 && a.stats[0].value === "2 of 4");
  check("the skipped one is the thing to work on", a.focus.part === "mixer.main" && a.focus.why === "skipped");
  check("three of four: close enough, complete", b.complete && b.first === 3);
  check("then the one that needed a hint", b.focus.part === "mixer.main" && b.focus.why === "hinted");
  check("typical time is the middle one, without the one never found", a.typicalMs === 7000 && b.typicalMs === 3500);
  check("compared with the round before", changeSince(b.stats[0], a).text === "1 more" && changeSince(b.stats[1], a).text === "3.5 s quicker" && changeSince(b.stats[1], a).better);
  check("each control is compared with the last time it was found", lastTimeFor("ch1.mid", [before, after], 1) === 7000 && lastTimeFor("mixer.main", [before, after], 1) === null);
  const clean = summariseFind({ items: [findItem("ch1.low", 1000), findItem("ch1.mid", 4000)] });
  check("all found: the slowest is the thing to work on", clean.focus.part === "ch1.mid" && clean.focus.why === "slowest");
  const mixed = summariseFind({ items: [findItem("ch1.low", 1000), findItem("ch1.mid", 900, { wrongs: ["ch1.high"] })] });
  check("a mixed-up pair is named", mixed.focus.why === "wrong" && mixed.focus.instead === "ch1.high");
  const none = summariseFind({ items: [findItem("ch1.low", null, { skipped: true })] });
  check("a round with nothing found still adds up", !none.complete && none.stats[1].value === "none found" && changeSince(none.stats[1], a) === null);
}

// ---------------------------------------------------------------- lesson 2

/** Play a whole mixer round. aim(place, ask) says where the hand really puts it. */
function playMixer(setId, channel, aim, { seed = 1, hintWords = false } = {}) {
  const r = rig();
  const round = createMixerRound(mixer.sets.find((s) => s.id === setId), channel, r.deck, seeded(seed));
  r.round = round;
  round.start(r.now);
  while (round.phase !== "done") {
    if (hintWords && !round.ask().shown) round.hint();
    for (const p of round.ask().places) {
      const to = Math.max(0, Math.min(127, Math.round(aim(p, round.ask()) * 127)));
      r.slide(p.part, to < 64 ? to + 30 : to - 30); // away first, so that every setting is a move
      r.slide(p.part, to);
    }
    if (!round.check(r.now)) throw new Error(`Could not check ${round.ask().key}`);
    round.next(r.now);
  }
  return { r, round, sum: summariseMixer(round) };
}

console.log("\nRead the mixer");
for (const set of mixer.sets) {
  for (const channel of [1, 2]) {
    const { round, sum } = playMixer(set.id, channel, (p) => p.at);
    check(`${set.id}, channel ${channel}, set exactly: complete, all on target`, sum.complete && sum.near === set.settings.length && sum.stats.every((s) => s.rating === 0) && round.items.length === set.settings.length * 2);
  }
}
{
  const { round } = playMixer("faders", 1, (p) => p.at);
  check("the first half is on the picture, the second in words only", round.items.slice(0, 6).every((i) => i.shown) && round.items.slice(6).every((i) => !i.shown));
  check("both halves ask for the same settings, in another order", round.items.slice(0, 6).map((i) => i.key).sort().join() === round.items.slice(6).map((i) => i.key).sort().join() && round.items.slice(0, 6).map((i) => i.key).join() !== round.items.slice(6).map((i) => i.key).join());
  const keys = ["a", "b", "c", "d"];
  check("the words never start with the setting just done", Array.from({ length: 200 }, (_, s) => wordsOrder(keys, seeded(s))).every((o) => o[0] !== "d" && o.length === 4) && wordsOrder(keys, () => 0.999)[0] !== "d");
}
{
  const inward = (d) => (p) => p.at + (p.at > 0.5 ? -d : d);
  const close = playMixer("knobs", 1, (p, ask) => (ask.shown ? p.at : inward(0.09)(p)));
  check("9% out from words: close, still complete", close.sum.complete && close.sum.stats[1].rating === 1 && close.sum.shownMiss < 0.01, close.sum.stats.map((s) => s.value).join(", "));
  const far = playMixer("knobs", 1, (p, ask) => (ask.shown ? p.at : inward(0.2)(p)));
  check("20% out from words: not complete, though the picture half was perfect", !far.sum.complete && far.sum.near === 0 && far.sum.stats[2].rating === 0);
  check("compared with the round before", changeSince(close.sum.stats[1], far.sum).text === "11% nearer" && changeSince(close.sum.stats[0], far.sum).text === "6 more", changeSince(close.sum.stats[1], far.sum).text);
  const one = playMixer("knobs", 2, (p, ask) => (!ask.shown && ask.key === "highHalf" ? 0.5 : p.at));
  check("the setting furthest out is the thing to work on, with which way", one.sum.complete && one.sum.focus.key === "highHalf" && one.sum.focus.part === "ch2.high" && missText(one.sum.focus.part, one.sum.focus.off) === "25% too far right", missText(one.sum.focus.part, one.sum.focus.off));
  check("with every setting on target there is nothing left to work on", playMixer("knobs", 1, (p) => p.at).sum.focus.landed && !close.sum.focus.landed && !one.sum.focus.landed);
  const helped = playMixer("faders", 1, (p) => p.at, { hintWords: true });
  check("settings done with the picture's help do not count as read from words", helped.sum.near === 0 && !helped.sum.complete && helped.sum.focus.hinted && !helped.sum.focus.landed);
  const part = playMixer("channel", 1, (p, ask) => (!ask.shown && p.part === "ch1.filter" ? 0.3 : p.at));
  check("a setting is only as near as its furthest-out control", part.sum.near === 1 && part.sum.focus.part === "ch1.filter", part.sum.stats[0].value);
}
{
  check("rating bands", [0, 0.05, -0.06, 0.12, 0.13].map(ratingOf).join() === "0,0,1,1,2");
  check("a miss in words", missText("ch1.fader", 0.1) === "10% too high" && missText("ch1.fader", -0.1) === "10% too low" && missText("mixer.crossfader", -0.1) === "10% too far left" && missText("ch1.low", 0.001) === "exactly there");
  check("the EQ's centre detent is exactly the centre", ratingOf(64 / 127 - CENTRE) === 0 && CENTRE * 127 === 64);
}
{
  const r = rig();
  const round = createMixerRound(mixer.sets[0], 1, r.deck, seeded(1));
  r.round = round;
  round.start(r.now);
  check("a fader that has not moved in this visit is unknown and cannot be checked", round.status().unknown.join() === "ch1.fader" && !round.status().ready && round.check(r.now) === null);
  r.at["ch1.fader"] = 64;
  for (let i = 0; i < 100; i++) r.value("ch1.fader", 63 + (i % 2));
  check("twitching gives its place away, but it still has to be moved", round.status().unknown.length === 0 && !round.status().moved && round.check(r.now) === null);
  r.slide("ch1.high", 90);
  check("another knob is named, and does not make the setting ready", r.events.at(-1).type === "other" && r.events.at(-1).part === "ch1.high" && !round.status().ready);
  r.slide("ch1.fader", 80);
  r.slide("ch1.fader", 64);
  check("moved away and back, it can be checked", round.status().ready);
  check("the picture shows the place in the first half", round.lit);
  const item = round.check(r.now);
  check("a check reads the fader where it is", Math.abs(item.places[0].now - 64 / 127) < 1e-9 && round.phase === "answered");
  r.slide("ch1.fader", 127);
  check("moving it afterwards changes nothing, and nothing moves on", round.items.length === 1 && round.phase === "answered" && round.item().places[0].now < 0.6);
  round.next(r.now);
  check("the next setting has to be moved for, even if the fader is already there", round.ask().key === "up" && !round.status().ready);
}
{
  const { round } = playMixer("channel", 2, (p) => p.at);
  const saved = JSON.parse(JSON.stringify({ items: round.items }));
  check("a saved round adds up the same", JSON.stringify(summariseMixer(saved).stats) === JSON.stringify(summariseMixer(round).stats));
}

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
