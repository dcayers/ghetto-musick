/**
 * A schematic of the Rane One: where every control sits, as plain data.
 *
 * This is our own drawing, not a copy of anyone's artwork. The positions and
 * names follow the top and front panel diagrams in Serato's RANE ONE
 * Quickstart Guide:
 * https://support.serato.com/hc/en-us/articles/17935506305295-RANE-ONE-Quickstart-Guide
 *
 * Each part is keyed by an id that controls.js refers to. x and y are the
 * centre of the part. lp says where its label goes: "a" above, "b" below,
 * "i" inside.
 */

export const VIEW = { x: 88, y: 84, w: 1282, h: 724 };

const DECK_2_OFFSET = 755;
const FRONT_Y = 748;

const knob = (x, y, label, r = 12, lp = "b") => ({ shape: "knob", x, y, r, label, lp });
const button = (x, y, w, h, label, lp = "a") => ({ shape: "button", x, y, w, h, label, lp });
const toggle = (x, y, label, lp = "b") => ({ shape: "switch", x, y, w: 26, h: 10, label, lp });

function deckParts(n, dx) {
  const parts = {
    scroll: knob(131, 140, "SCROLL/LOAD", 11, "a"),
    back: button(131, 172, 28, 14, "BACK", "b"),
    platter: { shape: "platter", x: 317, y: 335, r: 188 },
    search: { shape: "strip", x: 507, y: 133, w: 166, h: 26, label: "SEARCH", lp: "b" },
    stopTime: knob(563, 190, "STOP TIME", 12),
    slip: button(563, 243, 26, 26, "SLIP"),
    censor: button(563, 296, 26, 26, "CENSOR"),
    tempo: { shape: "vfader", x: 563, y: 498, w: 24, h: 200, label: "TEMPO", lp: "a" },
    range: button(491, 517, 26, 26, "RANGE"),
    shift: button(140, 513, 28, 28, "SHIFT"),
    cue: button(140, 562, 24, 14, "CUE"),
    sync: button(180, 562, 24, 14, "SYNC"),
    startStop: button(164, 628, 72, 66, "START·STOP", "i"),
    modeHotCue: button(236, 560, 22, 22, "HOT CUE"),
    modeSavedLoop: button(280, 560, 22, 22, "SAVED LOOP"),
    modeRoll: button(322, 560, 22, 22, "ROLL"),
    modeSampler: button(364, 560, 22, 22, "SAMPLER"),
    modeSlicer: button(404, 560, 22, 22, "SLICER"),
    paramLeft: button(459, 562, 24, 14, "◂", "i"),
    paramRight: button(491, 562, 24, 14, "▸", "i"),
    loop: button(475, 612, 62, 17, "LOOP ON/OFF"),
    loopHalve: button(459, 653, 24, 14, "x1/2"),
    loopDouble: button(491, 653, 24, 14, "x2"),
    bendMinus: button(545, 653, 24, 14, "−", "i"),
    bendPlus: button(577, 653, 24, 14, "+", "i"),
  };
  [244, 294, 344, 395].forEach((x, col) => {
    parts[`pad${col + 1}`] = { shape: "pad", x, y: 604, w: 44, h: 40, label: String(col + 1), lp: "i" };
    parts[`pad${col + 5}`] = { shape: "pad", x, y: 652, w: 44, h: 40, label: String(col + 5), lp: "i" };
  });
  return Object.fromEntries(Object.entries(parts).map(([id, p]) => [`deck${n}.${id}`, { ...p, x: p.x + dx }]));
}

function channelParts(n, x, innerX, paddleX) {
  return {
    [`ch${n}.level`]: knob(x, 133, "LEVEL"),
    [`ch${n}.high`]: knob(x, 188, "HIGH"),
    [`ch${n}.mid`]: knob(x, 240, "MID"),
    [`ch${n}.low`]: knob(x, 293, "LOW"),
    [`ch${n}.filter`]: knob(x, 350, "LP/HP"),
    [`ch${n}.input`]: toggle(innerX, 116, `INPUT ${n}`),
    [`ch${n}.paddle`]: { shape: "paddle", x: paddleX, y: 428, w: 50, h: 54, label: `FX PADDLE ${n}`, lp: "a" },
    [`ch${n}.pfl`]: button(innerX, 489, 24, 14, "CUE"),
    [`ch${n}.fader`]: { shape: "vfader", x, y: 556, w: 24, h: 136, label: `CH ${n}`, lp: "b" },
  };
}

