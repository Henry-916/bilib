import { describe, expect, it } from 'vitest';
import type { Cue, Transcript } from '@/core/transcript';
import {
  buildProjectSystemPrompt,
  buildSystemPrompt,
  INLINE_TOKEN_BUDGET,
  type PromptContext,
  type ProjectPromptContext,
  type VideoPromptContext,
} from './prompts';

const cue = (idx: number, fromMs: number, content: string): Cue => ({
  idx,
  fromMs,
  toMs: fromMs + 1_000,
  content,
});

const transcript = (cues: Cue[]): Transcript => ({
  tid: 'bilibili',
  vid: 'video-1',
  source: 'track',
  lang: 'en',
  cues,
  fetchedAt: 0,
});

const videoCtx = (overrides: Partial<VideoPromptContext> = {}): VideoPromptContext => ({
  title: 'Testing async Python',
  url: 'https://example.com/watch?v=abc',
  durationMs: 754_000,
  transcript: transcript([cue(0, 12_000, 'welcome to the talk'), cue(1, 40_000, 'await matters')]),
  ...overrides,
});

const projectCtx = (overrides: Partial<ProjectPromptContext> = {}): ProjectPromptContext => ({
  kind: 'project',
  hasKnowledgeScope: true,
  ...overrides,
});

describe('buildSystemPrompt — video lane compatibility', () => {
  it('keeps the legacy kindless context compiling and rendering the video header', () => {
    // Exactly the object shape current background callers build — no `kind`.
    const legacy = {
      title: 'Testing async Python',
      url: 'https://example.com/watch?v=abc',
      durationMs: 754_000,
      transcript: transcript([cue(0, 12_000, 'welcome to the talk')]),
    };
    const asContext: PromptContext = legacy;
    const out = buildSystemPrompt(asContext);

    expect(out).toContain('helping the user with the video they are watching');
    expect(out).toContain('Video: Testing async Python');
    expect(out).toContain('URL: https://example.com/watch?v=abc');
    expect(out).toContain('Duration: 12:34');
  });

  it('renders identical text whether kind is absent or explicitly video', () => {
    const withoutKind = buildSystemPrompt(videoCtx());
    const withKind = buildSystemPrompt(videoCtx({ kind: 'video' }));
    expect(withKind).toBe(withoutKind);
  });

  it('inlines a small transcript and keeps the citation/timestamp guidance', () => {
    const out = buildSystemPrompt(videoCtx());

    expect(out).toContain('Full transcript (timestamped):');
    expect(out).toContain('[00:12] welcome to the talk');
    expect(out).toContain('Cite moments as bare timestamps in square brackets');
    expect(out).toContain('Match the language the user writes in.');
  });

  it('states when no transcript could be loaded', () => {
    const out = buildSystemPrompt(videoCtx({ transcript: null }));
    expect(out).toContain('No transcript could be loaded for this video');
    expect(out).toContain('Video: Testing async Python');
  });

  it('routes long transcripts to the transcript tools instead of inlining', () => {
    const filler = 'a'.repeat(INLINE_TOKEN_BUDGET * 4 + 100);
    const out = buildSystemPrompt(videoCtx({ transcript: transcript([cue(0, 0, filler)]) }));

    expect(out).not.toContain('Full transcript (timestamped):');
    expect(out).toContain('too long to include here');
    expect(out).toContain('search_transcript');
    expect(out).toContain('get_transcript');
  });
});

describe('buildSystemPrompt — project lane', () => {
  it('dispatches kind=project to the project prompt', () => {
    const out = buildSystemPrompt(projectCtx());
    expect(out).toBe(buildProjectSystemPrompt(projectCtx()));
  });

  it('states there is no active video and makes no current-video claim', () => {
    const out = buildSystemPrompt(projectCtx());

    expect(out).toContain('There is no active video in this conversation');
    // No fabricated or referenced video metadata anywhere.
    expect(out).not.toMatch(/Video: /);
    expect(out).not.toMatch(/URL: /);
    expect(out).not.toMatch(/Duration: /);
    expect(out).not.toContain('the video they are watching');
    expect(out).not.toContain('current video.');
    // Video-only tools must not be advertised to a project-only run.
    expect(out).not.toContain('search_transcript');
    expect(out).not.toContain('get_transcript');
    expect(out).not.toContain('get_video_info');
  });

  it('with knowledge scope, guides toward the authorized project tools only', () => {
    const out = buildSystemPrompt(projectCtx({ hasKnowledgeScope: true }));

    expect(out).toContain('search_knowledge');
    expect(out).toContain('get_knowledge_chunk');
    expect(out).toContain('authorized');
    // Scope comes from the conversation, never from model-supplied ids.
    expect(out).toMatch(/never pass, guess, or ask for project ids/i);
    // No unbounded global knowledge claim.
    expect(out).toContain('Do not claim knowledge beyond');
    expect(out).toContain('[[cite:<chunk_id>]]');
  });

  it('without knowledge scope, is a general assistant with no project tools', () => {
    const out = buildSystemPrompt(projectCtx({ hasKnowledgeScope: false }));

    expect(out).toContain('free-standing conversation that belongs to no project');
    expect(out).toContain('No knowledge projects are authorized');
    expect(out).toContain('general assistant');
    expect(out).not.toContain('search_knowledge');
    expect(out).not.toContain('get_knowledge_chunk');
    // Still no pretending there is a video.
    expect(out).toContain('There is no active video');
  });

  it('never embeds project identifiers in the prompt text', () => {
    const out = buildProjectSystemPrompt(projectCtx());
    expect(out).not.toMatch(/projectIds/);
    expect(out).not.toMatch(/p1\b/);
  });
});

