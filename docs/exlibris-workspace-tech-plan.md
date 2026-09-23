# 工作区 · 藏书票皮肤 — 技术方案

侧边栏已经换成「中古藏书票」（见 `docs/exlibris.md`、`docs/exlibris-tech-plan.md`）。
这份方案把同一套皮肤和几处交互调整搬到工作区（`src/entrypoints/workspace/`）。

- **设计稿**：画布「vSub 侧边栏 — 4 版方向」的「工作区」页，共 5 张画板。
  源文件拷贝在 `docs/prototype/workspace/*.dc.html`，**尺寸、颜色、间距以这些文件里的内联样式为准**。
  这些文件依赖画布运行时，不能直接在浏览器打开，当作带精确数值的标注稿来读。
  `{{…}}` 是画布的模板占位，旁边的 `renderVals()` 说明它取什么值。
- **分支**：`refactor/workspace-exlibris`（基于 `refactor/design-tokens-sidepanel`）。
- **已完成的前置**：`fe022c6 refactor(data): 一段会话最多属于一个项目`（见 §1）。

---

## 0. 边界

### 0.1 可以改

- `src/entrypoints/workspace/**`（含测试）
- `src/assets/tailwind.css`、`tailwind.config.js`：**只能新增**令牌（§2.2），不改已有值
- `src/entrypoints/workspace/main.tsx`：启用皮肤（§2.1）

### 0.2 不能改

- `src/entrypoints/background.ts`、`src/core/**`、`src/llm/**`、`src/capture/**`、`src/asr/**`、`src/mcp/**`：
  这一轮**不需要改任何后台、协议或数据层代码**。需要的数据全都能从现有消息拿到。
- `src/entrypoints/options/**`
- `src/ui/components.tsx` 等 `@/ui/*`：侧边栏也在用（`ContextPill`、`OverflowMenu`、`IconButton`、`EmptyStateCard`）。
  工作区需要的新样式组件**写在工作区目录里**，不要改共享组件。
- `src/entrypoints/sidepanel/**`，唯一例外见 §0.3。
- IDB schema、manifest、`wxt.config.ts`

### 0.3 共享组件

| 组件 | 位置 | 谁在用 | 这一轮怎么处理 |
|---|---|---|---|
| `ChatMessageBubble` | `entrypoints/shared/` | 侧边栏、工作区 | 工作区改传 `skin="exlibris"`。**不改组件本身** |
| `MarkdownMessage` | `entrypoints/sidepanel/` | 经 `ChatMessageBubble` 两边都用 | 跟着 skin 走，不改 |
| `useChat` / `useConversations` / `useProjects` | `entrypoints/sidepanel/` | 两边 | 只调用，不改 |
| `useTranslation` | `entrypoints/sidepanel/` | 侧边栏；这一轮工作区也用 | 只调用，不改（§3.8） |
| `handleReferenceTimeAction` 等 | `sidepanel/ReferenceList.tsx` | 两边 | 只调用 |

**改动前先 grep 一遍组件的使用方**。上一轮就是没看到 `MarkdownMessage` 被工作区复用，结果把工作区的边框也删了。

---

## 1. 数据层（已完成，这里只作说明）

**一段会话最多属于一个项目**，检索固定走这个项目的全部来源（NotebookLM 的模式）。

- 持久化字段**仍然是** `Conversation.projectIds: string[]`，检索范围参数（`{ projectIds }`）也没变，
  只是长度最多为 1。
- 写入：`CREATE_CONVERSATION` / `UPDATE_CONVERSATION` 传两个以上项目时，仓库会抛错
  `A conversation can belong to at most one project`。
- 读取：旧数据里还挂着多个项目的会话，一律按「没有项目」处理。启动时的迁移
  `conversation-scope-v1` 已经把它们裁成一个项目。

UI 层据此：

- 会话的项目 = `conversation.projectIds[0] ?? null`。
- **不要再写任何「增删项目」的界面**。`Workspace.tsx` 里的 `handleToggleProjectScope`、`scopeActionError`，
  以及传给 `ContextRail` 的 `onToggleProjectScope` / `scopeActionError`，全部删除。
  这些 props 在 `ContextRail` 里从来没有被渲染过，是死代码。