export const PARTS = {
  ...deckParts(1, 0),
  ...deckParts(2, DECK_2_OFFSET),
  ...channelParts(1, 636, 697, 690),
  ...channelParts(2, 818, 757, 766),

  "mixer.main": knob(727, 170, "MAIN"),
  "mixer.booth": knob(727, 222, "BOOTH"),
  "mixer.crossfader": { shape: "hfader", x: 727, y: 652, w: 96, h: 24, label: "CROSSFADER", lp: "b" },

  "fx.depth": knob(694, 275, "DEPTH"),
  "fx.tap": button(727, 292, 24, 14, "TAP"),
  "fx.beat": knob(761, 275, "BEAT", 10),
  "fx.1": button(694, 330, 24, 14, "FX 1"),
  "fx.2": button(727, 330, 24, 14, "FX 2"),
  "fx.3": button(760, 330, 24, 14, "FX 3"),
  "fx.4": button(694, 362, 24, 14, "FX 4"),
  "fx.5": button(727, 362, 24, 14, "FX 5"),
  "fx.6": button(760, 362, 24, 14, "FX 6"),

  "front.mic1On": toggle(170, FRONT_Y, "MIC 1 ON"),
  "front.mic1Level": knob(214, FRONT_Y, "LEVEL", 10),
  "front.mic1Low": knob(254, FRONT_Y, "LOW", 10),
  "front.mic1High": knob(294, FRONT_Y, "HIGH", 10),
  "front.mic2On": toggle(350, FRONT_Y, "AUX/MIC 2"),
  "front.mic2Level": knob(394, FRONT_Y, "LEVEL", 10),
  "front.mic2Low": knob(434, FRONT_Y, "LOW", 10),
  "front.mic2High": knob(474, FRONT_Y, "HIGH", 10),
  "front.deck1Reverse": toggle(588, FRONT_Y, "DECK 1 REV"),
  "front.deckContour": knob(638, FRONT_Y, "CONTOUR", 10),
  "front.deck2Reverse": toggle(688, FRONT_Y, "DECK 2 REV"),
  "front.xfContour": knob(818, FRONT_Y, "CONTOUR", 10),
  "front.xfReverse": toggle(866, FRONT_Y, "REVERSE"),
  "front.cueMix": knob(997, FRONT_Y, "CUE MIX", 10),
  "front.splitCue": toggle(1048, FRONT_Y, "SPLIT"),
  "front.cueLevel": knob(1100, FRONT_Y, "CUE LEVEL", 10),
};

const PANELS = [
  { x: 98, y: 98, w: 502, h: 589, title: "DECK 1", tx: 250 },
  { x: 600, y: 98, w: 253, h: 589, title: "", tx: 0 },
  { x: 853, y: 98, w: 507, h: 589, title: "DECK 2", tx: 1005 },
  { x: 98, y: 704, w: 1262, h: 90, title: "", tx: 0 },
];

/** Captions that label a group rather than a single control. */
const CAPTIONS = [
  ...[0, DECK_2_OFFSET].flatMap((dx) => [
    { x: 475 + dx, y: 549, text: "PARAMETER" },
    { x: 561 + dx, y: 641, text: "PITCH BEND" },
  ]),
  { x: 232, y: 722, text: "MIC 1" },
  { x: 412, y: 722, text: "MIC 2 / AUX" },
  { x: 638, y: 722, text: "DECK CONTOUR" },
  { x: 840, y: 722, text: "CROSSFADER CONTOUR" },
  { x: 1048, y: 722, text: "HEADPHONES" },
  { x: 1262, y: 752, text: "FRONT PANEL" },
  { x: 1262, y: 763, text: "(the face toward you)" },
];

