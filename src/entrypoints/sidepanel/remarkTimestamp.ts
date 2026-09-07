import { parseTimestamp } from '@/core/transcript';

export interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
  data?: {
    hProperties?: Record<string, string>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const SKIP_NODE_TYPES = new Set([
  'code',
  'inlineCode',
  'link',
  'linkReference',
  'image',
  'imageReference',
  'html',
]);

const TIMESTAMP_REGEX = /\[((?:\d+:)?\d{1,2}:\d{2})\]/g;

/**
 * Remark plugin that detects timestamps like `[12:34]` or `[1:23:45]` inside text nodes,
 * transforming them into dedicated link nodes with private AST data properties.
 *
 * It strictly ignores text inside code blocks, inline code, links, and images.
 */
export function remarkTimestamp() {
  return (tree: MdastNode) => {
    transformNode(tree);
  };
}

export function transformNode(node: MdastNode) {
  if (!node || !Array.isArray(node.children)) return;

  const newChildren: MdastNode[] = [];

  for (const child of node.children) {
    if (!child) continue;

    if (SKIP_NODE_TYPES.has(child.type)) {
      newChildren.push(child);
      continue;
    }

    if (child.type === 'text' && typeof child.value === 'string') {
      const splitNodes = processTextNode(child.value);
      newChildren.push(...splitNodes);
    } else {
      transformNode(child);
      newChildren.push(child);
    }
  }

  node.children = newChildren;
}

export function processTextNode(text: string): MdastNode[] {
  if (!text) return [];

  const nodes: MdastNode[] = [];
  let lastIndex = 0;
  TIMESTAMP_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TIMESTAMP_REGEX.exec(text)) !== null) {
    const matchStart = match.index;
    const matchEnd = TIMESTAMP_REGEX.lastIndex;
    const stamp = match[1]!;
    const ms = parseTimestamp(stamp);

    if (isValidTimestamp(stamp) && ms !== null && Number.isSafeInteger(ms) && ms >= 0) {
      if (matchStart > lastIndex) {
        nodes.push({
          type: 'text',
          value: text.slice(lastIndex, matchStart),
        });
      }

      nodes.push({
        type: 'link',
        url: `#ts:${ms}`,
        data: {
          hProperties: {
            'data-vsub-timestamp': String(ms),
          },
        },
        children: [{ type: 'text', value: stamp }],
      });

      lastIndex = matchEnd;
    }
  }

  if (lastIndex < text.length) {
    nodes.push({
      type: 'text',
      value: text.slice(lastIndex),
    });
  }

  return nodes.length > 0 ? nodes : [{ type: 'text', value: text }];
}

function isValidTimestamp(stamp: string): boolean {
  const parts = stamp.split(':').map(Number);
  const seconds = parts.at(-1);
  if (seconds == null || seconds >= 60) return false;

  // Minutes may exceed 59 in mm:ss, but must be a clock minute when hours
  // are present (hh:mm:ss).
  return parts.length === 2 || (parts.length === 3 && parts[1]! < 60);
}
