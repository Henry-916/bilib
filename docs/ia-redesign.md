# vSub Agent 信息架构与 UI 重构方案

> Status: Implemented（经 `docs/ia-refactor-plan.md` 分 5 阶段落地，2026-09-19 完成）
> Last updated: 2026-09-19
> Scope: Sidepanel / Workspace / Options 三个 surface 的信息架构与布局重构
> Relationship: 本文是 `product-spec.md` 第 13 节 Open Question #2（Workspace 导航结构）
> 与 #5（Conversation 在两处如何共享）的产品层答案，不改变 `architecture.md` 的数据模型。

---

## 1. 问题诊断

当前三个 surface 的结构性问题，按严重度排序：

| # | 问题 | 位置 |
| --- | --- | --- |
| P1 | 「加入项目」（归属，写）与「知识范围」（作用域，读）是两个正交概念，却共用 FolderIcon + Drawer 形态，用户无法从界面区分 | `sidepanel/App.tsx` |
| P2 | Workspace 左栏把 Project 与 Conversation 平铺为兄弟列表，抹掉了 scope 的父子关系；会话列表混杂且无限增长 | `workspace/Workspace.tsx:632` |
| P3 | Source 是一等学习单位，却只是 ProjectDetail 里一个 section 的行，无独立视图 | `workspace/ProjectKnowledgeExplorer.tsx` |
| P4 | 全项目零路由，`navSelection` 纯内存 state，刷新即失忆，sidepanel 无法深链 | `workspace/Workspace.tsx:98` |
| P5 | 同一 Conversation 在两处能力不一致；`WorkspaceConversationChat` 是 `h-[520px]` 固定盒子嵌在滚动文档里 | `workspace/WorkspaceConversationChat.tsx:43` |
| P6 | Sidepanel 5 条常驻横带吃掉约 170px（小屏 ~25%），且项目 chips 重复出现两次 | `sidepanel/App.tsx:479-770` |
| P7 | 字幕相关设置散在 `sessions`（翻译语言、字号）与 `general`（首选语言）两个面板 | `options/Options.tsx:45` |

**根因**：现有 IA 按「存储对象」组织（左栏 = 数据库两张表），而非按「用户意图」组织。

---

## 2. 设计原则

### 2.1 两个正交轴必须分开表达

```text
归属轴（写）   Project ⊃ Source ⊃ Knowledge
作用域轴（读）  Conversation --scope--> {当前视频} ∪ {Project₁..Projectₙ}
```

**UI 规则**：归属动作永远挂在「视频 / 来源」身上；作用域永远显示为常驻的可勾选列表，不进 Drawer。

### 2.2 动作的空态复现规则

> 从常驻 UI 移除的动作，必须在它对应的空态 / 错误态里，以主内容区居中的 Primary Action 复现。
> 溢出菜单（`⋯`）只是给已经知道它存在的用户的快捷方式，**不承担发现性**。

适用范围：Sidepanel 字幕获取链路、Project 无来源、无 Project、会话草稿态。

### 2.3 中栏恒为 Chat

Workspace 主工作区永远是对话（对齐 NotebookLM 的 Inputs → Chat → Outputs 线性心智）。
管理信息以「空会话欢迎区」或右栏面板形式呈现，不新增页面层级。

---

## 3. 已拍板决策

| # | 决策 | 关键约束 |
| --- | --- | --- |
| D1 | Workspace 采用 Chat-first 三栏 | 中栏恒为 Chat；右栏 Sources 勾选即 scope |
| D2 | 无字幕时默认落「字幕」tab 展示空态 Primary Action | 自动抓取成功后恢复上次 tab（Tab Sticky Memory）；「对话」tab 无字幕时用顶部 Alert Bar，不阻断 |
| D3 | 会话归属：每个关联 Project 下都出现 + 根部「全部会话」总览 | 物理上单一记录，统一路由 `#/c/{id}`；树中为多对多投影透视 |
| D4 | 右栏勾选**严格保持 Project 级** | **禁止修改 `Conversation.projectIds` 数据结构**；不侵入 `background.ts` 检索过滤、权限上下文与 IndexedDB |
| D5 | Options 保持独立页，仅重组分类 | 9 项 → 3 组 10 项 |
| D6 | Workspace 首页为「继续学习 + 项目网格」混合仪表盘 | — |