describe('buildSystemPrompt — video + knowledge scope', () => {
  const longTranscript = transcript([
    cue(0, 0, 'a'.repeat(INLINE_TOKEN_BUDGET * 4 + 100)),
  ]);

  it('omitting the field or passing false keeps every video branch byte-identical', () => {
    const branches = [
      videoCtx(), // inlined small transcript
      videoCtx({ transcript: null }), // no transcript
      videoCtx({ transcript: longTranscript }), // tool-retrieval branch
    ];
    for (const ctx of branches) {
      const omitted = buildSystemPrompt(ctx);
      const falsy = buildSystemPrompt({ ...ctx, hasKnowledgeScope: false });
      expect(falsy).toBe(omitted);
      // And no knowledge guidance leaks into the default video prompt.
      expect(omitted).not.toContain('search_knowledge');
      expect(omitted).not.toContain('get_knowledge_chunk');
    }
  });

  it('scopes a knowledge-guided prompt without removing any video guidance', () => {
    const base = buildSystemPrompt(videoCtx());
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    // Additive: everything the plain video prompt says is still said.
    expect(scoped).toContain('Video: Testing async Python');
    expect(scoped).toContain('Full transcript (timestamped):');
    expect(scoped).toContain('Cite moments as bare timestamps in square brackets');
    expect(base.split('\n').every((line) => scoped.includes(line))).toBe(true);
  });

  it('names the advertised project tools for cross-video questions', () => {
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    expect(scoped).toContain('search_knowledge');
    expect(scoped).toContain('get_knowledge_chunk');
    expect(scoped).toContain('authorized for this conversation');
    expect(scoped).toContain('cross-video questions');
  });

  it('distinguishes current-video timestamp evidence from saved project knowledge', () => {
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    expect(scoped).toMatch(/\[mm:ss\] timestamps cite the current video/);
    expect(scoped).toContain('saved material from the authorized projects');
    expect(scoped).toContain('not something this video said');
  });

  it('keeps project ids out of the prompt and out of model arguments', () => {
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    expect(scoped).toMatch(/never pass, guess, or ask for project ids in tool arguments/i);
    expect(scoped).not.toMatch(/projectIds/);
    expect(scoped).not.toMatch(/\bp[12]\b/);
  });

  it('bounds knowledge claims to the transcript plus authorized projects', () => {
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    expect(scoped).toContain('Do not claim knowledge beyond this video transcript and the authorized projects');
    expect(scoped).not.toMatch(/\bglobal knowledge\b/i);
  });

  it('with no transcript loaded, still routes to authorized project knowledge', () => {
    const scoped = buildSystemPrompt(videoCtx({ transcript: null, hasKnowledgeScope: true }));

    expect(scoped).toContain('No transcript could be loaded for this video');
    expect(scoped).toContain('authorized project knowledge tools');
    expect(scoped).toContain('search_knowledge');
  });

  it('with a too-long transcript, offers both transcript and knowledge tools', () => {
    const scoped = buildSystemPrompt(videoCtx({ transcript: longTranscript, hasKnowledgeScope: true }));

    expect(scoped).toContain('search_transcript');
    expect(scoped).toContain('get_transcript');
    expect(scoped).toContain('search_knowledge');
    expect(scoped).toContain('get_knowledge_chunk');
  });

  it('instructs model to format knowledge citations as [[cite:<chunk_id>]]', () => {
    const scoped = buildSystemPrompt(videoCtx({ hasKnowledgeScope: true }));

    expect(scoped).toContain('[[cite:<chunk_id>]]');
    expect(scoped).toContain('search_knowledge');
    expect(scoped).toContain('get_knowledge_chunk');
    expect(scoped).toMatch(/raw chunk_id/i);
  });
});
