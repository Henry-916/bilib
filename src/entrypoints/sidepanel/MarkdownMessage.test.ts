import { describe, expect, it } from 'vitest';
import { getCodeLanguage } from './MarkdownMessage';

describe('getCodeLanguage', () => {
  it('extracts the language from a fenced code class', () => {
    expect(getCodeLanguage('language-typescript')).toBe('typescript');
  });

  it('handles extra classes and untagged code blocks', () => {
    expect(getCodeLanguage('foo language-python bar')).toBe('python');
    expect(getCodeLanguage()).toBe('code');
  });
});
