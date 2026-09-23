# 侧边栏 Ex Libris 皮肤 · 技术实施方案

工单来源。设计意图见 `docs/exlibris.md`，可运行原型见
`docs/prototype/exlibris.html`（颜色/间距/交互以原型实际取值为准）。

分五组，每组末尾有验收清单。按组提交，保持可 bisect。

---

## 0. 全局约束

### 0.1 不得侵入

以下一律不改，改了即回退：

- `src/entrypoints/workspace/**`、`src/entrypoints/options/**`
- `src/entrypoints/background.ts` 的消息协议与任何 handler
- `src/core/**`（唯一例外：0.6 允许新增一个 storage key 常量）
- `src/capture/**`、`src/asr/**`、`src/mcp/**`、`src/llm/**`
- IndexedDB schema 与迁移、`src/core/repositories/**`
- `wxt.config.ts` 的 manifest 字段（首版不打包字体，不需要动）

### 0.2 引用信任模型（红线）

`MessageReference` 只能由工具背后的仓储产出，模型永远不能合成引用。行内标记
只提供位置，身份一律回到本条消息的可信引用集里匹配，匹配不上就静默丢弃。
这次是纯视觉改造，**不要碰 `src/llm/agent.ts` 里 `onTrustedReferences` 一带的
任何逻辑**，只改引用的渲染外观。

### 0.3 testid 是契约

组件被拆解/移动/改名时 testid 原样跟随其语义宿主。只允许新增，不允许静默删除。
确需废弃必须在同一提交里删掉对应测试用例，并在 commit 说明里逐条列出。

开工第一件事：grep 出本次要改的全部文件里的 testid 作为 checklist。

### 0.4 共享组件的边界（重要）

`src/ui/components/` 里的组件被多个 entrypoint 共用。已 grep 确认当前归属：

| 组件 | 使用者 | 本次可否改样式 |
|---|---|---|
| `IconButton` | 仅 sidepanel | ✅ 可改 |
| `EmptyStateCard` | 仅 sidepanel | ✅ 可改 |
| `OverflowMenu` | 仅 sidepanel | ✅ 可改 |
| `CitationPill` | 仅 sidepanel（经 MarkdownMessage） | ✅ 可改 |
| `MarkdownMessage` | sidepanel + **Workspace** | ⚠️ 只能经 `skin` prop 改，见下方勘误 |
| `ChatMessageBubble` | sidepanel + **Workspace** | ⚠️ 同上 |
| `ContextPill` | sidepanel + **Workspace** | ⚠️ 只能改 `tone="neutral"` 分支 |
| `StatusDot`/`TreeNode`/`SectionHeader`/`CollapsibleSection` | 仅 Workspace | ❌ 不碰 |

`ContextPill` 的 `primary`/`success`/`warning`/`danger` 四个 tone 是 Workspace
在用的，一个字都不要动。

> **勘误（组 2 验收后补）**：本表最初漏了一条链路 ——
> `sidepanel/MarkdownMessage.tsx` ← `entrypoints/shared/ChatMessageBubble.tsx`
> ← `entrypoints/workspace/WorkspaceConversationChat.tsx`。
> 也就是说 `MarkdownMessage` 的任何 className 改动都会同时改变 **Workspace 页**
> 的对话渲染。它必须走 `skin?: 'default' | 'exlibris'` prop（默认 `'default'`
> 保持现状），只有侧边栏的调用点传 `'exlibris'`。详见 §3.4。

### 0.5 令牌只影响侧边栏

已 grep 确认：`Workspace.tsx` 和 `Options.tsx` 对 `bg-surface` / `text-fg` /
`bg-panel` / `accent-soft` 的命中数**都是 0**，它们跑在 Tailwind 内置色阶上。
所以改 `--vsub-*` 的值只影响侧边栏。

但 `tailwind.css` 里 `html { background-color: var(--vsub-panel) }` 是全局的，
所以新色板必须**限定作用域**，见 1.1。

### 0.6 完成定义

下面三条全绿才算做完：

```
npm run compile
npm test
npm run build
```

不接受"后续统一修测试"。不接受 `test.skip`、`test.only`、占位断言、TODO 注释、
未实现的分支。