---

## 4. Sidepanel

### 4.1 布局（5 条带 → 3 条带）

```text
┌────────────────────────────────────┐
│ ⟨视频标题⟩              ⊕² ⧉ ⋯    │  ① 视频行（归属轴 + 全局出口）
├────────────────────────────────────┤
│ 范围: [当前视频][Vue3 ×][+]  ⊕ ⟳  │  ② 范围行（作用域轴 + 会话动作）
├────────────────────────────────────┤
│ [ 对话 ]  [ 字幕 ]                 │
├────────────────────────────────────┤
│                                    │
│      内容区 / 空态 Primary Action   │
│                                    │
├────────────────────────────────────┤
│ [输入框                      发送] │
└────────────────────────────────────┘
```

**两行的语义严格对齐（承载 P1）**：

| 行 | 语义 | 承载动作 |
| --- | --- | --- |
| ① 视频行 | **关于这个视频 + 应用出口** | `⊕` 加入项目（角标 = 已加入数）· `⧉` 打开工作区 · `⋯` 溢出：重新抓取 / 语音识别 / 主题 / 设置 |
| ② 范围行 | **关于这段对话** | `[chips]` scope 增删 · `⊕` 新会话 · `⟳` 历史会话 |

判定规则：**一个动作作用于「视频或应用」就归第 ① 行，作用于「当前这段对话」就归第 ② 行。**
`⚙ 设置` 从第 ① 行常驻降级进 `⋯`（低频，且 Workspace 顶栏与 `⋯` 双入口已足够）；
「导出会话」归第 ② 行，但为控制宽度收进历史会话面板内，不占常驻位。

变更点：

- 删除独立的「所属项目」chips 行（`App.tsx:520`），信息合并进 ⊕ 角标，详情在 ⊕ 面板内。
- 删除常驻的字幕状态 + 操作行（`App.tsx:557`）；行数 / 语言移入「字幕」tab 内部头部。
- 原第 ⑤ 条会话工具栏（`App.tsx:729`）整体并入第 ② 行。

### 4.2 字幕获取状态矩阵（D2）

现有 `FAILURE_MESSAGE`（`App.tsx:847`）从一张**文案表**升级为一张**恢复路径表**：
`failure → { message, primaryAction, secondaryAction }`。

| 状态 | 主内容区 | Primary Action | Secondary |
| --- | --- | --- | --- |
| 无视频 | 居中空态 | 打开工作区 | 列出支持的站点 |
| 有视频 · 未抓取 | 居中空态 | **抓取字幕** | 语音识别（若已启用） |
| 抓取中 | 居中 loading | — | 取消 |
| `no-subtitles` | 居中空态 | **语音识别**（未启用则「去设置开启语音识别」） | 重试抓取 |
| `login-required` | 居中空态 | **去登录 B 站**（新标签打开） | 重试抓取 |
| `unsupported-site` | 居中空态 | **添加此站点**（深链 options#sites） | — |
| `network-error` | 居中空态 | **重试抓取** | 提示查看 SW 控制台 |
| 有字幕 | 正常内容 | — | 「重新抓取」进 `⋯` |

### 4.3 Tab Sticky Memory（D2）

- 持久化键：`chrome.storage.local` 下独立的 UI state 键（如 `ui.sidepanel.lastTab`）。
  **不并入 `Settings`**（`core/messaging.ts:615`），避免污染设置 schema 与 Options 面板。
- 判定顺序：
  1. 无字幕且未抓取 → 强制落「字幕」tab（空态引导优先）。
  2. `autoFetchOnLoad` 开启且抓取成功 → 恢复 `ui.sidepanel.lastTab`。
  3. 其余情况 → 恢复 `ui.sidepanel.lastTab`，缺省为「对话」。
- 「对话」tab 下无字幕：顶部轻量 Alert Bar + 行内「抓取字幕」按钮，**不阻断输入**
  （chat 不强依赖 transcript，仅降级）。

