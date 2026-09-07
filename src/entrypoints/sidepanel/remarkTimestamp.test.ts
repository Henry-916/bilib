import { describe, expect, it } from 'vitest';
import {
  processTextNode,
  remarkTimestamp,
  type MdastNode,
} from './remarkTimestamp';

describe('processTextNode', () => {
  it('converts single timestamp to link node with private data', () => {
    const nodes = processTextNode('[01:23]');
    expect(nodes).toEqual([
      {
        type: 'link',
        url: '#ts:83000',
        data: {
          hProperties: {
            'data-vsub-timestamp': '83000',
          },
        },
        children: [{ type: 'text', value: '01:23' }],
      },
    ]);
  });

  it('handles hh:mm:ss timestamp format', () => {
    const nodes = processTextNode('[1:02:03]');
    expect(nodes).toEqual([
      {
        type: 'link',
        url: '#ts:3723000',
        data: {
          hProperties: {
            'data-vsub-timestamp': '3723000',
          },
        },
        children: [{ type: 'text', value: '1:02:03' }],
      },
    ]);
  });

  it('splits surrounding text and multiple timestamps', () => {
    const nodes = processTextNode('Start at [01:00] and end at [02:30].');
    expect(nodes).toHaveLength(5);
    expect(nodes[0]).toEqual({ type: 'text', value: 'Start at ' });
    expect(nodes[1]).toMatchObject({
      type: 'link',
      url: '#ts:60000',
      data: { hProperties: { 'data-vsub-timestamp': '60000' } },
      children: [{ type: 'text', value: '01:00' }],
    });
    expect(nodes[2]).toEqual({ type: 'text', value: ' and end at ' });
    expect(nodes[3]).toMatchObject({
      type: 'link',
      url: '#ts:150000',
      data: { hProperties: { 'data-vsub-timestamp': '150000' } },
      children: [{ type: 'text', value: '02:30' }],
    });
    expect(nodes[4]).toEqual({ type: 'text', value: '.' });
  });

  it('preserves plain text without timestamps', () => {
    const nodes = processTextNode('Hello world! No timestamps here.');
    expect(nodes).toEqual([{ type: 'text', value: 'Hello world! No timestamps here.' }]);
  });

  it('ignores invalid timestamps and out-of-range clock fields', () => {
    const nodes = processTextNode('Invalid [abc], [999], [12:99], and [1:75:00]');
    expect(nodes).toEqual([
      { type: 'text', value: 'Invalid [abc], [999], [12:99], and [1:75:00]' },
    ]);
  });

  it('handles incomplete streaming fragments safely', () => {
    const nodes = processTextNode('Fragment [01: or [01:2');
    expect(nodes).toEqual([{ type: 'text', value: 'Fragment [01: or [01:2' }]);
  });
});

describe('remarkTimestamp plugin', () => {
  it('transforms nested nodes in headings, strong, list, blockquote, and table', () => {
    const tree: MdastNode = {
      type: 'root',
      children: [
        {
          type: 'heading',
          depth: 1,
          children: [{ type: 'text', value: 'Section [01:23]' }],
        },
        {
          type: 'paragraph',
          children: [
            {
              type: 'strong',
              children: [{ type: 'text', value: '[02:34]' }],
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
                  children: [{ type: 'text', value: '- Point [03:45]' }],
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
              children: [{ type: 'text', value: 'Quote [04:56]' }],
            },
          ],
        },
        {
          type: 'table',
          children: [
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  children: [{ type: 'text', value: '[05:10]' }],
                },
              ],
            },
          ],
        },
      ],
    };

    remarkTimestamp()(tree);

    // Heading transformed
    const heading = tree.children![0]!;
    expect(heading.children).toHaveLength(2);
    expect(heading.children![1]).toMatchObject({
      type: 'link',
      url: '#ts:83000',
      data: { hProperties: { 'data-vsub-timestamp': '83000' } },
    });

    // Strong transformed
    const strong = tree.children![1]!.children![0]!;
    expect(strong.children![0]).toMatchObject({
      type: 'link',
      url: '#ts:154000',
      data: { hProperties: { 'data-vsub-timestamp': '154000' } },
    });

    // ListItem transformed
    const listItemPara = tree.children![2]!.children![0]!.children![0]!;
    expect(listItemPara.children).toHaveLength(2);
    expect(listItemPara.children![1]).toMatchObject({
      type: 'link',
      url: '#ts:225000',
    });

    // Blockquote transformed
    const bqPara = tree.children![3]!.children![0]!;
    expect(bqPara.children).toHaveLength(2);
    expect(bqPara.children![1]).toMatchObject({
      type: 'link',
      url: '#ts:296000',
    });

    // TableCell transformed
    const cell = tree.children![4]!.children![0]!.children![0]!;
    expect(cell.children![0]).toMatchObject({
      type: 'link',
      url: '#ts:310000',
    });
  });

  it('strictly ignores code blocks and inline code', () => {
    const tree: MdastNode = {
      type: 'root',
      children: [
        {
          type: 'code',
          lang: 'typescript',
          value: 'const time = "[01:23]";',
        },
        {
          type: 'paragraph',
          children: [
            {
              type: 'inlineCode',
              value: '[01:23]',
            },
          ],
        },
      ],
    };

    remarkTimestamp()(tree);

    expect(tree.children![0]).toEqual({
      type: 'code',
      lang: 'typescript',
      value: 'const time = "[01:23]";',
    });
    expect(tree.children![1]!.children![0]).toEqual({
      type: 'inlineCode',
      value: '[01:23]',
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
              children: [{ type: 'text', value: '[01:23]' }],
            },
            {
              type: 'link',
              url: '#ts:83000',
              children: [{ type: 'text', value: 'Existing link' }],
            },
          ],
        },
      ],
    };

    remarkTimestamp()(tree);

    const para = tree.children![0]!;
    expect(para.children![0]).toEqual({
      type: 'link',
      url: 'https://example.com',
      children: [{ type: 'text', value: '[01:23]' }],
    });
    expect(para.children![1]).toEqual({
      type: 'link',
      url: '#ts:83000',
      children: [{ type: 'text', value: 'Existing link' }],
    });
  });
});
