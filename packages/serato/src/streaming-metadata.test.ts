import { describe, expect, it } from "vitest";

import { parseStreamingMetadata } from "./streaming-metadata.js";

/**
 * Streaming metadata parsing — ADR-0010, "S1 addendum".
 *
 * The fixture is synthetic but keeps the shape of a real
 * `Metadata/Spotify/<id>.xml`: the same document element, the same order of
 * elements, and the same repeats of `BPM` and `Label` further down that make a
 * first-match reader wrong. The real files are not committed — they are a
 * record of what someone played.
 */

const FIXTURE = `<SSLMetadata>
    <Name>Strobe (Radio Edit) [E]</Name>
    <Artist>deadmau5</Artist>
    <Album>For Lack of a Better Name</Album>
    <Genre></Genre>
    <Length>03:07.60</Length>
    <Size>0.0MB</Size>
    <ByteSize>0</ByteSize>
    <BPM>128.00</BPM>
    <Label></Label>
    <Year></Year>
    <Key>8A</Key>
    <GaindB>0.000000</GaindB>
    <AutoGain>-2.317662</AutoGain>
    <PlayCount>1</PlayCount>
    <AlbumArt>
        <Art filename="4uLU6hMCjMI75M1A2tKUQC.jpg" index="0"/>
    </AlbumArt>
    <Markers>
        <Marker type="1" index="0">
            <Position>42687</Position>
            <Color>13369344</Color>
            <Label>Drop</Label>
        </Marker>
        <Marker type="0" index="1"/>
    </Markers>
    <Flips/>
    <BeatGrid>
        <BeatGridMarker>
            <Position>0.188010</Position>
            <BPM>64.000000</BPM>
        </BeatGridMarker>
    </BeatGrid>
    <Track></Track>
</SSLMetadata>
`;

describe("parseStreamingMetadata", () => {
  it("reads the fields Serato stores for a streaming track", () => {
    expect(parseStreamingMetadata(FIXTURE)).toMatchObject({
      title: "Strobe (Radio Edit) [E]",
      artist: "deadmau5",
      album: "For Lack of a Better Name",
      genre: "",
      bpm: "128.00",
      key: "8A",
      length: "03:07.60",
    });
  });

  it("reads only the top level, not a beat-grid tempo or a cue label", () => {
    // The beat grid repeats `BPM` and every cue has a `Label`. Remove the
    // track's own tempo and the grid's must not stand in for it.
    const withoutTempo = FIXTURE.replace("    <BPM>128.00</BPM>\n", "");

    expect(parseStreamingMetadata(withoutTempo)?.bpm).toBeUndefined();
  });

  it("decodes the character references Serato escapes a title with", () => {
    const xml = FIXTURE.replace(
      "Strobe (Radio Edit) [E]",
      "Tom &amp; Jerry &lt;Live&gt; &quot;A&quot; &apos;B&apos; &#233;&#x1F3A7;",
    );

    expect(parseStreamingMetadata(xml)?.title).toBe(`Tom & Jerry <Live> "A" 'B' é🎧`);
  });

  it("decodes once, so an escaped reference stays text", () => {
    const xml = FIXTURE.replace("Strobe (Radio Edit) [E]", "&amp;lt;");

    expect(parseStreamingMetadata(xml)?.title).toBe("&lt;");
  });

  it("leaves a reference that names no character as written", () => {
    const xml = FIXTURE.replace("Strobe (Radio Edit) [E]", "A &nbsp; B &#xFFFFFFFF; C &#0;");

    expect(parseStreamingMetadata(xml)?.title).toBe("A &nbsp; B &#xFFFFFFFF; C &#0;");
  });

  it("reports what it saw and did not interpret", () => {
    // Cue points and the beat grid are in here: knowing that they were not
    // read is the difference between "no cues" and "cues not looked at".
    expect(parseStreamingMetadata(FIXTURE)?.unmappedElements).toEqual([
      "AlbumArt",
      "AutoGain",
      "BeatGrid",
      "ByteSize",
      "GaindB",
      "Markers",
      "PlayCount",
      "Size",
    ]);
  });

  it("keeps the first value when an element repeats", () => {
    const xml = FIXTURE.replace("<Artist>deadmau5</Artist>", "<Artist>deadmau5</Artist><Artist>Kaskade</Artist>");

    expect(parseStreamingMetadata(xml)?.artist).toBe("deadmau5");
  });

  it("is not fooled by a tag inside a comment or an attribute", () => {
    const xml = `<SSLMetadata>
      <!-- <Name>Commented out</Name> -->
      <Art filename="a>b.jpg" note="<Name>In an attribute</Name>"/>
      <Name>Real</Name>
    </SSLMetadata>`;

    expect(parseStreamingMetadata(xml)?.title).toBe("Real");
  });

  it("returns null for a document that is not Serato metadata", () => {
    expect(parseStreamingMetadata("<plist><Name>Strobe</Name></plist>")).toBeNull();
    expect(parseStreamingMetadata("")).toBeNull();
    expect(parseStreamingMetadata("not xml at all")).toBeNull();
    expect(parseStreamingMetadata("</SSLMetadata>")).toBeNull();
  });

  it("yields the complete fields of a file that stops halfway", () => {
    // Serato writes these while it is running. A reader that threw on a
    // half-written file would fail the whole import over one track.
    const truncated = FIXTURE.slice(0, FIXTURE.indexOf("<Key>") + 7);

    const metadata = parseStreamingMetadata(truncated);
    expect(metadata?.title).toBe("Strobe (Radio Edit) [E]");
    expect(metadata?.bpm).toBe("128.00");
    expect(metadata?.key).toBeUndefined();
  });

  it("does not throw on mismatched or stray tags", () => {
    expect(() => parseStreamingMetadata("<SSLMetadata><Name>A</Artist></Name></x></y>")).not.toThrow();
    expect(() => parseStreamingMetadata("<SSLMetadata/>")).not.toThrow();
    expect(parseStreamingMetadata("<SSLMetadata/>")).toMatchObject({ title: undefined });
  });

  it("is deterministic, so re-import compares equal", () => {
    expect(parseStreamingMetadata(FIXTURE)).toEqual(parseStreamingMetadata(FIXTURE));
  });
});
