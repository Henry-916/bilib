import { describe, expect, it } from 'vitest';
import { injectionMatches, siteToMatchPattern, SUPPORTED_MATCHES } from './sites';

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
});
