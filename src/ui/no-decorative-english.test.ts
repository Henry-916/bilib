import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The Ex Libris reskin left English ornaments all over a Chinese-only UI —
 * "STAMPED", "ANNOTATION · 4 CUES READ", "Nº 01", "Cited Passage" — that said
 * nothing a reader could use. They were removed; this keeps them out. ✦ is
 * reserved for moments in a video (a timestamp or a citation count), never a
 * bare prefix on a label.
 */
const SRC = resolve(__dirname, '..');

const ORNAMENTS =
  /STAMPED|ANNOTATION|CUES READ|Cited Passage|AWAITING|FOLIO|VOLUMES|Volume|Nº|The Library|My Volumes|Recent Conversations|Now Playing|Settings ·|RENDERING|RENDERED|BILINGUAL|Rendering…|Rendered ·|Source ·|SOURCE ·|>\s*(?:Sources|Also|Search|Enter)\s*</;
const LONE_WORD = /^\s*(?:Sources|Also|Search|Enter|✦)\s*$/;
const BARE_STAR = /✦\s*(?:<|当前|来源|打开|跳到这里|\{(?!formatTimestamp|range|refCount|timeRange))/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

function isComment(line: string): boolean {
  return /^\s*(?:\/\/|\/?\*|\{\/\*)/.test(line);
}

describe('UI carries no decorative English', () => {
  const files = [...sources(join(SRC, 'entrypoints')), ...sources(join(SRC, 'ui'))].map((path) =>
    relative(SRC, path).replace(/\\/g, '/'),
  );

  it('finds the UI sources', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('has no English ornament labels and no ✦ outside time points', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(SRC, file), 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (isComment(line)) return;
        if (ORNAMENTS.test(line) || LONE_WORD.test(line) || BARE_STAR.test(line)) {
          offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