---

## 组 1 · 皮肤地基

### 1.1 `src/assets/tailwind.css`

在 `@layer base` 的**末尾**（在 `html.dark` 与那个 `prefers-color-scheme`
兜底块之后）追加一个作用域块：

```css
/*
 * 侧边栏皮肤：中古藏书票。只在侧边栏生效——Workspace 与 Options 不使用
 * 这些令牌，但 html 的 background-color 是全局的，所以必须限定作用域。
 *
 * 两个选择器都写上：与 `html.dark` 特指度相同，靠源码顺序取胜，
 * 所以这个块必须在 `html.dark` 之后。
 */
html[data-skin='exlibris'],
html[data-skin='exlibris'].dark {
  --vsub-accent: #c49a6c;
  --vsub-accent-hover: #ddb98e;
  --vsub-accent-fg: #161514;
  --vsub-accent-soft: rgba(196, 154, 108, 0.08);
  --vsub-accent-soft-hover: rgba(196, 154, 108, 0.12);
  --vsub-accent-border: rgba(196, 154, 108, 0.22);
  --vsub-accent-text: #d3a978;

  --vsub-panel: #161514;
  --vsub-surface: #1b1a18;
  --vsub-surface-hover: #1f1d1b;
  --vsub-surface-strong: #252220;
  --vsub-raised: rgba(25, 24, 22, 0.7);
  --vsub-border: rgba(196, 154, 108, 0.12);
  --vsub-border-strong: rgba(196, 154, 108, 0.2);

  --vsub-fg: #f0e9df;
  --vsub-fg-body: #d6cec2;
  --vsub-fg-muted: #a29889;
  --vsub-fg-subtle: #8a8073;

  --vsub-cue-bg: rgba(196, 154, 108, 0.07);
  --vsub-cue-border: rgba(196, 154, 108, 0.35);
  --vsub-cue-text: #f0e9df;

  color-scheme: dark;
}
```

同文件再加两个动画（给时间锚点和悬停卡用）：

```css
@keyframes chip-in { from { opacity: 0; transform: scale(.94); } to { opacity: 1; transform: none; } }
.chip-in { animation: chip-in .16s cubic-bezier(.2, 0, 0, 1) both; }
@keyframes tip-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.tip-in { animation: tip-in .14s cubic-bezier(.2, 0, 0, 1) both; }
```
两者都要进 `prefers-reduced-motion: reduce` 的 `animation: none` 名单
（文件末尾已有这个块，加进去即可）。

### 1.2 `tailwind.config.js`

**只新增，不改现有值**。特别是 `fontSize.body` 保持 13.5px 不动。

```js
fontFamily: {
  serif: ['Newsreader', 'Georgia', 'Songti SC', 'Source Han Serif SC',
          'Noto Serif SC', 'STSong', 'SimSun', 'serif'],
  mono: [ ...保持现状... ],
},
fontSize: {
  ...保持现有四项...
  read:  ['14px',  { lineHeight: '1.78' }],
  quote: ['18px',  { lineHeight: '1.6' }],
  stamp: ['9.5px', { lineHeight: '1.4', letterSpacing: '0.1em' }],
},
```

`Newsreader` 写在栈首是有意的：首版不打包，缺失时自动落到 `Georgia`；
以后放进 `src/public/fonts/` 加一条 `@font-face` 即可生效，别处不用改。

### 1.3 `src/entrypoints/sidepanel/main.tsx`

在 render 之前打上皮肤标记：

```ts
document.documentElement.dataset.skin = 'exlibris';
```

### 1.4 主题：侧边栏固定深色

- `App.tsx` 里删除 `ThemeToggle` 组件、`THEME_CYCLE`、`THEME_LABEL`，
  以及 `overflowMenuItems` 里的主题项
- `useTheme` 的调用如果只为这个而存在，一并移除；**但 `src/ui/useTheme.ts`
  本身不要动**，Workspace 与 Options 还在用
- 先 grep 确认 `App.tsx` 里 `theme` 没有别的用途再删

### 1.5 验收

