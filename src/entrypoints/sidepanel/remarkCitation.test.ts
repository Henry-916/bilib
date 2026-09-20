import { describe, expect, it } from 'vitest';
import {
  processTextNode,
  remarkCitation,
  type MdastNode,
} from './remarkCitation';

describe('remarkCitation processTextNode', () => {
  it('converts single [[cite:<id>]] to link node with data-vsub-citation property', () => {
    const nodes = processTextNode('[[cite:chunk-123]]');
    expect(nodes).toEqual([
      {
        type: 'link',
        url: '#cite:chunk-123',
        data: {
          hProperties: {
            'data-vsub-citation': 'chunk-123',
          },
        },
        children: [{ type: 'text', value: 'chunk-123' }],
      },
    ]);
  });

  it('splits surrounding text and multiple citations', () => {
    const nodes = processTextNode('Fact one [[cite:c1]] and fact two [[cite:c2]].');
    expect(nodes).toHaveLength(5);
    expect(nodes[0]).toEqual({ type: 'text', value: 'Fact one ' });
    expect(nodes[1]).toMatchObject({
      type: 'link',
      url: '#cite:c1',
      data: { hProperties: { 'data-vsub-citation': 'c1' } },
      children: [{ type: 'text', value: 'c1' }],
    });
    expect(nodes[2]).toEqual({ type: 'text', value: ' and fact two ' });
    expect(nodes[3]).toMatchObject({
      type: 'link',
      url: '#cite:c2',
      data: { hProperties: { 'data-vsub-citation': 'c2' } },
      children: [{ type: 'text', value: 'c2' }],
    });
    expect(nodes[4]).toEqual({ type: 'text', value: '.' });
  });

  it('preserves plain text without citations', () => {
    const nodes = processTextNode('No citations in this sentence.');
    expect(nodes).toEqual([{ type: 'text', value: 'No citations in this sentence.' }]);
  });

  it('ignores empty citation tags like [[cite:]]', () => {
    const nodes = processTextNode('Invalid [[cite:]] tag.');
    expect(nodes).toEqual([{ type: 'text', value: 'Invalid [[cite:]] tag.' }]);
  });

  it('trims whitespace inside citation id', () => {
    const nodes = processTextNode('[[cite:  chunk-trimmed  ]]');
    expect(nodes[0]).toMatchObject({
      type: 'link',
      url: '#cite:chunk-trimmed',
      data: { hProperties: { 'data-vsub-citation': 'chunk-trimmed' } },
    });
  });
});

describe('remarkCitation plugin', () => {
  it('transforms nested nodes in paragraph, list, blockquote, and table', () => {
    const tree: MdastNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'text',
              value: 'See chunk [[cite:c-root]]',
            },
          ],
        },
        {
          type: 'list',
          children: [
            {
              type: 'listItem',
              children: [
                {
                  type: 'paragraph',
                  children: [{ type: 'text', value: 'Item [[cite:c-list]]' }],
                },
              ],
            },
          ],
        },
        {
          type: 'blockquote',
          children: [
            {
              type: 'paragraph',
              children: [{ type: 'text', value: 'Quote [[cite:c-bq]]' }],
            },
          ],
        },
      ],
    };

    remarkCitation()(tree);

    const para = tree.children![0]!;
    expect(para.children).toHaveLength(2);
    expect(para.children![1]).toMatchObject({
      type: 'link',
      url: '#cite:c-root',
      data: { hProperties: { 'data-vsub-citation': 'c-root' } },
    });

    const listItem = tree.children![1]!.children![0]!.children![0]!;
    expect(listItem.children).toHaveLength(2);
    expect(listItem.children![1]).toMatchObject({
      type: 'link',
      url: '#cite:c-list',
    });

    const bq = tree.children![2]!.children![0]!;
    expect(bq.children).toHaveLength(2);
    expect(bq.children![1]).toMatchObject({
      type: 'link',
      url: '#cite:c-bq',
    });
  });

  it('strictly ignores code blocks and inline code', () => {
    const tree: MdastNode = {
      type: 'root',
      children: [
        {
          type: 'code',
          lang: 'markdown',
          value: '[[cite:c-code]]',
        },
        {
          type: 'paragraph',
          children: [
            {
              type: 'inlineCode',
              value: '[[cite:c-inline]]',
            },
          ],
        },
      ],
    };

    remarkCitation()(tree);

    expect(tree.children![0]).toEqual({
      type: 'code',
      lang: 'markdown',
      value: '[[cite:c-code]]',
    });
    expect(tree.children![1]!.children![0]).toEqual({
      type: 'inlineCode',
      value: '[[cite:c-inline]]',
    });
  });

  it('strictly ignores existing Markdown links', () => {
    const tree: MdastNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'link',
              url: 'https://example.com',
              children: [{ type: 'text', value: '[[cite:c-link]]' }],
            },
          ],
        },
      ],
    };

    remarkCitation()(tree);

    const para = tree.children![0]!;
    expect(para.children![0]).toEqual({
      type: 'link',
      url: 'https://example.com',
      children: [{ type: 'text', value: '[[cite:c-link]]' }],
    });
  });
});