---

## 2. 皮肤

### 2.1 启用

`workspace/main.tsx` 在渲染前加两行：

```ts
document.documentElement.dataset.skin = 'exlibris';
document.documentElement.classList.add('dark');
```

- 第一行让 `tailwind.css` 里 `html[data-skin='exlibris']` 的令牌生效，和侧边栏同一套值。
- 第二行是安全网：还没迁完的 `dark:` 类会按深色渲染，不会在深色底上冒出白块。
- `Workspace.tsx` 删除 `ThemeToggle` 组件、`useTheme()` 调用和 `THEME_CYCLE` / `THEME_LABEL`。
  浅色模式推迟，工作区暂时只有深色。

**验收**：工作区源码里不再出现 `useTheme`。组件里新写的颜色一律用令牌类
（`bg-panel`、`text-fg-muted`、`border-subtle`、`text-accent-text`…），**不再新增 `dark:` 变体**。
已有的 `neutral-*` / `blue-*` / `purple-*` / `emerald-*` / `amber-*` / `red-*` 类在工作区范围内要清到 0（§5 有 grep 命令）。

### 2.2 新增令牌

工作区需要三个状态色。在 `tailwind.css` 里**三处都加**：`:root`、`html.dark`（以及它的 `prefers-color-scheme` 兜底块）、
`html[data-skin='exlibris']`。

| 令牌 | `:root` | 深色 | exlibris | 用在哪 |
|---|---|---|---|---|
| `--vsub-ok` | `#059669` | `#34d399` | `#9aae84` | 可检索（鼠尾草绿） |
| `--vsub-warn` | `#d97706` | `#fbbf24` | `#d0a45a` | 缺字幕、未就绪数字（琥珀） |
| `--vsub-danger` | `#dc2626` | `#f87171` | `#cf8472` | 建立失败、删除确认、错误提示（陶土红） |

`tailwind.config.js` 的 `colors` 下加 `ok: 'var(--vsub-ok)'`、`warn: …`、`danger: …`。
错误提示框统一写成：`text-danger` 文字，底色 `rgba(207,132,114,.08)`，不加描边，不再用红色框。

### 2.3 版面语汇（全部页面通用）

数值出自 `docs/prototype/workspace/*.dc.html`，这里只列规则：

- **三栏只靠底色区分，一条竖线、横线都不画**：
  左栏（书架）`#121110`，正文 `bg-panel`（`#161514`），右栏 `#1a1917`。
  书架色和右栏色是这次新增的两个装饰色，直接写在组件里，不进令牌表。
- 不再有全宽顶栏。字标「◇ EX LIBRIS 工作区」放在左栏顶部；搜索框放在正文区顶部，最大宽 520px。
  右侧一行 mono 小字统计：`N VOLUMES · N CONVERSATIONS`。
  **标注稿里的 `N SOURCES` 不做**：没有全局来源数的消息，为一行装饰逐个项目去请求不值得，
  而且同一个来源可能属于多个项目，直接相加会重复计数。
- **字体**：衬线只用在字标、英文小标签（`CATALOGUE`、`SOURCES`、`ANNOTATION` 这类）、页面标题、
  对话正文（`ChatMessageBubble` 自带）、英文原句。**列表、说明、按钮、中文长文一律无衬线**，
  因为 Windows 上的中文衬线会落到宋体。
- 选中态：浅铜底 `accent-soft` + 左侧 1px 铜色内阴影（`box-shadow: inset 1px 0 0 0 var(--vsub-accent)`）。
  不用蓝色，也不用加粗。
- 小标签：serif 10px、`letter-spacing: .22em`、大写，颜色 `#a08558`。

---

## 3. 逐项改动

每一项都写明对应的画板。**已有的 `data-testid` 默认保留**：元素挪了位置，testid 跟着走；
元素被删掉时，testid 也删掉，对应的测试同步改（§4）。

### 3.1 外壳（所有画板）