---

## 5. Workspace

### 5.1 布局

```text
┌─ 顶栏   vSub 工作区        ⌘K 搜索              🌓  ⚙ ───────────┐
├───────────┬──────────────────────────────┬────────────────────┤
│ 导航 240  │  主工作区 flex-1 min-h-0     │ 上下文栏 320 可折叠 │
│           │                              │                    │
│ ⌂ 首页     │  会话标题                     │ ▸ 导入中 2/5 ▓▓▓░░ │
│ ⌕ 搜索     │  [Vue3][Rust] ← Context Pills │ ☑ Vue3            │
│ ───────── │  ┌──────────────────────┐   │   ├ P1 课程介绍 ●   │
│ 项目       │  │                      │   │   ├ P2 Vue 基础 ●   │
│  ▾ Vue3   │  │   Chat 消息流         │   │   └ P3 ref…    ◌   │
│    ├ 会话1 │  │   (来源 / 时间戳引用)  │   │ ☐ Rust            │
│    └ 会话2 │  │                      │   │ ─────────────────  │
│    + 新会话│  └──────────────────────┘   │ + 导入来源          │
│  ▸ Rust   │  [ 输入框            发送 ]  │ ⚙ 项目设置          │
│    └ 会话2 │                              │                    │
│ ───────── │  ↑ 会话2 在两个 Project 下     │ ●=已索引 ◌=未就绪   │
│ 全部会话   │    都出现，同一条记录          │                    │
└───────────┴──────────────────────────────┴────────────────────┘
```

### 5.2 落地规则

1. **中栏恒为 Chat**：`flex-1 min-h-0`，消息区自滚、输入框贴底。修掉
   `WorkspaceConversationChat.tsx:43` 的 `h-[520px]` 嵌在滚动文档里的布局缺陷。
2. **右栏 = scope 控件**：`ConversationProjectScopeDrawer`（594 行）整体删除，
   sidepanel 与 workspace 两处引用一并清理。
3. **右栏结构（D4 约束）**：勾选框**只出现在 Project 层级**，其下展开陈列该 Project 的
   Sources 列表与就绪状态（`●` 已索引 / `◌` 未就绪）。Source 行**无勾选框**，
   点击触发中栏 Reading 模式。这样 UI 粒度与 `Conversation.projectIds: string[]` 严格一致。
4. **点 Project（非会话）→ 中栏进入该 Project 的新会话草稿态**，草稿态消息区居中展示
   Project 概览卡（来源数 / 知识就绪状态 / 最近会话）+ Primary Action。
   「中栏恒为 Chat」不破，`ProjectDetail` 的管理信息不丢。
5. **Reading 模式**：点右栏 Source → 中栏左右劈开为 `[字幕 / 知识块阅读区 | Chat]`。
   给 Source 一等位置（P3），且不新增页面层级。
6. **Context Pills**：中栏标题下方显示当前会话关联的全部 Project，与右栏勾选双向同步（D3）。
7. **Reading 模式内部用 Tab 切换**：`[逐字稿] / [知识切片]` 两个 tab，**不做上下并置** ——
   避免两个长列表在同一列内嵌套滚动、抢夺滚轮焦点。
8. **「全部会话」是总览，不是兜底分区**：**不做任何过滤，显示全部会话**。按自然时间分组
   `今天 / 昨天 / 7 天内 / 更早`，组内按 `updatedAt` 倒序，分组标题 sticky。

   > **修订（2026-09-19，Phase 3 验收）**：初版写的是「兜底，装无项目 / 跨项目会话」，
   > 实现据此过滤了 `projectIds.length !== 1`。该设计有两个问题：标签叫「全部会话」
   > 却只显示子集，属于标签说谎；用户在「想不起这段对话归在哪个项目」时失去了可靠的
   > 检索入口，而这恰恰是根部列表最该承担的职责。
   > 单 Project 会话同时出现在其 Project 节点与此处，与 D3 的投影语义本就一致，不矛盾。

### 5.2.1 响应式与栏位收敛