1. 侧边栏底色为 `#161514`，Workspace 与 Options 页外观与改造前**逐像素一致**
   （手动开这两个页面确认，改造前后各截一张对比）
2. `html` 上有 `data-skin="exlibris"`，且只有 sidepanel.html 有
3. 切换系统深浅色，侧边栏始终深色
4. ⋯ 菜单里不再有主题项；Options 页的主题控制仍然可用
5. `docs/prototype/exlibris.html` 里的色值与 `tailwind.css` 里逐条一致

---

## 组 2 · 外壳（header / tabs / 上下文 / 无视频态）

改 `src/entrypoints/sidepanel/App.tsx` 的 `App()` 返回体。

### 2.1 版面

自上而下，**除了 tab 下那一条，不准出现任何 `border-b` / 分隔线**：

```
14px 上边距
◇ EX LIBRIS ............................ ＋ ⋯     ← 图标只剩两个
13px
对话  字幕 248 .............. 01:19:04 · STAMPED   ← tab 行
1px rgba(196,154,108,.12)                          ← 唯一一条线
10px
Karpathy // Deep Dive into LLMs · 3:31:24          ← mono 10px 视频行
```

- 菱形：`7×7px`，`border: 1px solid var(--vsub-accent)`，`rotate(45deg)`，
  `aria-hidden`
- `EX LIBRIS`：serif 11.5px / `letter-spacing: .22em` / 大写 / accent 色。
  **三个状态里恒定不变**，不要按状态改成 VIDEO / PLATE
- tab：serif 14.5px，选中态 `box-shadow: inset 0 -1px 0 0 var(--vsub-accent)`，
  未选中 `fg-muted`；字幕数用 mono 10px
- 右侧 `01:19:04 · STAMPED`：mono 9.5px，`letter-spacing: .1em`
- 视频行：mono 10px、`truncate`、`title` 给全名

### 2.2 图标收纳

右上只留 `＋`（新对话）和 `⋯`。以下全部移进 `⋯` 菜单，
**保留各自原有的 `aria-label` 与 testid**：

- 历史会话（testid 与 `aria-label="历史会话"` 不变）
- 加入项目（`aria-label="加入项目"` 不变；徽标数改为菜单项右侧的计数文字）
- 打开 Workspace（`data-testid="open-workspace-btn"` 不变）
- 重新抓取字幕、设置（已在菜单里）

`ConversationDrawer` 的锚点跟着 `⋯` 走：把 drawer 挂在 header 这个
`relative` 容器下。

⚠️ `App.ia-phase1.test.tsx` 有多处 `findByProps({'aria-label': '历史会话'})`
且都由 `ensureChatTab()` 保护——只要 label 和 testid 不变、元素仍在 DOM 里，
这些测试应当继续通过。**先跑一遍确认，不要先改测试。**

### 2.3 删除会话条

`data-testid="conversation-bar"` 整块删除。会话标题移到视频行之后，
作为同一行的次级文字（仅「对话」tab 下显示）。

⚠️ `App.flow.test.tsx` 要求存在
`<span title="新会话" className*="truncate">` 且 `parent` 不是 `button`。
迁移后必须仍满足。

### 2.4 无字幕警告

现在那条全宽琥珀带删掉，改成输入坞**上方**的一个柔色块：
`rounded` 6px、`bg-amber-500/15`、无边框，内含原文案与「抓取字幕」按钮。

⚠️ `App.ia-phase1.test.tsx` 第 10 条断言 `role="alert"` 节点文本包含
**`当前视频暂无字幕，对话将基于无字幕模式降级运行。`** 与 `抓取字幕`。
**文案一字不改**，只改容器样式。

### 2.5 无视频态

`EmptyStateCard` 改造（仅 sidepanel 使用，可自由改）：

- 去掉虚线边框与圆形图标底
- kicker：mono 9.5px 大写 `AWAITING A FOLIO`
- 标题：serif 20px，文案 **`这一页还没有视频。`**
- 描述：serif 14px / 1.8
- 两个动作按钮：4px 直角、serif 13.5px

保留 testid：`empty-state-no-video`、`-title`、`-description`、
`empty-state-open-workspace`、`empty-state-supported-sites`，
以及文案 `打开工作区` / `支持的站点`（`App.ia-phase1.test.tsx` 第 2 条在断言）。

