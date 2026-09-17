/**
 * `npm run eval:retrieval [-- --json <path>]`
 *
 * Runs the lexical retrieval baseline against an in-memory IndexedDB and
 * prints the report. Exits non-zero when a correctness check fails or the
 * rankings are not reproducible; quality numbers never fail the run.
 */
import 'fake-indexeddb/auto';
import { writeFile } from 'node:fs/promises';
import { runLexicalBaseline } from './baseline';
import { formatReport } from './report';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf('--json');
  const jsonPath = jsonIndex >= 0 ? args[jsonIndex + 1] : undefined;

  const result = await runLexicalBaseline();
  console.log(formatReport(result.quality, result.checks, result.repeatIdentical));

  if (jsonPath) {
    const { quality, checks, repeatIdentical } = result;
    await writeFile(jsonPath, `${JSON.stringify({ quality, checks, repeatIdentical }, null, 2)}\n`, 'utf8');
    console.log(`\nJSON written to ${jsonPath}`);
  }
  if (!result.passed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