三栏在窄视口下会挤爆（Reading 模式实际是 4 列：导航 + 阅读 + Chat + 右栏），故：

| 触发条件 | 行为 |
| --- | --- |
| 进入 Reading 模式 | 右栏**自动折叠**为 Icon Rail，释放中栏宽度 |
| 视口 `< 1280px` | 右栏自动折叠为 Icon Rail |
| 视口 `< 1024px` | 左侧导航栏一并折叠为 Icon Rail，仅保留中栏 |

**右栏折叠态 = 48px Icon Rail**：竖排图标 —— 来源数角标、导入任务进行中指示、项目设置入口。
点任意图标即展开回 320px。折叠为**自动行为但可被用户覆盖**：用户手动展开后，
在当前视口尺寸下不再自动折叠（记忆存于 `ui.workspace.rightRail`，与 §4.3 同一 UI state 命名空间）。

折叠态下 scope 的可见性由中栏的 **Context Pills 承担**（§5.2 规则 6）—— 这正是 Context Pills
存在的第二个理由：右栏不可见时，它是 scope 的唯一表达。

### 5.3 现有组件去向

| 组件 | 新位置 |
| --- | --- |
| `ProjectDetail` | 拆解：概览 → 中栏草稿态欢迎区；来源列表 → 右栏；重命名 / 删除 → 右栏「⚙ 项目设置」 |
| `ConversationDetail` | 拆解：Chat → 中栏；重命名 / 删除 / 导出 → 中栏标题行 `⋯` |
| `ProjectImportJobPanel` | 右栏顶部进度条（可展开详情） |
| `ProjectKnowledgeExplorer` / `SourceKnowledge` | Reading 模式左半 |
| `ConversationProjectScopeDrawer` | **删除**，由右栏勾选取代 |
| `EmptyDetailPlaceholder` | 由首页（§5.5）取代 |

### 5.4 Streaming 期间的 scope 变更约束（关键）

`background.ts:2598` 的 `revokeTurnsForNarrowedScope` 在 scope **缩小**时会撤销正在进行的
durable turn（发送一条 terminal stop notice 且不持久化）。这是防止已授权知识泄露的正确设计。

但交互从「Drawer 显式保存」变为「checkbox 单击即生效」后，用户会在回答流式输出到一半时
意外掐断它。同段代码注释已给出解法：
`Additions and metadata-only edits contain no removals and match nothing`。

**规则**：`chat.streaming` 期间，右栏 checkbox **只允许勾上**（扩大 scope，后端不 revoke）；
**取消勾选置灰**，tooltip 说明「回答生成中，无法移除知识范围」。零后端改动，语义与后端完全对齐。

### 5.5 首页（D6）

```text
┌─────────────────────────────────────────────┐
│  [+ 新建项目]  [⬇ 导入当前标签页]            │  快捷入口
├─────────────────────────────────────────────┤
│  继续学习                                    │
│  ┌────────┐ ┌────────┐ ┌────────┐          │  3-4 张最近活跃
│  │会话/来源│ │会话/来源│ │会话/来源│          │  会话或来源卡片
│  └────────┘ └────────┘ └────────┘          │
├─────────────────────────────────────────────┤
│  我的项目                                    │
│  ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐      │  项目卡片网格
│  │ Vue3 │ │ Rust │ │  …   │ │  +   │      │  （名称 / 来源数 / 就绪状态）
│  └──────┘ └──────┘ └──────┘ └──────┘      │
└─────────────────────────────────────────────┘
```

「导入当前标签页」查询当前活动标签页，若为受支持的视频页则走 Source 导入流程，
否则置灰并提示。

**「继续学习」召回策略**：取会话与来源的并集，按 `updatedAt` 倒序，**固定取前 4 张**。
卡片区分类型（会话卡显示标题 + Context Pills；来源卡显示视频标题 + 所属 Project + 就绪状态），
点击分别路由至 `#/c/{id}` 与 `#/p/{pid}/s/{sid}`。不足 4 张时收缩而非占位补齐；
一张都没有时整段隐藏，只保留快捷入口与项目网格。

### 5.6 路由

