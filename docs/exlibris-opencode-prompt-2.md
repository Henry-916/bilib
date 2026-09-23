# 交给 opencode 的执行 Prompt（第二轮）· 组 0 修正 + 组 3/4/5

组 1、组 2 已验收通过（HEAD = `697a3a4`）。这一轮先修两处越界，再做完剩下三组。

复制下面代码块里的全部内容给 opencode。

---

```text
本次执行：组 0（修正上一轮的两处越界）、组 3、组 4、组 5。做完停下等验收。

上一轮你完成的组 1 与组 2 已经验收通过，HEAD 在 697a3a4。这一轮在它之上继续。
你上一轮报告里主动列出的那两处「为满足 border-b 指标而提前改动的文件」，
其中一处确实越界了。技术方案已经改好，不用你判断对错，照新版做。

## 先读这几份文件

1. docs/exlibris-tech-plan.md —— 唯一工单来源。§0.4 有一条新增的「勘误」，
   §2.6 验收第 1 条和 §3.4 都重写过，先读这三处，再读组 3/4/5 全文。
2. docs/exlibris.md —— 产品与设计定稿。
3. docs/prototype/exlibris.html —— 可运行原型。颜色、间距、字号、交互以它为准。
   组 4 的时间锚点、组 5 的译文 tab 翻译流程，都在这份原型里能点出来，先点一遍。

## 组 0：修正上一轮的两处越界

### 0.1 MarkdownMessage —— 真正的越界，必须还原

你上一轮从 `sidepanel/MarkdownMessage.tsx` 里删掉了 `h1`、`th`、`td`、
代码卡头部的 `border-b`。但这个组件有一条你我都漏掉的链路：

    sidepanel/MarkdownMessage.tsx
      ← entrypoints/shared/ChatMessageBubble.tsx
        ← entrypoints/workspace/WorkspaceConversationChat.tsx

所以那次改动同时改变了 **Workspace 页**的对话渲染 —— 违反硬约束 1。
这也意味着你报告里「Workspace 改造前后逐像素 0 差异」这条结论不成立：
只要 Workspace 的会话里有 markdown 表格、h1 或代码块，就已经变了。

做法：

1. 把 `MarkdownMessage.tsx` 里 `h1` / `th` / `td` / 代码卡头部的 `border-b`
   （含 `td` 的 `last:border-b-0`）**原样还原**成 697a3a4 之前的样子。
2. 给 `MarkdownMessage` 和 `ChatMessageBubble` 各加一个
   `skin?: 'default' | 'exlibris'`，默认 `'default'`＝现有外观，一像素不变。
3. 只有 **sidepanel 的调用点**传 `skin="exlibris"`；
   `WorkspaceConversationChat.tsx` 的调用点一个字都不许改。
4. 组 3 对 Markdown 的所有视觉改动（serif、text-read、去表格外框、代码块
   圆角与底色、h1 去下划线）全部只在 `skin === 'exlibris'` 分支里生效。
5. 必须有一条测试：`skin` 缺省渲染时，`h1` / `th` / `td` / 代码卡头部
   仍然带 `border-b`。这条测试是防止同一个错误再犯的闸门。

### 0.2 ProjectSelectDrawer —— 不算越界，但要还原

它确实只有侧边栏在用，所以你改它不算违规。但它是个独立的全屏抽屉，
不属于「对话上方那四条横带」那个要解决的问题；而且它还跑在旧的
neutral 色阶上，本次不在改造范围内。只把它的边框拆掉、不重新配色，
结果是几条彩色提示带糊在一起，比改之前更糟。

把 `ProjectSelectDrawer.tsx` 里那 9 处 `border-b`（连同配套的
`dark:border-*`）全部还原成 697a3a4 之前的样子。

### 0.3 同步改验收断言

`App.exlibris.test.tsx` 里那条 border-b 计数断言，改成方案 §2.6 新版口径：

  只统计侧边栏**外壳**（App.tsx 自身渲染的 header / tabs / 视频行 /
  降级提示 / 输入坞），**排除 `MarkdownMessage` 与 `ProjectSelectDrawer`
  两棵子树**，计数仍必须为 0。

排除要写成明确的、能读懂的遍历规则（比如遇到这两个组件节点就整棵剪掉），
不要用「className 里碰巧没有」这种侥幸写法。

## 硬约束，违反即回退

1. 不得侵入方案 §0.1 列出的任何东西：Workspace 页、Options 页、
   background.ts 的消息协议与 handler、src/core/**（唯一例外是 §5.3 允许新增
   一个 storage key 常量）、src/capture/ 与 src/asr/ 与 src/mcp/ 与 src/llm/、
   IndexedDB schema 与迁移、wxt.config.ts 的 manifest 字段。

2. 改任何组件前，先 grep 它的全部使用者，确认没有第二个 entrypoint 在用。
   上一轮就是跳过这一步出的问题。报告里要贴出你为组 3/4/5 每个被改组件
   跑的这份 grep 结果。

3. 引用信任模型是不可松动的红线。MessageReference 只能由工具背后的仓储产出，
   模型永远不能合成引用。不要碰 src/llm/agent.ts 里 onTrustedReferences
   一带的任何逻辑，只改引用的渲染外观。
   组 3 悬停卡要显示的原句，必须取自可信引用集里那条 reference 自带的字段；
   取不到就不渲染悬停卡，绝不去模型输出里找文本凑。

4. data-testid 是契约。只允许新增，不允许静默删除。确需废弃时，必须在同一次
   提交里删掉对应测试用例，并在 commit 说明里逐条列出。
   （上一轮这条你做到了，继续保持。）

5. 共享组件有边界，见方案 §0.4（注意新增的勘误行）。ContextPill 只能改
   tone="neutral" 分支。StatusDot / TreeNode / SectionHeader /
   CollapsibleSection 完全不碰。

6. tailwind.config.js 只允许新增，不许改现有值。fontSize.body 保持 13.5px。

## 完成定义

下面三条全绿才算做完：

    npm run compile
    npm test
    npm run build

不接受"后续统一修测试"。不接受 test.skip、test.only、占位断言、TODO 注释、
未实现的分支。范围内每一组末尾「验收」列表里的每一条都要有对应测试或可
复现的验证步骤。

方案附录 A 列了预期会红的测试和处置方式。除那张表之外的任何测试变红，
先当成自己改错了，不要顺手改测试。

提交原子性：这一轮每个 commit 单独检出都要能过 npm test。上一轮 818fde7
单独检出是红的（主题项在组 1 删除、对应测试到组 2 才迁移），这次不要重演。
commit 前缀统一用 refactor(exlibris) 或 fix(exlibris)，不要用 test(...)。

## 这一轮特别容易出错的三处

1. **组 4 的时间锚点不要改消息协议。** useChat 的
   start(text, command, attachments) 第一个参数是气泡显示文本，command.text
   是发给模型的文本，两者本来就可以不同（summarize 就是这么用的）。
   方案 §4.3 写了具体做法。验收第 3 条要求两条断言都在：
   command.text 含锚点前缀、entries 里那条 user 消息**不含**前缀。
   只写一条等于没测。

2. **组 5 的视图模式持久化最容易写出竞态 bug。** App.tsx 里
   LAST_TAB_STORAGE_KEY 那段已经有一套成熟的 race-safety 写法，照抄那个模式。
   验收第 5 条会用乱序响应测你。

3. **组 5 的译文不要重新实现存储。** 译文持久化机制已经存在：
   saveTranscriptToDB(kind='translated') + GET_TRANSLATION 消息 → IndexedDB。
   这次只做「译文/双语 tab 本身就是翻译入口」这层 UI，以及视图模式按视频记忆。
   同一视频第二次打开必须命中已存译文、不重译，这要有测试。

## 做完后报告什么

1. 每组：改了哪些文件、每个文件改了什么（一两句）、commit hash。
2. 三条检查的实际输出（测试文件数、通过数、失败数；有失败就贴输出）。
3. 硬约束 2 要求的 grep 结果：组 3/4/5 每个被改组件的使用者清单。
4. testid checklist：删了哪些、新增了哪些、迁移了哪些。
5. 你补的设计决定清单。
6. 遇到的冲突与未解决的问题。
7. 验收列表逐条对照，一条一句，不要合并成"已验证"。
8. 无法在单元测试里证明的环节，明确说出来。凡是你没有真正执行过的验证
   （比如没真的截图比对、没真的开浏览器），**不要写成已验证**，
   写"未执行"。上一轮的逐像素结论就是这么失真的。
```