- 删除 `<header>` 顶栏，改成三栏 flex：左栏 248px / 正文 flex-1 / 右栏 360px。
- **首页不渲染右栏**（`route.type === 'home'` 时不挂 `ContextRail`）。其余路由照旧。
- 左栏折叠逻辑保留（<1024px 自动折叠、手动覆盖），折叠态改成同样的深色书架样式。
- `workspace-search-form` / `-input` / `-submit` 三个 testid 保留。提交按钮可以做成输入框里的小元素，
  但必须仍是 `type="submit"` 的按钮。

### 3.2 左栏导航（画板：任意一张的左栏）

从上到下：

1. **字标行**：「◇ EX LIBRIS」+「工作区」，右边是折叠按钮（`toggle-nav-btn`），点字标回首页。
2. **项目**区：小标签「项目」，右边是「新建项目」（`open-create-project-btn`）和「刷新」两个按钮。
   - 项目行：▾ 展开箭头 + 项目名（sans 13.5px）+ 右侧 mono 会话数。
     选中项目用 §2.3 的选中态。testid 沿用 `project-nav-item-{id}` / `project-nav-toggle-{id}`。
   - 展开后：项目下的会话行（缩进 24px，sans 12.5px，前面一个 4px 的菱形；当前会话菱形实心、铜色），
     最后是「＋ 新会话」（`project-new-conversation-{id}`）。
   - 最后一行「＋ 新建项目」（`nav-create-project-row`）。
   - 新建项目表单 `create-project-form` 保留，换皮即可。
3. **最近**区：小标签「最近」+ 刷新按钮。列出**不属于任何项目的会话**（沿用现在的 `unassociatedConvs` 计算），
   平铺、不缩进、占满剩余高度并可以滚动，按 `updatedAt` 倒序。
   行 testid 用 `conversation-nav-item-{id}`。
4. **底部**：「⚙ 设置」，调用 `chrome.runtime.openOptionsPage()`，只在 API 存在时渲染（和现在一样）。

删除：

- 「未分类」这个树节点，以及 `project-nav-toggle-unassociated` 和 `__unassociated` 的展开状态。
- 原来的「最近 8 条」折叠区（`nav-recent-section` / `nav-recent-toggle` / `nav-recent-conversation-*`），
  连同 `RECENT_OPEN_STORAGE_KEY` 的存取和 `recentConversations`。它和新的「最近」重名，内容也重复。

不要用 `@/ui/components` 的 `TreeNode` / `CollapsibleSection`，在工作区目录里新写一个 `NavTree.tsx`。

### 3.3 首页（画板 `WHome`）

- 小标签 `THE LIBRARY` + 衬线 30px 标题「工作区」+ 一行说明，右边是「＋ 新建项目」
  （`home-create-project-btn`，描边铜色按钮）。
- 小标签 `MY VOLUMES` + 「共 N 个知识库」；卡片网格改成 `grid-cols-4`，gap 16px。
- 项目卡（`home-project-card-{id}` 以及卡内所有现有 testid 保留）：
  - 左上 mono 编号 `Nº 01`（按列表顺序），右上 mono「N 来源 · N 会话」
  - 衬线 18px 项目名，两行截断的描述
  - 底部：就绪文字 + mono 百分比，2px 铜色进度条（`home-project-readiness-progress*` 保留），「最近活动」+ mono 日期
- 「新建项目」卡（`home-create-project-card`）：虚线描边，文字铜色。
- 删掉现在顶部说明区下面的 `border-b`。

### 3.4 项目概览（画板 `WProject`）

- 头部：小标签 `VOLUME Nº 0X` + 衬线 28px 项目名 + 描述。右边两个按钮：
  - 「＋ 新会话」（`create-project-conversation-btn`）
  - **⋯ 菜单（新增）**，`aria-label="项目设置"`，`aria-haspopup="menu"`。菜单项依次是：
    - 「重命名」和「编辑描述」：都打开同一个**行内编辑表单**，放在标题下方，
      testid 沿用 `edit-project-form`、`-name`、`-description`、`-submit`，提交调用现有的 `handleUpdateProject`
    - 细分隔线，然后是「删除项目…」：红字，用 `ConfirmAction` 二次确认，testid 沿用 `delete-project-btn`，调用 `handleDeleteProject`

    菜单要能用 Esc 关闭，点菜单外部也要关闭。