当前全项目零 hash 路由（已核验），刷新即失忆。新增：

```text
#/                      首页
#/p/{id}                Project 草稿态
#/p/{id}/s/{sourceId}   Reading 模式
#/c/{id}                Conversation（多 Project 会话唯一入口，D3）
#/search?q=             搜索结果
```

这是深链、刷新恢复、以及 sidepanel `⧉` 跳转到「工作区里的这个视频」的前置依赖。

**实现约束：轻量自定义 Hook，不引入路由库。**
`src/ui/useHashRoute.ts` —— 监听 `hashchange` + 初次解析，导出 `{ route, navigate(to, { replace }) }`，
路由解析为一个 discriminated union（与现有 `NavSelection`（`Workspace.tsx:37`）同构，便于平移）。
理由：只有 5 条静态路由、无嵌套布局、无守卫需求，react-router 的体积与心智成本不成比例；
且 MV3 扩展页面对 bundle 体积敏感。

**Sidepanel `⧉` 的跳转语义 —— 聚焦而非新开**：

```text
chrome.tabs.query({ url: chrome.runtime.getURL('workspace.html') + '*' })
  ├─ 命中 → chrome.tabs.update(id, { active: true, url: <带新 hash 的 URL> })
  │         + chrome.windows.update(windowId, { focused: true })
  └─ 未命中 → chrome.tabs.create({ url: workspace.html#<target> })
```

取代现有的无条件 `chrome.tabs.create`（`App.tsx:503`）。多个命中时取第一个。
同 hash 命中时仍需 `tabs.update` 以触发窗口聚焦，但应跳过 URL 赋值避免页面重载。

---

## 6. Options 重组（D5）

保持独立页，9 项 → 3 组 10 项：

```text
模型与能力          字幕与知识            应用
├ 模型提供商         ├ 允许的网站          ├ 快捷提示词
├ 语音识别           ├ 字幕与翻译 ★        ├ 会话与导出 ★
└ MCP 工具          └ 知识库检索          ├ 外观
                                        └ 本地数据
```

★ 两处实质改动：

- **字幕与翻译**：合并现散落于 `sessions`（翻译目标语言、字幕字号）与 `general`
  （首选字幕语言）的三项设置 —— 它们本就是同一件事（P7）。
- **会话与导出**：原 `sessions` 拆分后仅保留「保存历史」开关 + 默认导出格式 + 时间戳设置。
  原标签「会话与字幕及导出」本身即是 IA 失败的证据。

---

## 7. 前端工程约定

### 7.1 测试契约（硬约束）

生产代码中现有 **147 处 `data-testid`，分布在 14 个文件**，被 20+ 个 Vitest 用例依赖。
组件拆解是本次重构最大的回归风险来源。

规则：

- **`data-testid` 是契约，不是实现细节。** 组件被拆解 / 移动 / 改名时，testid **原样跟随其语义宿主**。
  例：`create-project-conversation-btn` 从 `ProjectDetail` 迁到中栏草稿态时保留原值。
- **只允许新增，不允许静默删除。** 确需废弃某个 testid（如 `ConversationProjectScopeDrawer`
  随组件整体删除）时，必须在同一次提交中删除对应用例，并在 PR 描述中列明。
- **每一步实施结束时 `npm test` 必须全绿**，不接受「后续统一修测试」。
- 拆解前先 `grep` 目标组件的 testid 清单作为 checklist；拆解后逐项核对归属。

受影响最重的三个文件（testid 数量）：`Workspace.tsx`(30) · `WorkspaceSearchResults.tsx`(17) ·
`ProjectSelectDrawer.tsx`(15)。

### 7.2 原子组件沉淀

`src/ui/` 目前只有 `useTheme`。本次新建 `src/ui/components/`，杜绝样式硬编码。

首批沉淀（按出现频次排序）：