此态下「字幕」tab、输入框 textarea、截图按钮全部 `disabled={true}`
（真的 disabled 属性，不是只改颜色）。

### 2.6 验收

1. 侧边栏**外壳**（App.tsx 自身渲染的 header / tabs / 视频行 / 降级提示 /
   输入坞）DOM 里 `border-b` 出现次数为 **0**（写一条测试断言）。
   **统计时排除 `MarkdownMessage` 与 `ProjectSelectDrawer` 两棵子树**：
   前者被 Workspace 共用（见 §0.4 勘误），后者是独立的全屏抽屉，
   不属于「对话上方那四条横带」那个问题，本次不动它的边框。
2. `conversation-bar` 查询结果为 0 个
3. `⋯` 菜单打开后能找到 `aria-label="历史会话"`、`aria-label="加入项目"`、
   `data-testid="open-workspace-btn"`
4. 无视频时：`字幕` tab、textarea、截图按钮三者 `disabled === true`
5. 无字幕时 `role="alert"` 文本仍包含那句完整的降级文案
6. `App.ia-phase1.test.tsx` 与 `App.flow.test.tsx` 全部通过，未修改

---

## 组 3 · 对话态

### 3.1 新增 `src/ui/components/PlateCard.tsx`

印记卡。四角装饰线 + 半透明底 + 投影。

```tsx
interface PlateCardProps {
  label?: string;          // 居中小标签，如 CITED PASSAGE
  children: React.ReactNode;
  footer?: React.ReactNode; // 分隔线下方，如跳转按钮
  testId?: string;
}
```

- 容器：`border: 1px solid var(--vsub-border-strong)`、`rounded-lg`(8px)、
  `bg-[var(--vsub-raised)]`、`shadow-[0_18px_40px_rgba(0,0,0,.45)]`、`relative`
- 四角：四个 `absolute` 的 `8×8px` span，`aria-hidden`，两条边
  `1px solid rgba(196,154,108,.4)`，定位 `6px`
- `label`：居中、serif、10px、`letter-spacing:.22em`、大写、`#b8905f`
- `footer` 前有一条居中 `36–46px` 宽的分隔线

**只给 `ui/components/` 加这一个文件。** 配套写 `PlateCard.test.tsx`：
渲染 label / children / footer、四角 span 有 `aria-hidden`。

### 3.2 `src/entrypoints/shared/ChatMessageBubble.tsx`

- **用户气泡**：`bg-surface-hover` + `border border-subtle` +
  **`rounded` 4px**（不是大圆角）+ serif `text-read` + `text-fg`。
  现在的 `bg-accent` 饱和底去掉——滚动时一列铜色块比一列文字难读
- **助手正文**：serif `text-read text-fg-body`，段间距 12px
- **来源行**：现有的进度/工具标签之上加一行
  `ANNOTATION · {n} CUES READ`，serif 10px `letter-spacing:.2em` 大写
  `#a08558`。`n` 取本条消息可信引用所覆盖的字幕条数；拿不到就省略整行，
  **不要编数字**
- **Reasoning / ToolStep**：去掉现有描边，改 `bg-surface` + `rounded` 4px，
  保留全部 testid 与展开逻辑
- 保留 `user-message-bubble`、`assistant-message-bubble`、
  `assistant-message-body`、`reasoning-block`、`reasoning-toggle`、
  `reasoning-body`、`tool-step`、`tool-step-toggle`、`tool-step-details`、
  `tool-confirm-section`、`tool-confirm-allow`、`tool-confirm-reject`、
  `waiting-indicator`、`progress-step` 全部 testid

### 3.3 引用渲染

引用分两级，**这是本组的核心**：

**第一级——印记卡。** 本条消息的第一条引用用 `PlateCard` 呈现：
`label="Cited Passage"`、英文原句斜体 15px 居中、中文译文 12.5px 居中
（没有译文就只显示原句）、`footer` 是 `✦ {时间码} — 跳到这里` 按钮，
点击走现有的 `handleReferenceTimeAction`。