- **三张统计卡改成一行文字**：
  「**9** 个来源 · **5** 个可检索 · **4** 个未就绪」。数字用 mono 15px；可检索用 `text-ok`，未就绪用 `text-warn`。
  三个数字所在的 span 分别沿用 `project-overview-stat-sources` / `-indexed` / `-pending`。
  有**建立失败**（`readiness === 'failed'`）的来源时再加一行：
  - 只有 1 个：红点 +「「标题」建立失败」+ 铜色「重试」（`project-overview-retry-{id}`，调用 `knowledge.retry`）
  - 有多个：红点 +「N 个来源建立失败，可在右侧来源列表逐个重试」，**不放按钮**。
    概览页只做汇总，逐项操作留给右栏，不在这里再做一份列表。

  只是「未建立」或「建立中」的来源不在这一行出现，它们只算进上面「未就绪」的数字里。
  如果现有测试依赖「对第一个未就绪来源点重试」，按这条规则改写，并在报告里写明。
- 小标签 `RECENT CONVERSATIONS` + 「N 段」；列表行（`project-overview-recent-{id}`）不加卡片边框，
  悬停时出浅底。行内是衬线 15px 标题、sans 12.5px 的首条消息摘要、右侧 mono 日期。
- 底部是输入坞：和侧边栏的输入坞同样的外形（`surface` 底、`border-strong` 描边、7px 圆角、衬线 14.5px 文本），
  左下角放一个**只读**的项目标签「✦ 项目名」，右下是发送键（输入为空时灰，有字时铜色实心）。
  testid 沿用 `project-overview-composer` / `project-overview-send-btn`。删掉「Enter 发送 · Shift+Enter 换行」那行小字，
  这个说明挪到发送键的 `title` 里。

**`ContextRail` 里要删掉的项目管理 UI**（它们已经挪到上面的 ⋯ 菜单）：

- 右栏头部的「项目设置」按钮（`rail-project-settings-btn`）和「新建项目」按钮（`rail-create-project-btn`）
- 「项目名 · 编辑 · 删除」这一行，以及 `ContextRail` 自己的编辑表单和相关 state（`editingProjectId` 等）
- 对应的 props：`onUpdateProject`、`onDeleteProject`、`onCreateProject`、`projectActionError`
  （`projectActionError` 改为在概览页头部显示）

### 3.5 会话页（画板 `WConversation`）

- 头部内容居中，最大宽 760px：
  - mono 小标签 `CONVERSATION · MM-DD HH:mm`（用 `createdAt`）
  - 衬线 22px 标题（重命名表单 `rename-conversation-*` 保留）
  - 右侧三个纯文字按钮：重命名 / 导出 Markdown / 删除。
    删除沿用 `ConfirmAction`，确认时在原位显示「连同全部消息删除？ [确认删除] [取消]」，用红字。
- **知识范围一行（只读）**，testid 沿用 `conversation-context-pills`：
  - 有项目：浅铜底标签「✦ 项目名」+「检索这一卷的全部 N 个来源，其中 M 个可检索」。
    两个数分别来自 `currentSources.length` 和 `knowledge.state.summary.ready`。
  - 没有项目（「最近」里的会话）：「这段对话没有归入项目，只能查看。回到视频页的侧边栏可以继续聊。」
- 删掉 `chat-scope-prompt`（那条让人去「右侧勾选」的黄色提示）。
- 左栏选中的是项目下的会话时，`effectiveProjectId` 取 `conversation.projectIds[0]`（现在已经是这个逻辑）。

### 3.6 对话区（`WorkspaceConversationChat.tsx`，用于会话页和阅读页）

- 去掉外面那层圆角边框容器。消息列最大宽 760px，居中。
- `ChatMessageBubble` 传 `skin="exlibris"`。阅读页另外传 `currentVideo` 和 `currentCues`（§3.8）。
- 输入坞同 §3.4，但左下角**没有**项目标签，也没有截图按钮和时间锚点。
  回答进行中时，发送键换成停止键（`chat-stop-btn`）。testid `workspace-chat-textarea` / `chat-send-btn` 保留。
