# 交给 opencode 的执行 Prompt · 侧边栏 Ex Libris 皮肤

复制下面代码块里的全部内容给 opencode。

一次交一组还是五组一起，取决于你想多细地验收。建议**先只交组 1+2**
（地基与外壳，风险低、验收快），确认没问题再交组 3–5。
一次性全交也可以，把第一行改成「本次执行：组 1 到组 5」。

---

```text
本次执行：组 1 与组 2。做完停下等验收。

你在 vsub-agent 仓库里工作。这是一个 WXT + React 的 Chrome MV3 扩展，单根 npm
项目，源码在 src/ 下，@/* 解析到 src/*。TypeScript 同时开了 strict 与
noUncheckedIndexedAccess。

## 先读这几份文件，不要跳过

1. docs/exlibris-tech-plan.md —— 你的唯一工单来源。先通读 §0 全局约束，
   再读本次范围那几组。
2. docs/exlibris.md —— 产品与设计定稿。方案里没写清的界面意图去这里找。
3. docs/prototype/exlibris.html —— 可运行原型。颜色、间距、字号、交互
   以这份文件的实际取值为准；方案里的表格只是索引。在浏览器里打开它，
   四个状态都点一遍再动手。
4. AGENTS.md —— 仓库约定与扩展的坑。

## 硬约束，违反即回退

1. 不得侵入技术方案 §0.1 列出的任何东西：Workspace 页、Options 页、
   background.ts 的消息协议与 handler、src/core/**（唯一例外是 §5.3 允许新增
   一个 storage key 常量）、src/capture/ 与 src/asr/ 与 src/mcp/ 与 src/llm/、
   IndexedDB schema 与迁移、wxt.config.ts 的 manifest 字段。

2. 引用信任模型是不可松动的红线。MessageReference 只能由工具背后的仓储产出，
   模型永远不能合成引用。这次是纯视觉改造，不要碰 src/llm/agent.ts 里
   onTrustedReferences 一带的任何逻辑，只改引用的渲染外观。
   组 3 里悬停卡要显示的原句，必须取自可信引用集里那条 reference 自带的字段；
   取不到就不渲染悬停卡，绝不去模型输出里找文本凑。

3. data-testid 是契约，不是实现细节。组件被拆解或移动或改名时，testid 原样
   跟随其语义宿主。只允许新增，不允许静默删除。确需废弃某个 testid 时，必须
   在同一次提交中删除对应测试用例，并在该 commit 说明里逐条列出。
   开工第一件事：grep 出本次要改的全部文件里的 testid，作为 checklist。

4. 共享组件有边界，见方案 §0.4。ContextPill 只能改 tone="neutral" 分支，
   它的 primary/success/warning/danger 是 Workspace 在用的，一个字都不要动。
   StatusDot / TreeNode / SectionHeader / CollapsibleSection 完全不碰。

5. 令牌新增块必须放在 tailwind.css 里 html.dark 之后（特指度相同，靠源码顺序
   取胜）。放错位置深色模式下会被覆盖。

6. tailwind.config.js 只允许新增，不许改现有值。特别是 fontSize.body 保持
   13.5px 不动。

7. 删除组件前先 grep 确认没有别处引用，不要靠推断。

## 完成定义

下面三条全绿才算做完，缺一不可：

    npm run compile
    npm test
    npm run build

不接受"后续统一修测试"。不接受 test.skip、test.only、占位断言、TODO 注释、
未实现的分支。新增行为必须有新增测试覆盖。范围内每一组末尾「验收」列表里的
每一条都要有对应的测试或可复现的验证步骤。

方案附录 A 列了预期会红的测试和处置方式。除那张表之外的任何测试变红，
先当成自己改错了，不要顺手改测试。

## 工作方式

- 每组开工前先把该组要改的文件读完再动手，不要边读边改。
- 遇到方案与代码现状冲突（行号或组件名对不上、某组件已不存在、某处行为和方案
  假设的不一样），不要自己猜一个方向做下去：在报告里写明冲突点和你的处理方式。
- 遇到方案没覆盖的界面细节，照 docs/exlibris.md 与原型的意图补，并在报告里
  列出你补的每一处决定。
- 按逻辑组分多次提交，保持可 bisect。提交信息用中文，格式
  refactor(exlibris): 组 N — 一句话说明

## 这次特别容易出错的四处，动手前先想清楚

1. 组 2 的验收第 1 条是「整个侧边栏 DOM 里 border-b 出现次数为 0」。这是本次
   改造的核心指标，要写成测试断言，不是目测。

2. 组 4 的时间锚点不要改消息协议。useChat 的 start(text, command, attachments)
   第一个参数是气泡显示文本，command.text 是发给模型的文本，两者本来就可以
   不同（summarize 就是这么用的）。方案 §4.3 写了具体做法。验收第 3 条要求
   两条断言：command.text 含前缀、entries 里那条 user 消息不含前缀。

3. 组 5 的视图模式持久化是最容易写出竞态 bug 的一段。App.tsx 里
   LAST_TAB_STORAGE_KEY 那段已经有一套成熟的 race-safety 写法，照抄那个模式。
   验收第 5 条会用乱序响应测你。

4. 组 1 改完后，Workspace 页和 Options 页必须和改造前逐像素一致。改之前
   先把这两个页面各截一张图，改完再截一张对比。

## 做完后报告什么

1. 每组：改了哪些文件、每个文件改了什么（一两句）、commit hash。
2. 三条检查的实际输出（测试文件数、通过数、失败数；有失败就贴输出，
   不要只说"通过"）。
3. testid checklist 的核对结果：删了哪些、新增了哪些、迁移了哪些。
4. 你补的设计决定清单。
5. 遇到的冲突与未解决的问题。
6. 验收列表逐条对照：每条怎么验证的、结果如何。不要把多条合并成一句"已验证"。
7. 无法在单元测试里证明的环节（比如 Workspace 页视觉未回归、深浅色切换、
   毛玻璃实际效果），明确说出来，不要用"已覆盖"掩盖。
```

---

## 验收时我会看什么

等 opencode 回来，把它的报告贴回对话窗口，我会核这几项：

1. **三条命令的真实输出**，不是"已通过"三个字
2. **`border-b` 计数断言**是否真的写成了测试
3. **锚点前缀那两条断言**是否都在（只写一条等于没测）
4. **Workspace / Options 未回归**的证据
5. testid checklist 有没有静默删除
6. 报告里「我补的设计决定」那一节 —— 这里最容易藏着偏离定稿的自作主张
