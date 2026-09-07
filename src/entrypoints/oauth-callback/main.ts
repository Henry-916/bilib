/**
 * Landing page after an MCP OAuth round trip.
 *
 * It does no work: the background worker has already exchanged the code by the
 * time it navigates the tab here, and passes the outcome in the query string.
 * This only says how it went, because a blank tab after clicking "Allow" reads
 * as a failure.
 */
const params = new URLSearchParams(location.search);
const ok = params.get('status') === 'ok';

const title = document.getElementById('title')!;
const hint = document.getElementById('hint')!;
const detail = document.getElementById('detail') as HTMLPreElement;

title.textContent = ok ? '授权成功' : '授权失败';
hint.textContent = ok
  ? '可以关掉这个标签页了，回设置页就能看到工具列表。'
  : '回设置页再试一次。';

const message = params.get('message');
if (!ok && message) {
  detail.textContent = message;
  detail.hidden = false;
}