- 恢复失败提示 `chat-restoration-error`、`chat-reload-btn`，错误提示 `chat-error-alert`：按 §2.2 的样式换皮。
- 输入框禁用、placeholder 的逻辑保持不变，只是「没有项目」时的文案改成：
  「这段对话没有归入项目，只能查看」。

### 3.7 右栏 · 来源列表（画板 `WProject` / `WConversation` / `WSearch` 的右栏）

- 头部：小标签 `SOURCES` + mono 数量（`context-rail-title` / `context-rail-count`）+ 折叠按钮；
  下一行是项目名（sans 12.5px、`text-fg-muted`）+ 刷新按钮。
- 导入任务面板（`ProjectImportJobPanel`）换皮：浅铜底、2px 进度条、「取消」是纯文字按钮。
- 来源行（`source-item-{id}`）：
  - 左边 6px 状态点：可检索 = 实心 `ok`；建立中 = 铜色半填充；未建立 = 空心、`fg-subtle`；
    失败 = 实心 `danger`；缺字幕 = 空心 `warn`
  - 标题：sans 13px，两行截断
  - 下一行：mono 时长 · 状态文字（颜色同状态点）· 操作按钮（「重试」「获取字幕并建立」，铜色纯文字）
  - 选中态：`cue-bg` 底 + `cue-border` 描边（和侧边栏正在播放的那行字幕同一个样式）
  - **新增**：最近一次回答引用了这个来源时，右侧显示 mono 铜色「✦N」，
    N = `activeReferences` 里 `sourceId === source.id` 的条数，`title="最近一次回答引用了这里 N 处"`
  - `open-source-{id}`、`remove-source-{id}`、`source-url-link`、`source-status-dot-{id}` 保留
- 底部：虚线「＋ 导入来源」（`rail-import-source-btn`）+ 状态图例。
  `rail-import-source-btn` **现在没有点击处理，这一轮也不加**，保持原样。
- 状态文字的中文、`SourceKnowledgeStatusView` 的逻辑不动，只换皮。

### 3.8 右栏 · 读一个来源（画板 `WReading`）

**正文区**：头部和会话页（§3.5）完全一样，包括重命名、导出、删除和只读的范围行。
标注稿里的「切换会话 ▾」**不做**。想换会话，就在左栏点另一段会话，再从右栏打开来源；
`readingConversationId` 本来就会记住最后打开的那段会话。项目下还没有会话时，沿用现有的
`reading-start-chat-btn` 空态，换皮即可。

**右栏**是改动最大的一块。`ContextRail` 的「View B」重写，逻辑尽量复用现有的 `citedRanges` / `activeHitIndex` / `handleHitNav` / `cueRefs`。

1. **头部**：「‹ 来源列表」（`return-to-sources-btn`）+ 折叠按钮；衬线 16.5px 来源标题 + 「在原站打开」图标
   （`detail-open-in-site`，保留）；元信息行（`source-detail-meta`）是状态点 + 状态文字 + mono「时长 · N 行」。
   **删除** `source-detail-menu-btn`（那个点了没反应的 ⋯）。
2. **原文 / 译文 / 双语**（新增，和侧边栏一致）：
   - 在 `ContextRail` 里调用 `useTranslation(readingVideo, cues, { targetLang: 'zh-CN' })`。
     `readingVideo: VideoInfo` 用 `activeSource.video` 拼出来：
     `{ tid, vid, url: activeSource.url ?? '', title: activeSource.title, durationMs: totalDurationMs }`，
     没有 video 或没有 cues 时传 `null`。
   - 标签的外观和行为照抄侧边栏 `App.tsx` 里字幕面板那组 tab（`originalTab` / `translatedTab` / `bilingualTab`）：
     - 还没翻译时，下面是半透明铜线
     - 按下后原地变成「译文 310/2418 ×」，下面出现 2px 进度条，× 可以取消
     - 译完自动切到按下的那个视图

     **不要把侧边栏的 JSX 复制过来改**，把它的状态机调用方式当作参考，在工作区写自己的 `TranscriptViewTabs.tsx`。
   - 译文和视图选择按视频存储，和侧边栏共用：侧边栏翻过的视频，这里直接能看到译文。
   - 双语时，每行下面加一行中文（衬线 13px、`#8f8578`；被引用的行用 `#c9bba6`）。
     行对齐用 hook 返回的 `alignments`。