**第二级——脚注胶囊。** 其余引用排成一行：
`Also  ✦1:19:04  ✦1:31:55`。胶囊：22px 高、`rounded` 3px、
`border rgba(196,154,108,.22)`、`bg-accent-soft`、mono 10.5px、`accent-text`。

**悬停/聚焦出原句**：胶囊容器 `relative`，悬停时在其上方 9px 处渲染一张
毛玻璃小卡（`bg-[rgba(28,26,24,.94)]`、`backdrop-blur(14px)`、
`border rgba(196,154,108,.22)`、`rounded` 6px、`shadow-[0_14px_34px_rgba(0,0,0,.55)]`、
`.tip-in`），内容是时间码 + 英文原句 + 中文译文。
`onMouseEnter`/`onMouseLeave` **与** `onFocus`/`onBlur` 都要绑，键盘可达。

**原句从哪来（勘误，组 3 开工前补）。** 本节初稿写的是「取 reference 自带的
字段」——这是错的：`MessageReference`（`src/core/references.ts`）只携带
`sourceId` / `video` / `documentId` / `chunkId` / `title` / `url` / `fromMs` /
`toMs`，**没有任何正文字段**，契约本次也不改。

正确的来源是**本地已加载的字幕**：

1. 先判断这条 ref 是否指向当前视频（`ref.video` 与当前 `videoKey` 比对）。
2. 是 → 用 `ref.fromMs` / `ref.toMs` 在 `state.transcript.cues` 上切片
   （cue 结构 `{ idx, fromMs, toMs, content }`），拼出原句。
   这份字幕就是「字幕」tab 渲染的同一份，来自 capture 层的持久化数据。
3. 译文同理，走组 5 已有的 `GET_TRANSLATION`（IndexedDB，`kind='translated'`），
   切同一时间段。没有译文就只显示原文，不影响 `PlateCard` 渲染。

⚠️ **仍然严禁从模型输出里找文本凑。** 下列三种情况一律降级 ——
ref 指向其它视频（跨视频知识检索）、当前视频字幕尚未加载、该时间段内没有 cue
—— 此时 `PlateCard` 与悬停卡都不渲染，只保留可点击的时间胶囊。

### 3.3.1 引用渲染的两条验收

- 引用指向**当前视频**且时间段内有 cue：`PlateCard` 渲染，且其原句文本
  等于按 `fromMs`/`toMs` 从 `state.transcript.cues` 切出的内容拼接。
- 引用指向**其它视频**、或字幕未加载、或该时间段无 cue：`PlateCard` 与
  悬停卡都不渲染，时间胶囊仍存在且可点击跳转。

### 3.4 `MarkdownMessage.tsx` / `ReferenceList.tsx` / `CitationPill.tsx`

- ⚠️ **`MarkdownMessage` 是 Workspace 共用组件**：`MarkdownMessage` ← `entrypoints/shared/ChatMessageBubble.tsx`
  ← `entrypoints/workspace/WorkspaceConversationChat.tsx`。
  所以**不允许直接改它的 className**。做法：给 `MarkdownMessage` 与
  `ChatMessageBubble` 各加一个 `skin?: 'default' | 'exlibris'`，默认 `'default'`
  完全保持现有外观；只有侧边栏的调用点传 `skin="exlibris"`。
  Workspace 的调用点一个字都不改。必须有一条测试证明
  `skin` 缺省时 `h1` / `th` / `td` / 代码卡头部的 `border-b` 仍在。
- （`skin="exlibris"` 分支下）Markdown 正文改 serif `text-read`；`h1` 去掉 `border-b`
- 行内 `code`、代码块：`bg-surface` + `rounded` 4px，去描边
- 表格：去外框，`bg-surface` 包一层
- `ReferenceList` 的降级列表与 `CitationPill` 统一成 3.3 的脚注胶囊样式
- `ReferenceList.test.tsx` 有 2 处 className 断言，按需同步更新

### 3.5 验收

1. 用户气泡 className 含 `rounded`(4px) 与 `bg-surface-hover`，
   **不含** `bg-accent`
