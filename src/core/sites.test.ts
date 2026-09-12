import { describe, expect, it } from 'vitest';
import {
  dynamicExtraMatches,
  injectionMatches,
  matchPatternCovers,
  siteToMatchPattern,
  SUPPORTED_MATCHES,
} from './sites';

describe('siteToMatchPattern', () => {
  it('accepts a bare host', () => {
    expect(siteToMatchPattern('example.com')).toBe('https://*.example.com/*');
  });

  it('accepts a full URL and throws away the path', () => {
    expect(siteToMatchPattern('https://vod.example.com/watch?v=1')).toBe('https://*.vod.example.com/*');
  });

  it('drops a leading www, which the wildcard already covers', () => {
    expect(siteToMatchPattern('www.example.com')).toBe('https://*.example.com/*');
  });

  it('rejects blanks and things that are not hosts', () => {
    for (const input of ['', '   ', 'localhost', 'not a host']) {
      expect(siteToMatchPattern(input)).toBeNull();
    }
  });
});

describe('injectionMatches', () => {
  it('always includes the built-in sites', () => {
    expect(injectionMatches([])).toEqual([...SUPPORTED_MATCHES]);
  });

  it('appends user sites and drops duplicates', () => {
    const matches = injectionMatches(['example.com', 'https://example.com/x', 'www.youtube.com']);
    expect(matches.filter((m) => m === 'https://*.example.com/*')).toHaveLength(1);
    expect(matches.filter((m) => m === 'https://*.youtube.com/*')).toHaveLength(1);
  });

  it('skips entries it cannot parse rather than failing the whole list', () => {
    expect(injectionMatches(['', 'ok.com'])).toContain('https://*.ok.com/*');
  });

  it('rejects hosts Chrome would refuse as match patterns', () => {
    // These parse fine as URLs but make registerContentScripts reject the
    // entire batch, which used to take the YouTube/Bilibili hook down too.
    expect(siteToMatchPattern('foo_bar.com')).toBeNull();
    expect(siteToMatchPattern('example.com.')).toBeNull();
    expect(siteToMatchPattern('-example.com')).toBeNull();
    expect(siteToMatchPattern('example-.com')).toBeNull();
    // And an ordinary host still works.
    expect(siteToMatchPattern('vod.example-site.com')).toBe('https://*.vod.example-site.com/*');
  });
});

describe('matchPatternCovers', () => {
  it('covers identical patterns and subdomains', () => {
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.youtube.com/*')).toBe(true);
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.m.youtube.com/*')).toBe(true);
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.music.youtube.com/*')).toBe(true);
  });

  it('rejects unrelated hosts and suffix-like hostnames without boundary dot', () => {
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.notyoutube.com/*')).toBe(false);
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.example.com/*')).toBe(false);
    expect(matchPatternCovers('https://*.youtube.com/*', 'https://*.youtube.com.attacker.com/*')).toBe(false);
  });
});

describe('dynamicExtraMatches', () => {
  it('does not produce dynamic extra for youtube.com', () => {
    expect(dynamicExtraMatches(['youtube.com'])).toEqual([]);
  });

  it('does not produce dynamic extra for www.youtube.com', () => {
    expect(dynamicExtraMatches(['www.youtube.com'])).toEqual([]);
  });

  it('does not produce dynamic extra for m.youtube.com because it is covered by *.youtube.com', () => {
    expect(dynamicExtraMatches(['m.youtube.com'])).toEqual([]);
  });

  it('produces dynamic extra for example.com', () => {
    expect(dynamicExtraMatches(['example.com'])).toEqual(['https://*.example.com/*']);
  });

  it('produces dynamic extra for video.example.com when no broader built-in rule exists', () => {
    expect(dynamicExtraMatches(['video.example.com'])).toEqual(['https://*.video.example.com/*']);
  });
});