3. **搜索框**：外观同侧边栏的字幕搜索框（✦ 字形 + 衬线输入框），`transcript-search-input` / `-clear-btn` 保留。
4. **引用导航条**（`hit-navigation-bar`）：浅铜底，文字「最近一次回答引用了这里 N 段」，右边 ‹ `x / N` ›
   （`hit-nav-prev-btn` / `hit-nav-count` / `hit-nav-next-btn`）。
5. **逐字稿**：
   - 列出**全部** cue，时间码固定在左边 52px 宽的一栏，右侧留出 28px 给刻度条。
   - 被引用的 cue：`accent-soft` 底 + 半透明铜框，时间码前加「✦」；
     **当前这一处引用**的框和底色都更重（数值见画板里的 `rowStyle`）。
   - **删除「中间 N 行未被引用」的分隔**（`transcript-gap-*`）。切换当前引用就是滚动定位（现有的 `scrollIntoView` 逻辑）。
   - 每行仍是 `<a>`，点击从该时间点打开视频（现有的 `getCueUrl`）。`reading-transcript-cue-{idx}` 保留。
6. **刻度条**（`hit-scale-rail`）：替换现在那条 9px 的装饰条。
   - 容器宽 24px，贴右边；轨道宽 8px、`right: 8px`、`rgba(196,154,108,.07)`、4px 圆角。
   - 每处引用一个标记，是**真的 `<button>`**：
     - `aria-label="第 N 处引用 · 时间码"`，点击调用 `handleHitNav(i)`
     - 可点区域宽 24px，高度向上下各延伸 2% 的轨道高度，但不越过和相邻标记的中点，保证相邻标记的可点区域不重叠
   - 标记外观：8×8、`right: 8px`，当前这一处用实心铜色，其他的用 `rgba(196,154,108,.4)`。
   - **悬停动效「书签」**（已定稿）：标记向左拉成 26×10，左端出现燕尾缺口，带一点回弹：
     ```
     默认   width: 8px;  height: 8px;  clip-path: polygon(0 50%, 0 0, 100% 0, 100% 100%, 0 100%);
     悬停   width: 26px; height: 10px; clip-path: polygon(6px 50%, 0 0, 100% 0, 100% 100%, 0 100%);
     transition: width/height/top/clip-path .24s cubic-bezier(.34,1.56,.64,1), background-color .15s ease;
     ```
     悬停时标记变成实心铜色，左边出现 mono 小标签「✦ 2:14:30 · 点击跳转」（当前这一处显示「· 当前」），
     标签从右侧滑入（translateX 8px → 0，.2s）。
     `@media (prefers-reduced-motion: reduce)` 下关掉滑入动画。
   - 标记位置 = `range.fromMs / totalDurationMs`，`hit-scale-marker-{idx}` 保留。
7. **对话区的印记卡**：阅读页的 `WorkspaceConversationChat` 给 `ChatMessageBubble` 传
   `currentVideo={readingVideo}`、`currentCues={cues}`，这样引用了**当前阅读来源**的回答会渲染印记卡。
   原句切片、翻译都由 `ChatMessageBubble` 自己处理，不在工作区重写。
   引用其他来源的，保持胶囊样式。

### 3.9 搜索结果（画板 `WSearch`）

