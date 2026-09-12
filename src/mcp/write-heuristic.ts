/**
 * Guessing from a tool's name whether it changes the other side's data.
 *
 * This is a heuristic, not a security boundary: a write tool it fails to
 * recognise still runs. The real controls are the per-server tool whitelist
 * and setting `confirmMode` to `all`.
 *
 * Ported unchanged in judgement from vCaptions, where the rules were arrived
 * at against real Notion, GitHub and shell MCP servers.
 */

const READ_VERBS = new Set([
  'get',
  'list',
  'read',
  'fetch',
  'search',
  'find',
  'view',
  // `query` is deliberately absent: a Postgres-style MCP `query` tool takes
  // arbitrary SQL and will happily run a DELETE. Counting it as a read verb
  // would only let it mask a real write verb later in the name (query_update).
  // A tool called just "query" stays unclassifiable — there is no signal in
  // the name — which is what the whitelist and confirmMode: all are for.
  'describe',
  'show',
  'export',
  'download',
  'retrieve',
  'count',
  'check',
  'inspect',
  'diff',
  'status',
  'preview',
  'lookup',
  'browse',
  // `resolve` is deliberately absent: resolve-comment marks a thread resolved,
  // which is a write. Ambiguous words go on the write side — one extra prompt
  // is an annoyance, one missed prompt is someone's data.
]);

const WRITE_VERBS = new Set([
  'create', 'update', 'delete', 'remove', 'write', 'append', 'insert',
  'patch', 'post', 'put', 'move', 'duplicate', 'copy', 'rename',
  'archive', 'trash', 'restore', 'upload', 'send', 'comment', 'add',
  'set', 'edit', 'merge', 'revoke', 'invite', 'share', 'publish',
  // Command execution, browser control, version control. Without these, the
  // most dangerous tools on a shell / GitHub / browser MCP server read as
  // "read" and run without a word.
  'run', 'exec', 'execute', 'spawn', 'kill', 'install', 'uninstall', 'sql',
  'push', 'commit', 'fork', 'clone', 'revert', 'reset', 'apply',
  'click', 'fill', 'type', 'drag', 'navigate', 'submit', 'upsert',
  'replace', 'truncate', 'drop', 'rm', 'mv', 'cp', 'mkdir', 'chmod',
  'enable', 'disable', 'start', 'stop', 'restart', 'deploy', 'cancel',
  'approve', 'reject', 'assign', 'close', 'reopen', 'transfer', 'pay',
  'resolve', 'unresolve', 'complete', 'subscribe', 'unsubscribe',
  // Arbitrary code and command execution. `run`/`exec`/`execute` above only
  // cover the tools that say so; a shell server's tool is as likely to be
  // called `bash`, `shell` or `evaluate`. `browser_click` was already caught
  // while `browser_evaluate` was not, which is the wrong way round.
  'bash', 'sh', 'shell', 'cmd', 'command', 'script', 'eval', 'evaluate',
  'interpret', 'compile', 'invoke', 'trigger', 'dispatch', 'sudo',
  // Money. An unconfirmed refund or transfer is the most expensive thing on
  // this list to get wrong.
  'buy', 'sell', 'purchase', 'order', 'charge', 'refund', 'withdraw',
  'deposit', 'transact', 'checkout', 'book', 'reserve',
]);

/**
 * Joining words in "find it or make it" compound tools. A name holding both a
 * read verb and a write verb with one of these between them will write.
 */
const CONJUNCTIONS = new Set(['and', 'or', 'then', 'upsert']);

/**
 * Write verbs that can never be a noun in a tool name.
 *
 * Rule 5 below (read verb first means read) exists to stop false positives on
 * get_commit and list_comment, where the write verb is really a noun. But it
 * also waves through search_replace and find_replace, which have exactly the
 * same shape and really do change data. Position and part of speech cannot
 * tell them apart — only the word can. `commit` and `comment` can be nouns;
 * `replace` and `delete` cannot.
 */
const NEVER_NOUN_WRITE_VERBS = new Set([
  'replace',
  'delete',
  'remove',
  'truncate',
  'drop',
  'overwrite',
  'uninstall',
  'revoke',
  // Running code is never a read, whatever noun follows it. `get_bash_output`
  // is the sort of name that would otherwise read as safe, and the cost of
  // being wrong about a shell is unbounded.
  'bash',
  'shell',
  'sudo',
  'eval',
  'refund',
  'withdraw',
]);

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/**
 * Decides whether a tool call should be confirmed before it runs.
 *
 * Rules, in order:
 *   1. no write verb              -> read
 *   2. no read verb               -> write
 *   3. write verb before the read -> write (create_or_get_page)
 *   4. name contains and/or       -> write (find_or_create_row)
 *   5. otherwise                  -> read
 *
 * A server may also describe its own tools with annotations, but those are
 * only ever used to judge more strictly, never to wave something through: the
 * protocol says they are hints and makes no promise they are honest, so a
 * hostile server could label delete_page readOnlyHint and skip the prompt.
 *   destructiveHint: true -> write, whatever the name says (this is what
 *                            catches purge_workspace, wipe_cache, and names
 *                            that are not in English at all)
 *   readOnlyHint: true    -> ignored
 * `readOnlyHint: false` is ignored for the opposite reason: plenty of servers
 * set it on every tool, and honouring it would put a prompt in front of even a
 * search, which just teaches the user to turn confirmation off entirely.
 */
export function isWriteTool(name: string, annotations?: ToolAnnotations | null): boolean {
  if (annotations?.destructiveHint === true) return true;

  // Split camelCase apart *before* lowercasing. The other order is useless:
  // deleteFile lowercases to "deletefile", one word, matching no verb at all,
  // and the tool reads as safe.
  const segments = String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);

  let readAt = -1;
  let writeAt = -1;
  let conjunction = false;
  let neverNoun = false;

  segments.forEach((segment, i) => {
    if (CONJUNCTIONS.has(segment)) conjunction = true;
    if (NEVER_NOUN_WRITE_VERBS.has(segment)) neverNoun = true;
    if (readAt === -1 && READ_VERBS.has(segment)) readAt = i;
    if (writeAt === -1 && WRITE_VERBS.has(segment)) writeAt = i;
  });

  if (neverNoun) return true;
  if (writeAt === -1) return false;
  if (readAt === -1) return true;
  if (writeAt < readAt) return true;
  return conjunction;
}