2. 一条带 3 个引用的助手消息：渲染 1 张 `PlateCard` + 2 枚脚注胶囊
3. 胶囊 `focus` 后悬停卡出现，`blur` 后消失（用测试断言，不要只手动点）
4. 引用里没有原句文本时，胶囊仍渲染且可点，悬停卡不渲染
5. 3.2 列出的全部 testid 仍可查询到
6. `ChatMessageBubble.test.tsx` 全部通过

---

## 组 4 · 输入坞与时间锚点

### 4.1 外观

`ChatInput` 容器：`bg-surface` + `border border-strong` + `rounded` 7px +
`p-[5px_6px_6px]`。textarea 用 serif 14.5px。
**内部不画任何分隔线**（现在那条 `border-t` 删掉）。

发送键：`28×28`、`rounded` 4px。无输入时 `bg-accent-soft-hover text-fg-muted`；
有输入时 `bg-accent text-accent-fg`。

快捷问法改成 2 列 grid 的方块按钮（serif 13.5px、`rounded` 6px、
`border rgba(196,154,108,.16)`），替换现在的横向滚动胶囊条。

### 4.2 时间锚点（新功能）

`ChatInput` 新增本地 state `anchorOn`，默认 `true`（仅当 `hasVideo` 且拿得到
`currentMs` 时才渲染这枚 chip）。

- 挂着：`✦ {formatTimestamp(currentMs)}` + `×`。
  `bg-accent-soft-hover`、`rounded` 4px、23px 高、mono 10.5px、`accent-text`，
  带 `.chip-in`
- 摘掉：`＋ {formatTimestamp(currentMs)}`，描边款，同样带 `.chip-in`
- placeholder 跟着切：`就此印记展开探讨…` ↔ `就整片展开探讨…`
- `×` 按钮 `aria-label="移除时间点，改为提问整片"`，
  `＋` 按钮 `title="把当前播放时间点带上"`
- **不加输入框下方的解释小字**

新增 testid：`chat-time-anchor`、`chat-time-anchor-clear`、
`chat-time-anchor-restore`。

### 4.3 锚点如何进入提问（关键实现说明）

**不改消息协议。** `background.ts` 只允许改下面 §4.3.1 点名的那 4 行，
其余一概不动。

`useChat` 的 `start(text, command, attachments)` 里，第一个参数是**气泡里显示的
文本**，`command.text` 是**发给模型的文本**——两者本来就可以不同
（`summarize` 就是这么做的：显示「把这个视频总结成章节。」，命令是
`{type:'summarize'}`）。

所以：

1. `useChat.send` 增加第四个可选参数 `atMs?: number`
2. 命中时 `command.text` 前置一行作用域说明，例如
   `［当前播放位置 ${formatTimestamp(atMs)}，请优先围绕这一段的字幕作答］\n`
3. 传给 `start()` 的第一个参数仍是用户原始文本 —— 气泡里看不到那行前缀
4. `App.tsx` 的 `sendChat` 透传 `atMs`；`ChatInput` 在 `anchorOn` 时传
   `currentMs`，否则不传

`ChatInput` 需要新增 `currentMs` prop，由 `App` 从 `state.currentMs` 传下来。

### 4.3.1 前缀不能渗进持久化层（勘误，组 4 开工前补）

初稿说「气泡里看不到前缀」就完事了，这是错的——它只保证了**内存里**的气泡。
worker 持久化的是 `command.text`，所以前缀会漏进两个地方：

- `src/entrypoints/background.ts:3062` `const userText = … : command.text;`
  这个 `userText` 被 5 处消费：`3182` / `3414` 自动标题、`3287` / `3371`
  写库、`3401` 推入 model history。
- 结果是：**从数据库恢复的历史气泡带着前缀**，**自动生成的会话标题也带着前缀**。

修法（已授权改 `background.ts`，仅限此处）：

1. 在一个共享模块里放三样东西：前缀常量、`buildAnchoredText(text, atMs)`、
   `stripAnchorPrefix(text)`。`useChat` 用前者拼，worker 用后者剥，
   **同一个常量**，不许两边各写一个正则。
2. `background.ts` 里在 `userText` 之后加一行
   `const displayText = stripAnchorPrefix(userText);`