/** The rectangle a part occupies, for drawing its highlight. */
export function bbox(p) {
  if (p.shape === "knob" || p.shape === "platter") return { x: p.x - p.r, y: p.y - p.r, w: p.r * 2, h: p.r * 2, round: true };
  return { x: p.x - p.w / 2, y: p.y - p.h / 2, w: p.w, h: p.h, round: false };
}

function drawPart(p) {
  const b = bbox(p);
  const rect = (x, y, w, h, rx, cls = "ink") => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;
  switch (p.shape) {
    case "knob":
      return `<circle class="ink" cx="${p.x}" cy="${p.y}" r="${p.r}"/><line class="ink" x1="${p.x}" y1="${p.y - p.r}" x2="${p.x}" y2="${p.y - p.r * 0.35}"/>`;
    case "platter":
      return (
        `<circle class="ink" cx="${p.x}" cy="${p.y}" r="${p.r}"/>` +
        `<circle class="ink thin" cx="${p.x}" cy="${p.y}" r="${p.r - 16}"/>` +
        `<circle class="ink thin" cx="${p.x}" cy="${p.y}" r="38"/>` +
        `<circle class="ink thin" cx="${p.x}" cy="${p.y}" r="5"/>` +
        `<line class="ink" x1="${p.x + 60}" y1="${p.y}" x2="${p.x + p.r - 24}" y2="${p.y}"/>`
      );
    case "vfader":
      return `<line class="ink" x1="${p.x}" y1="${b.y}" x2="${p.x}" y2="${b.y + b.h}"/>` + rect(p.x - 11, p.y - 7, 22, 14, 2, "ink solid");
    case "hfader":
      return `<line class="ink" x1="${b.x}" y1="${p.y}" x2="${b.x + b.w}" y2="${p.y}"/>` + rect(p.x - 7, p.y - 11, 14, 22, 2, "ink solid");
    case "switch":
      return rect(b.x, b.y, b.w, b.h, b.h / 2) + `<circle class="ink solid" cx="${b.x + b.h / 2}" cy="${p.y}" r="${b.h / 2 - 2}"/>`;
    case "paddle":
      return rect(b.x, b.y, b.w, b.h, 4) + rect(p.x - 14, p.y - 14, 28, 28, 3, "ink thin");
    case "pad":
      return rect(b.x, b.y, b.w, b.h, 4);
    default:
      return rect(b.x, b.y, b.w, b.h, 2);
  }
}

function drawLabel(p) {
  if (!p.label) return "";
  const b = bbox(p);
  const y = p.lp === "a" ? b.y - 4 : p.lp === "b" ? b.y + b.h + 10 : p.y + (p.shape === "pad" ? 5 : 3);
  const cls = p.shape === "pad" ? "lbl big" : p.lp === "i" ? "lbl inside" : "lbl";
  return `<text class="${cls}" x="${p.x}" y="${y}">${p.label}</text>`;
}

/** The whole schematic as an SVG string. Each part is a <g data-part="id">. */
export function deckSvg() {
  const panels = PANELS.map(
    (p) =>
      `<rect class="panel" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="6"/>` +
      (p.title ? `<text class="panelTitle" x="${p.tx}" y="${p.y + 20}">${p.title}</text>` : ""),
  ).join("");
  const captions = CAPTIONS.map((c) => `<text class="lbl caption" x="${c.x}" y="${c.y}">${c.text}</text>`).join("");
  const parts = Object.entries(PARTS)
    .map(([id, p]) => {
      const b = bbox(p);
      const hit = `<rect class="hit" x="${b.x - 4}" y="${b.y - 4}" width="${b.w + 8}" height="${b.h + 8}" rx="${b.round ? b.w : 4}"/>`;
      return `<g class="part" data-part="${id}">${hit}${drawPart(p)}${drawLabel(p)}</g>`;
    })
    .join("");
  return (
    `<svg viewBox="${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}" role="img" aria-label="Schematic of the Rane One top and front panels">` +
    `${panels}${captions}${parts}<rect id="ring" class="ring" x="0" y="0" width="0" height="0" visibility="hidden"/></svg>`
  );
}
