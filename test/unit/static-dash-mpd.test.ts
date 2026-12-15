import { describe, expect, it } from "vitest";
import { parseStaticDashMpd } from "../../src/server/adapters/static-dash-mpd.js";

const params = {
  manifestUrl: "https://media.example.test/objects/version123/presentation.mpd",
  allowImmutableUrl: (url: URL) => url.origin === "https://media.example.test" && url.pathname.startsWith("/objects/version123/")
};
const mpd = (content: string, attrs = 'type="static" mediaPresentationDuration="PT12S"') =>
  `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${attrs}><Period>${content}</Period></MPD>`;
const base = `<AdaptationSet contentType="video" mimeType="video/mp4" codecs="av01.0.12M.08">
  <SegmentBase indexRange="500-699" indexRangeExact="true">
    <Initialization range="0-499"/>
  </SegmentBase>
  <Representation id="fourk" width="3840" height="2160" bandwidth="2500000">
    <BaseURL>video.mp4?objectId=1&amp;v=3%2F4</BaseURL>
  </Representation>
</AdaptationSet>`;
const template = `<AdaptationSet mimeType="audio/mp4" codecs="mp4a.40.2" lang="en">
  <SegmentTemplate initialization="audio-$RepresentationID$-init.mp4" media="audio-$Time$-$Number%03d$.m4s"
      timescale="2" presentationTimeOffset="100" startNumber="7">
    <SegmentTimeline><S t="100" d="8" r="2"/></SegmentTimeline>
  </SegmentTemplate>
  <Representation id="en" bandwidth="128000"/>
</AdaptationSet>`;

describe("static authorized DASH manifests", () => {
  it("handles MPD/Period/AdaptationSet/Representation inheritance and resolves same-object init/SIDX ranges", () => {
    const out = parseStaticDashMpd('<?xml version="1.0" encoding="UTF-8"?>' + mpd(base), params);
    expect(out).toMatchObject({ durationSec: 12, representations: [{
      id: "fourk", kind: "video", width: 3840, height: 2160, codec: "av01.0.12M.08",
      access: { kind: "segment_base", indexKind: "sidx", initialization: { offset: 0, length: 500 }, index: { offset: 500, length: 200 } }
    }]});
    const match = out.representations[0]!.access;
    expect(match.kind === "segment_base" && match.mediaUrl).toBe("https://media.example.test/objects/version123/video.mp4?objectId=1&v=3%2F4");
  });
  it("expands finite, exact timelines with explicit presentation offsets", () => {
    const out = parseStaticDashMpd(mpd(template), params).representations[0]!;
    expect(out).toMatchObject({ id: "en", kind: "audio", language: "en",
      access: { kind: "segment_template", initializationUrl: params.manifestUrl.replace("presentation.mpd", "audio-en-init.mp4"),
        segments: [{ startSec: 0, endSec: 4 }, { startSec: 4, endSec: 8 }, { startSec: 8, endSec: 12 }] }
    });
    const access = out.access;
    expect(access.kind === "segment_template" && access.segments.map(s => s.url.split("/").at(-1))).toEqual([
      "audio-100-007.m4s", "audio-108-008.m4s", "audio-116-009.m4s"
    ]);
  });

  const cases = [
    ["external entities", '<!DOCTYPE MPD [<!ENTITY url SYSTEM "file:///etc/hosts">]>' + mpd(base)],
    ["non-static MPDs", mpd(base, 'type="dynamic" mediaPresentationDuration="PT12S"')],
    ["additional periods", mpd(base).replace("</MPD>", "<Period/></MPD>")],
    ["nonzero Period start", mpd(base).replace("<Period>", '<Period start="PT1S">')],
    ["clock disagreement", mpd(base).replace("<Period>", '<Period duration="PT13S">')],
    ["unbounded repeat", mpd(template.replace('r="2"', 'r="-1"'))],
    ["timeline gap", mpd(template.replace('<S t="100" d="8" r="2"/>', '<S t="100" d="8"/><S t="110" d="8" r="1"/>'))],
    ["duplicated URL without an indexed byte range", mpd(template.replace('audio-$Time$-$Number%03d$.m4s', 'audio-$RepresentationID$.m4s'))],
    ["external target", mpd(base.replace("video.mp4", "https://other.example.test/video.mp4"))],
    ["insecure same host", mpd(base.replace("video.mp4", "http://media.example.test/objects/version123/video.mp4"))],
    ["mutable path", mpd(base.replace("video.mp4", "/latest/video.mp4"))],
    ["credentials", mpd(base.replace("video.mp4", "https://user@media.example.test/objects/version123/video.mp4"))],
    ["alternate BaseURL", mpd(base.replace("</Representation>", "<BaseURL>other.mp4</BaseURL></Representation>"))],
    ["unsupported entity", mpd(base.replace("&amp;", "&custom;"))],
    ["xlink", mpd(base).replace("<Period>", '<Period xlink:href="https://other.test/"/>')],
    ["encryption", mpd(base.replace("</AdaptationSet>", "<ContentProtection/></AdaptationSet>"))],
    ["bad range integers", mpd(base.replace("500-699", "500-9007199254740993"))],
    ["init/index overlap", mpd(base.replace("0-499", "0-500"))],
    ["index clock offset", mpd(base.replace('indexRange="500-699"', 'indexRange="500-699" presentationTimeOffset="10"'))]
  ] as const;
  for (const [label, xml] of cases) {
    it(`rejects ${label}`, () => expect(() => parseStaticDashMpd(xml, params)).toThrow(/DASH MPD/));
  }
});