3. `3182` / `3287` / `3371` / `3414` 四处改用 `displayText`；
   **`3401` 保持 `userText` 不变**——那条是喂给模型的，前缀必须留着。
4. 不动 `ChatPortCommand` 类型，不动端口协议，不动任何 handler 的分发逻辑。

已知且接受的局限：锚点是**单轮**的。会话恢复后 model history 从库里读的是
剥过前缀的文本，所以模型在后续轮次里不再看到那句作用域说明。这是刻意的，
不要为此去给消息表加字段。

### 4.4 验收

1. 有视频时默认渲染 `chat-time-anchor`
2. 点 `chat-time-anchor-clear` 后该 chip 消失、`chat-time-anchor-restore` 出现，
   placeholder 文案改变；再点一次能还原
3. 锚点挂着时发送：`useChat` 收到的 `command.text` **包含**时间码前缀，
   而 `chat.entries` 里那条 user 消息的 `text` **不含**前缀（两条断言都要写）
4. 锚点摘掉时发送：`command.text` 不含前缀
5. 无视频时不渲染锚点
6. 输入坞内部无 `border-t`
7. `src/core/messaging.ts` 的 diff 为空；`background.ts` 的 diff **只有**
   §4.3.1 点名的那 1 行新增 + 4 行替换，别的一行都不许动
8. 锚点挂着时发送后，**写进库的那条 user 消息 `content` 不含前缀**
   （断言 `persistMessage` 收到的 payload）
9. 同上场景下，自动生成的会话标题不含前缀
10. `3401` 推入 model history 的那条**仍然含**前缀（防止把前缀剥过头）

---

## 组 5 · 字幕态

### 5.1 版面

工具栏一行：左「跟随播放」开关，右 `原文 / 译文 / 双语`。
**去掉独立的「AI 翻译」按钮**（见 5.2）。

搜索框：`border rgba(196,154,108,.18)` + `rounded` 4px + `bg-surface`，
前缀 `✦` 字形，serif 13.5px。现在那个圆角填充款换掉。

字幕行：
- 时间码左栏固定 `52px`，mono 9.5px，`#6e655a`
- 正在播放行：`bg-cue` + `border-cue` 1px + `rounded` 4px，时间码前加 `✦ `
  并改 `accent-text`
- 英文行 serif 14px / 1.6，译文行 serif 13px / 1.65（`.row-in` 淡入）
- 保留现有 `data-cue-idx`、`data-font-size` 属性与字号设置联动
  （`App.settings.test.tsx` 在断言字号生效）

底部：左 `SOURCE · ENGLISH` / `RENDERED · 中文` / `BILINGUAL PLATE` 小标签，
右「导出」按钮（`ExportTranscriptMenu` 保持功能，外观改 4px 直角）。

`跟随播放` 的滚动定位逻辑（`TranscriptPane` 里那段算 `chromeAbove` 的
`useEffect`）**行为不要改**，但顶部 chrome 高度变了，注释里的推导要同步更新。

### 5.2 翻译入口并进 tab（新交互）

改 `src/entrypoints/sidepanel/useTranslation.ts` 与 `TranscriptPane`。

状态机：

| 条件 | `译文`/`双语` tab 的样子 | 点击行为 |
|---|---|---|
| 未翻译、非当前视图 | `#8c8275` + `inset 0 -1px 0 0 rgba(196,154,108,.22)`（半透明铜线）；`title="还没翻译 —— 点一下会先用当前模型翻译全部 N 条"` | 触发 `startTranslate()`，进入翻译中 |
| 翻译中 | 两个 tab 隐藏，原地显示 `{译文\|双语} {done}/{total} ×` | `×` 调 `abortTranslate()` |
| 已翻译 | 常规 tab 样式 | 切换视图 |

翻译中在工具栏下方渲染一条 2px 进度条：
底 `rgba(196,154,108,.14)`，条 `var(--vsub-accent)`，
`width: {done/total*100}%`，`transition: width .24s linear`。

译完**自动切到刚才点的那个视图**（`startTranslate` 已支持 `manual` 参数，
沿用现有机制，别新造）。

