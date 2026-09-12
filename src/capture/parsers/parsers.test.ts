import { describe, expect, it } from 'vitest';
import { parseVtt, parseSrt, parseJson3, parseBilibiliJson, parseTtml, parseAny } from './index';

describe('parseVtt', () => {
  it('parses a basic WebVTT file', () => {
    const cues = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:04.500
Hello there

00:00:05.000 --> 00:00:07.000
General Kenobi`);
    expect(cues).toEqual([
      { idx: 0, fromMs: 1000, toMs: 4500, content: 'Hello there' },
      { idx: 1, fromMs: 5000, toMs: 7000, content: 'General Kenobi' },
    ]);
  });

  it('accepts mm:ss timestamps without an hour component', () => {
    const cues = parseVtt(`WEBVTT

01:02.500 --> 01:05.000
short form`);
    expect(cues[0]).toMatchObject({ fromMs: 62500, toMs: 65000 });
  });

  it('joins multi-line cue text and strips inline markup', () => {
    const cues = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
<v Speaker>first line
second &amp; last`);
    expect(cues[0]!.content).toBe('first line\nsecond & last');
  });

  it('drops cues with empty text or non-positive duration', () => {
    const cues = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000

00:00:03.000 --> 00:00:03.000
zero length

00:00:04.000 --> 00:00:05.000
kept`);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.content).toBe('kept');
  });

  it('reindexes and sorts out-of-order cues', () => {
    const cues = parseVtt(`WEBVTT

00:00:09.000 --> 00:00:10.000
later

00:00:01.000 --> 00:00:02.000
earlier`);
    expect(cues.map((c) => c.content)).toEqual(['earlier', 'later']);
    expect(cues.map((c) => c.idx)).toEqual([0, 1]);
  });
});

describe('parseSrt', () => {
  it('parses SRT with sequence numbers and comma decimals', () => {
    const cues = parseSrt(`1
00:00:01,000 --> 00:00:02,000
first

2
00:00:03,250 --> 00:00:04,000
second`);
    expect(cues).toEqual([
      { idx: 0, fromMs: 1000, toMs: 2000, content: 'first' },
      { idx: 1, fromMs: 3250, toMs: 4000, content: 'second' },
    ]);
  });

  it('handles CRLF line endings', () => {
    const cues = parseSrt('1\r\n00:00:01,000 --> 00:00:02,000\r\nwindows\r\n');
    expect(cues[0]!.content).toBe('windows');
  });
});

describe('parseJson3 duration handling', () => {
  it('falls back to the next event when the duration is zero', () => {
    // Auto-generated tracks emit zero-duration segment boundaries. `0 != null`
    // made the end equal the start, and normalizeCues then dropped the line.
    const cues = parseJson3(
      JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 0, segs: [{ utf8: 'first' }] },
          { tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: 'second' }] },
        ],
      }),
    );
    expect(cues.map((cue) => cue.content)).toEqual(['first', 'second']);
    expect(cues[0]).toMatchObject({ fromMs: 0, toMs: 2000 });
  });
});

describe('parseJson3', () => {
  it('joins segs and honours dDurationMs', () => {
    const cues = parseJson3(
      JSON.stringify({
        events: [
          { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'hello' }, { utf8: ' world' }] },
        ],
      }),
    );
    expect(cues[0]).toEqual({ idx: 0, fromMs: 1000, toMs: 3000, content: 'hello world' });
  });

  it('falls back to the next event start when dDurationMs is missing', () => {
    const cues = parseJson3(
      JSON.stringify({
        events: [
          { tStartMs: 0, segs: [{ utf8: 'a' }] },
          { tStartMs: 1500, dDurationMs: 500, segs: [{ utf8: 'b' }] },
        ],
      }),
    );
    expect(cues[0]!.toMs).toBe(1500);
  });

  it('skips newline-only filler events', () => {
    const cues = parseJson3(
      JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 100, segs: [{ utf8: '\n' }] },
          { tStartMs: 200, dDurationMs: 100, segs: [{ utf8: 'real' }] },
        ],
      }),
    );
    expect(cues).toHaveLength(1);
    expect(cues[0]!.content).toBe('real');
  });
});

describe('parseBilibiliJson', () => {
  it('converts second-based floats to milliseconds', () => {
    const cues = parseBilibiliJson(
      JSON.stringify({ body: [{ from: 1.25, to: 3.5, content: '你好' }] }),
    );
    expect(cues[0]).toEqual({ idx: 0, fromMs: 1250, toMs: 3500, content: '你好' });
  });

  it('ignores entries missing required fields', () => {
    const cues = parseBilibiliJson(
      JSON.stringify({ body: [{ from: 1 }, { from: 2, to: 3, content: 'ok' }] }),
    );
    expect(cues).toHaveLength(1);
  });
});

describe('parseTtml', () => {
  it('parses clock-form begin/end attributes', () => {
    const cues = parseTtml(
      '<tt><body><div><p begin="00:00:01.400" end="00:00:03.000">hi <br/>there</p></div></body></tt>',
    );
    expect(cues[0]).toEqual({ idx: 0, fromMs: 1400, toMs: 3000, content: 'hi there' });
  });

  it('supports offset-form times and dur', () => {
    const cues = parseTtml('<tt><p begin="2s" dur="1.5s">offset</p></tt>');
    expect(cues[0]).toMatchObject({ fromMs: 2000, toMs: 3500 });
  });

  it('parses namespace-prefixed paragraphs', () => {
    // EBU-TT, SMPTE-TT and most CDN-served TTML use a `tt:` prefix, and the
    // sniffer already routes that form here. Matching only bare <p> found
    // nothing in them and the video was reported as having no subtitles.
    const cues = parseTtml(
      '<tt:tt><tt:body><tt:div>' +
        '<tt:p begin="00:00:01.000" end="00:00:02.000">prefixed</tt:p>' +
        '</tt:div></tt:body></tt:tt>',
    );
    expect(cues).toEqual([{ idx: 0, fromMs: 1000, toMs: 2000, content: 'prefixed' }]);
  });

  it('does not double-decode entities', () => {
    // `&amp;lt;` is a literal "&lt;" in the caption text. Decoding &amp; first
    // turns it into a real "<", which then reads as markup downstream.
    const cues = parseTtml('<tt><p begin="0s" dur="1s">a &amp;lt;b&amp;gt; c</p></tt>');
    expect(cues[0]?.content).toBe('a &lt;b&gt; c');
  });

  it('leaves out-of-range numeric references alone instead of throwing', () => {
    // String.fromCodePoint throws a RangeError past U+10FFFF, and the throw
    // escaped parseTtml and parseAny — one bad entity failed the whole capture.
    const cues = parseTtml(
      '<tt><p begin="0s" dur="1s">a &#x110000; b &#9999999; c &#xD800; d</p></tt>',
    );
    expect(cues[0]?.content).toBe('a &#x110000; b &#9999999; c &#xD800; d');
  });

  it('decodes quote and numeric entities', () => {
    const cues = parseTtml(
      '<tt><p begin="0s" dur="1s">&quot;hi&quot; &apos;there&apos; &#39;x&#39; &#x41;</p></tt>',
    );
    expect(cues[0]?.content).toBe(`"hi" 'there' 'x' A`);
  });
});

describe('parseAny', () => {
  it('routes json3, bilibili, ttml and vtt payloads', () => {
    expect(
      parseAny(JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'x' }] }] })),
    ).toHaveLength(1);
    expect(parseAny(JSON.stringify({ body: [{ from: 0, to: 1, content: 'x' }] }))).toHaveLength(1);
    expect(parseAny('<tt><p begin="0s" dur="1s">x</p></tt>')).toHaveLength(1);
    expect(parseAny('WEBVTT\n\n00:00.000 --> 00:01.000\nx')).toHaveLength(1);
  });

  it('returns an empty list for unrecognised or malformed input', () => {
    expect(parseAny('not subtitles at all')).toEqual([]);
    expect(parseAny('{ broken json')).toEqual([]);
    expect(parseAny(JSON.stringify({ somethingElse: true }))).toEqual([]);
  });

  it('tolerates a byte-order mark on JSON payloads', () => {
    // `trim()` strips U+FEFF, so the dispatch used to succeed while the
    // untrimmed string was handed to JSON.parse, which threw. Every cue was
    // lost and the result was indistinguishable from "no subtitles".
    const json3 = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'x' }] }] });
    const bilibili = JSON.stringify({ body: [{ from: 0, to: 1, content: 'x' }] });
    expect(parseAny('﻿' + json3)).toHaveLength(1);
    expect(parseAny('﻿' + bilibili)).toHaveLength(1);
  });

  it('routes TTML that opens with a doctype or a comment', () => {
    // Neither matches the TTML sniff, and an XML comment's `-->` terminator
    // satisfies the VTT check, so these were handed to the wrong parser.
    expect(parseAny('<!DOCTYPE tt><tt><p begin="0s" dur="1s">x</p></tt>')).toHaveLength(1);
    expect(parseAny('<!-- generated --><tt><p begin="0s" dur="1s">x</p></tt>')).toHaveLength(1);
  });
});