| 组件 | 用途 | 当前散落位置 |
| --- | --- | --- |
| `ContextPill` | scope chip、所属项目 chip、Context Pills | `App.tsx` ×2 处、`Workspace.tsx` |
| `EmptyStateCard` | §4.2 状态矩阵全部 8 态、Project 无来源、无 Project、会话草稿态 | 6+ 处各写各的 |
| `IconButton` | 顶栏 / 工具栏图标按钮 | `App.tsx`、`Workspace.tsx`、`Options.tsx` |
| `StatusDot` | `●` 已索引 / `◌` 未就绪 | `SourceKnowledge.tsx` |
| `SectionHeader` | 带计数角标与操作区的分区标题 | `Workspace.tsx` ×2 |
| `OverflowMenu` | `⋯` 溢出菜单 | 新增 |

约定：

- 组件只接受**语义 props**（`variant`、`tone`、`size`），不接受 `className` 覆写内部结构；
  容器级布局类（`flex-1`、`mt-2`）仍由调用方传入。
- 明暗色一律在组件内部用 `dark:` 成对定义，调用方不感知主题。
- 每个组件与其 `.test.tsx` 同批提交；`EmptyStateCard` 的测试需覆盖「有/无 secondary action」两态。
- 现有 `src/entrypoints/shared/`（仅 `ChatMessageBubble`）保留原位不动 —— 它是**跨 entrypoint 的业务组件**，
  与 `src/ui/components/` 的**无业务语义原子组件**分工不同，不合并。

---

## 8. 实施顺序

```text
0a. src/ui/components/ 原子组件首批           ← 被 1/2/5/6 复用，先行沉淀
0b. useHashRoute + 导航 state 外提            ← 一切深链 / 刷新恢复的前提
0c. Sidepanel ⧉ 的「聚焦已有标签页」逻辑       ← 依赖 0b
1.  Sidepanel 两行顶栏 + 状态矩阵 + Tab Sticky  ← 依赖 0a；可与 2 并行，收益最快
2.  Workspace 三栏骨架 + chat flex 布局修复    ← 依赖 0a、0b
3.  右栏 Project 级勾选取代 scope drawer       ← 依赖 2；含 §5.4 streaming 约束
4.  会话归属 Project 的投影导航树 + 时间分组    ← 依赖 0b
5.  Reading 模式（Tab 切换）+ §5.2.1 响应式     ← 依赖 2、3
6.  首页仪表盘                                ← 依赖 0a、0b
7.  Options 重组                             ← 完全独立，随时可插
```

每一步的完成定义：`npm run compile` 通过 + `npm test` 全绿 + §7.1 的 testid checklist 核对完毕。

---

## 9. 明确的非目标

本次重构严格守住以下边界，**不得侵入**：

- `Conversation.projectIds: string[]` 的数据结构（D4）。
- `background.ts` 的检索过滤、scope 权限上下文、durable turn 撤销逻辑。
- IndexedDB schema 与迁移。
- `core/retrieval/`、`llm/` 的检索与 agent 逻辑。
- 字幕抓取链路（`capture/`）、ASR、MCP、翻译的既有行为。

本次重构是**纯表现层与导航层**的改动；所有 scope 变更仍通过既有的
`setProjectIds` / `UPDATE_CONVERSATION` 路径下发。

---

## 10. 细节定稿

v1 的 4 个遗留点已全部定稿，规则写入对应章节，此处仅作索引：

| # | 议题 | 定稿 | 详见 |
| --- | --- | --- | --- |
| F1 | 「全部会话」范围、排序与分组 | **不过滤，显示全部**；自然时间分组（今天 / 昨天 / 7 天内 / 更早），组内 `updatedAt` 倒序，分组标题 sticky | §5.2 规则 8 |
| F2 | Reading 模式布局 | Tab 切换 `[逐字稿] / [知识切片]`，不做上下并置 —— 避免双层长列表滚动冲突 | §5.2 规则 7 |
| F3 | 右栏折叠态 | 收敛为 48px Icon Rail；`< 1280px` 或进入 Reading 模式自动折叠；scope 由 Context Pills 承担可见性 | §5.2.1 |
| F4 | 首页「继续学习」召回 | 会话与来源并集，`updatedAt` 倒序取前 4；不足不补位，为空则整段隐藏 | §5.5 |

至此本文无遗留待定项，可进入编码。后续变更走文档修订而非口头决策。