新增 testid：`transcript-view-original`、`transcript-view-translated`、
`transcript-view-bilingual`、`transcript-translating`、
`transcript-translate-cancel`、`transcript-translate-progress`。

### 5.3 视图模式按视频持久化

译文本身已存 IndexedDB（`saveTranscriptToDB` kind=`'translated'`，
经 `GET_TRANSLATION` 读回），**这部分机制不要改**。

要新增的只是**视图模式**的记忆：切回同一个视频时恢复上次在看的
原文/译文/双语。

- 存 `chrome.storage.local`，key：`ui.sidepanel.viewMode.{videoKey}`
  （常量放在 `src/core/messaging.ts` 已有常量区旁边，或
  `useTranslation.ts` 内部导出，二选一，在报告里说明选了哪个）
- 读取是异步的，**必须处理竞态**：`App.tsx` 里 `LAST_TAB_STORAGE_KEY` 那段
  已经有一套 race-safety 写法（`tabWriteCountRef` / 生成号），照抄那个模式，
  不要写一个会被慢响应覆盖的朴素版本
- 视频切换时清掉内存态，不要把上一个视频的视图带过去
- 没有译文时读到 `translated`/`bilingual` 要降级回 `original`

### 5.4 验收

1. 未翻译时点「双语」→ 出现 `transcript-translating` 与
   `transcript-translate-progress`，两个视图 tab 隐藏
2. 翻译中点 `transcript-translate-cancel` → 回到未翻译态，视图仍是 `原文`
3. 译完自动切到「双语」，字幕行同时显示英文与中文
4. 已翻译后在三个视图间切换不再触发翻译（断言 `startTranslate` 未被再次调用）
5. 切到别的视频再切回来，视图模式恢复；慢 `storage.get` 不会覆盖用户在等待
   期间的手动切换（写一条乱序响应的测试，照 `App.ia-phase1.test.tsx`
   第 16/17 条的写法）
6. 没有译文时读到 `bilingual` 会降级为 `original`
7. 工具栏里不存在独立的「AI 翻译」按钮
8. `App.settings.test.tsx` 的字号与导出格式两条仍通过

---

## 附录 A · 会被打破的测试

以下是**预期会红**的，按组修：

| 文件 | 原因 | 处置 |
|---|---|---|
| `App.ia-phase5-2.test.tsx`（40 处 className 断言） | 整份文件钉的是上一轮的视觉定稿，已被本次取代 | **整份删除**，新增 `App.exlibris.test.tsx` 顶替，覆盖组 2/3/4/5 的验收条目 |
| `IconButton.test.tsx` 第 115–116 行 | 断言 `bg-neutral-100` / `dark:bg-neutral-800` | 改成断言新的 token class |
| `ContextPill.test.tsx` | 断言 `bg-accent-soft-hover` / `text-accent-text` | 这两个 token 名不变，**应当继续通过**；先跑再说 |
| `ReferenceList.test.tsx`（2 处） | 引用胶囊改样式 | 同步更新断言 |
| `App.ia-phase1.test.tsx` 第 11 条 | 断言 ⋯ 菜单含「主题」项 | 主题项已移除，删掉该断言中主题那一项，其余保留 |

**除上表外的任何测试变红，先当成自己改错了**，不要顺手改测试。

## 附录 B · 风险

1. **令牌作用域**：`html[data-skin]` 块若放错位置（在 `html.dark` 之前），
   深色模式下会被覆盖。改完必须手动切系统深浅色各验一次。
2. **共享组件误伤**：`ContextPill` 的非 neutral tone 一旦被动，Workspace
   立刻变样。改完打开 Workspace 页确认。
3. **锚点前缀泄漏到气泡**：组 4 验收第 3 条就是为这个写的，两条断言缺一不可。
4. **视图模式竞态**：5.3 是最容易写出 bug 的一段，照抄既有 race-safety 模式。
5. **`跟随播放` 定位失准**：顶部 chrome 高度变了，如果滚动定位偏了，
   是那段 `chromeAbove` 计算的问题，不是新代码的锅。

## 附录 C · 提交规范

按组提交，中文提交信息，格式沿用仓库现状：

```
refactor(exlibris): 组 N — 一句话说明
```