- 搜索进行时，搜索框描边变亮，框里的查询词后面带一个清除按钮。
- 头部：小标签 `SEARCH` + 衬线 24px「「查询词」」+ mono「N 条结果」+「关闭搜索 ×」。
- 分组标题：sans 13px 600 + mono 数量。空组显示灰字「没有名字或描述匹配的项目」这类说明，不要把整组隐藏。
- 项目 / 来源 / 会话行：无边框列表行，项目标签用浅铜底小标签（`ProjectChips` 换皮）。
- 知识命中：来源名（sans 12.5px、muted）+ 项目标签 + 右侧铜色胶囊「✦ 2:08:15 – 2:08:49 ↗」；
  下面是正文片段：衬线斜体 14px 的英文，**查询词高亮**（`#e8c79c` + 铜色下划线）。
  高亮在前端做：不区分大小写，查询词先做正则转义，空查询不高亮。
- 所有 `ws-*` / `workspace-search-*` testid 保留。

### 3.10 其他组件换皮

`ConfirmAction.tsx`、`SourceKnowledge.tsx`（`ProjectKnowledgeSummaryLine`、`SourceKnowledgeStatusView`）、
`ProjectImportJobPanel.tsx`、`WorkspaceSearchResults.tsx`、`Home.tsx` 里的 `BADGE_CLASS`：
颜色全部改成令牌加 §2.2 的三个状态色。**只换皮，逻辑和文案不动。**

---

## 4. 测试

工作区有大约 5500 行测试，靠 testid 和文案定位元素。原则：

1. **testid 默认不变**，§3 里写了「保留」的都不许改名。
2. §3 里明确删掉的元素，它们的测试**删掉或改写**。每一处都要在交付报告里列出来（文件:行号 → 改了什么、为什么）。
   不允许为了让测试通过而跳过测试、加 `.skip`，或者放宽断言。
3. 需要新增的测试：
   - `main.tsx` 渲染后根节点有 `data-skin="exlibris"` 和 `dark`；工作区里不再渲染 `ThemeToggle`
   - 左栏：不属于任何项目的会话出现在「最近」里；「未分类」和旧的「最近 8 条」都不存在
   - 首页：`route.type === 'home'` 时不渲染 `context-rail`
   - 项目 ⋯ 菜单：能打开、Esc 能关；「重命名」打开 `edit-project-form`；「删除项目…」走 `ConfirmAction`
   - 会话页：有项目时范围行是只读的，没有任何增删按钮；没有项目时显示「只能查看」的文案，输入框禁用；
     `chat-scope-prompt` 不存在
   - 右栏：来源行按 `activeReferences` 显示正确的「✦N」
   - 阅读页：刻度条标记是 `<button>`，点击后 `hit-nav-count` 变化；`transcript-gap-*` 不存在；
     `source-detail-menu-btn` 不存在；原文 / 译文 / 双语切换能调用到 `useTranslation`（mock 这个 hook 即可）
   - 搜索：知识片段里的查询词被包进高亮元素；正则特殊字符（比如 `a.b(`）不会报错
4. **每个 commit 单独 checkout 出来都必须通过** `npm run compile` 和 `npm test`。

---

## 5. 验收命令

```bash
npm run compile && npm test && npm run build

# 工作区不再有 Tailwind 内置色阶和 dark: 变体（测试文件除外）
grep -rnE "\b(neutral|blue|purple|emerald|amber|red)-[0-9]{2,3}\b|dark:" src/entrypoints/workspace --include=*.tsx | grep -v "\.test\." ; echo "应为空"

# 没有 useTheme / ThemeToggle
grep -rn "useTheme\|ThemeToggle" src/entrypoints/workspace | grep -v "\.test\." ; echo "应为空"

# 死代码已删
grep -rn "onToggleProjectScope\|scopeActionError\|chat-scope-prompt\|RECENT_OPEN_STORAGE_KEY\|transcript-gap-\|source-detail-menu-btn" src/entrypoints/workspace | grep -v "\.test\." ; echo "应为空"

# 边界：这一轮只动这些路径
git diff --name-only fe022c6..HEAD | grep -vE "^(src/entrypoints/workspace/|src/assets/tailwind.css|tailwind.config.js|docs/)" ; echo "应为空"
```

浏览器手测（交付时写明做了哪些、结果如何；**没做的写「未执行」**）：
首页 → 项目 → 会话 → 从右栏点开一个来源 → 刻度条悬停 / 点击 → 译文 / 双语 → 搜索 → 关闭搜索 → 左栏折叠。
