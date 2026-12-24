/**
 * Serato's per-track streaming metadata — ADR-0010, "S1 addendum".
 *
 * `database V2` is not the only place Serato records a streaming track. Every
 * Spotify track loaded onto a deck gets a small XML file of its own:
 *
 *   _Serato_/Metadata/Spotify/<spotify track id>.xml
 *
 * It holds what Serato learned by analysing the stream — tempo, key, running
 * time — next to the title, artist and album. The file stays after Serato has
 * dropped the track from `database V2`, which it does: in the reference
 * library nine tracks had a file here and one of them was in the database.
 * Reading only the database therefore imports a streaming-heavy library as
 * nearly empty.
 *
 * Pure: a string in, fields out, no filesystem. The id is not in the file —
 * like a crate's name, it lives only in the filename — so the caller that
 * read the file supplies it.
 *
 * Hand-written rather than a dependency, for the reason ADR-0010 gives for the
 * TLV parser: the shape is one flat list of elements, and a general XML parser
 * is a large thing to hand a file from someone else's disk.
 */

/**
 * `Metadata/<directory>` folders whose files are named by a provider's track
 * id, and the provider each one means.
 *
 * A closed list, like `STREAMING_EXTENSIONS` in `manifest.ts`: only Spotify
 * has been observed, and guessing that an unknown folder holds track ids would
 * import whatever happens to be in it.
 */
export const STREAMING_METADATA_DIRS: Readonly<Record<string, string>> = {
  Spotify: "spotify",
};

/** The document element of every file observed. */
const ROOT_ELEMENT = "SSLMetadata";

export interface SeratoStreamingMetadata {
  readonly title: string | undefined;
  readonly artist: string | undefined;
  readonly album: string | undefined;
  readonly genre: string | undefined;
  /** As written, e.g. "68.00". */
  readonly bpm: string | undefined;
  /** As written, e.g. "3A". */
  readonly key: string | undefined;
  /** Running time as written, e.g. "03:07.60". */
  readonly length: string | undefined;
  /**
   * Top-level elements that carry something and are not mapped to a field —
   * the honest unknown surface, as `unmappedTags` is for the database. Cue
   * points (`Markers`), loops and the beat grid are in here.
   */
  readonly unmappedElements: readonly string[];
}

/** One metadata file, with the identity its folder and filename carry. */
export interface SeratoStreamingCacheEntry {
  /** From the folder: `Metadata/Spotify` is "spotify". */
  readonly provider: string;
  /** From the filename: the provider's own id for the track. */
  readonly id: string;
  readonly metadata: SeratoStreamingMetadata;
}

/** Elements mapped to fields. Everything else is reported, not interpreted. */
const FIELD_ELEMENTS = {
  Name: "title",
  Artist: "artist",
  Album: "album",
  Genre: "genre",
  BPM: "bpm",
  Key: "key",
  Length: "length",
} as const;

/**
 * One tag: `<Name>`, `</Name>` or `<Art filename="…" index="0"/>`.
 *
 * Attribute values are matched as quoted runs so a `>` inside one does not end
 * the tag. The three alternatives start on different characters, so the match
 * cannot backtrack.
 */
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * Character references to text.
 *
 * One pass, so `&amp;lt;` decodes to the four characters `&lt;` that were
 * written rather than on to `<`. A reference that names no character is left
 * as it stands: a title that reads oddly is better than a parse that throws.
 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (!body.startsWith("#")) return NAMED_ENTITIES[body] ?? whole;

    const codePoint = body.startsWith("#x")
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    const valid =
      Number.isInteger(codePoint) &&
      codePoint > 0 &&
      codePoint <= 0x10ffff &&
      // Surrogates are halves of a character, not characters.
      !(codePoint >= 0xd800 && codePoint <= 0xdfff);
    return valid ? String.fromCodePoint(codePoint) : whole;
  });
}

interface OpenChild {
  readonly name: string;
  readonly contentStart: number;
  hasChildElements: boolean;
}

/**
 * Reads one metadata file.
 *
 * Returns null when the document is not an `SSLMetadata` one — a stray file in
 * the folder is not a track. Never throws: a file that stops halfway yields
 * the fields that were complete, the same way a truncated database yields the
 * records before the break.
 *
 * Only the document element's direct children are read. The same names recur
 * deeper — every beat-grid marker has a `BPM`, every cue a `Label` — and
 * taking the first `BPM` wherever it sits would work until Serato reorders the
 * file.
 */
export function parseStreamingMetadata(xml: string): SeratoStreamingMetadata | null {
  // Comments can hold anything, including text shaped like a tag.
  const source = xml.replace(/<!--[\s\S]*?-->/g, "");

  const values = new Map<string, string>();
  const carriers = new Set<string>();

  let rootSeen = false;
  let depth = 0;
  let open: OpenChild | null = null;

  for (const match of source.matchAll(TAG)) {
    const closing = match[1] === "/";
    const name = match[2] ?? "";
    const selfClosing = !closing && (match[3] ?? "").trimEnd().endsWith("/");

    if (depth === 0) {
      if (closing || name !== ROOT_ELEMENT) return null;
      rootSeen = true;
      if (selfClosing) break;
      depth = 1;
      continue;
    }

    if (closing) {
      if (depth === 2) {
        if (open !== null && open.name === name) {
          if (open.hasChildElements) {
            carriers.add(name);
          } else if (!values.has(name)) {
            values.set(name, decodeEntities(source.slice(open.contentStart, match.index)));
          }
        }
        open = null;
      }
      depth -= 1;
      if (depth === 0) break;
      continue;
    }

    if (depth === 1) {
      open = selfClosing
        ? null
        : { name, contentStart: match.index + match[0].length, hasChildElements: false };
    } else if (depth === 2 && open !== null) {
      open.hasChildElements = true;
    }
    if (!selfClosing) depth += 1;
  }

  // No tag at all: an empty file, or not XML.
  if (!rootSeen) return null;

  const field = (element: keyof typeof FIELD_ELEMENTS): string | undefined => values.get(element);

  for (const [name, value] of values) {
    if (value.trim() !== "") carriers.add(name);
  }
  const unmappedElements = [...carriers].filter((name) => !(name in FIELD_ELEMENTS)).sort();

  return {
    title: field("Name"),
    artist: field("Artist"),
    album: field("Album"),
    genre: field("Genre"),
    bpm: field("BPM"),
    key: field("Key"),
    length: field("Length"),
    unmappedElements,
  };
}
