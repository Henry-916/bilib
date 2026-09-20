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

const CITATION_REGEX = /\[\[cite:([^\]]+)\]\]/g;

/**
 * Remark plugin that detects inline citations like `[[cite:<id>]]` inside text nodes,
 * transforming them into dedicated link nodes with `#cite:<id>` and `data-vsub-citation="<id>"`.
 *
 * It strictly ignores text inside code blocks, inline code, links, and images.
 * Like remarkTimestamp, it performs purely syntactic AST transformations without trust decisions.
 */
export function remarkCitation() {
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
  CITATION_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CITATION_REGEX.exec(text)) !== null) {
    const matchStart = match.index;
    const matchEnd = CITATION_REGEX.lastIndex;
    const id = match[1]?.trim() ?? '';

    if (id.length > 0) {
      if (matchStart > lastIndex) {
        nodes.push({
          type: 'text',
          value: text.slice(lastIndex, matchStart),
        });
      }

      nodes.push({
        type: 'link',
        url: `#cite:${id}`,
        data: {
          hProperties: {
            'data-vsub-citation': id,
          },
        },
        children: [{ type: 'text', value: id }],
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
