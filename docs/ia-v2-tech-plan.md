# vSub Agent IA v2 技术实施方案

> Status: **已全部实施并验收通过**（2026-09-20）
> Last updated: 2026-09-20
> 产品与设计依据: `docs/ia-v2.md`（定稿）· 设计稿 https://claude.ai/artifact/D7FypzuWJ7SyoNqx9qh7Kq
>
> 实际执行方式：Phase 1 单独落地（`d1f6226`，分支 `refactor/ia-v2-phase1`），
> Phase 2–5 一次性落地（分支 `refactor/ia-v2-rest`，六个 commit）。
> 下文的阶段划分现在读作**工作分组与验收清单**，不再是交付节奏。
> 实施结果与遗留见 **附录 E**。

---

## 0. 全局约束

以下约束在每个阶段都生效，违反即回退。

### 0.1 不得侵入

- `Conversation.projectIds: string[]` 数据结构。多项目会话是**藏入口，不是功能下线**：
  已有多项目会话必须继续正常工作，右栏仍按项目分组显示其来源
- `background.ts` 的检索过滤、scope 权限上下文、durable turn 撤销逻辑
- IndexedDB schema 与迁移（`src/core/migrations/`）
- `src/core/retrieval/` 的检索算法
- `src/capture/`、`src/asr/`、`src/mcp/` 的既有行为
- Options 页（v1 已重组）

### 0.2 引用信任模型（Phase 4 的硬约束）

`src/llm/agent.ts:219` 的设计必须保持：**`MessageReference` 只能由工具背后的仓储产出，
模型永远不能合成引用**。Phase 4 引入的行内标记只提供**位置**，不提供身份：

- 模型写 `[[cite:<chunk_id>]]`
- 渲染时用 `<chunk_id>` 去匹配**本条消息已有的可信引用集**
- 匹配不上的标记**静默丢弃**（不渲染、不报错、不透传）
- 可信引用集本身仍完全由 `onTrustedReferences` 通道提供

### 0.3 testid 契约

- `data-testid` 是契约，不是实现细节。组件被拆解 / 移动 / 改名时，testid
  **原样跟随其语义宿主**
- **只允许新增，不允许静默删除**。确需废弃某个 testid 时，必须在**同一次提交**中删除
  对应用例，并在提交说明里逐条列明
- 每阶段开工前先 `grep` 目标文件的 testid 清单作为 checklist，收工后逐项核对

### 0.4 每阶段完成定义

三项全绿才算完成，缺一不可：

```bash
npm run compile     # tsc --noEmit
npm test            # vitest run，必须全绿
npm run build       # wxt build
```

不接受"后续统一修测试"。不接受 `test.skip` / `test.only` / 占位断言。
新增行为必须有新增测试覆盖。

### 0.5 配色

`docs/ia-v2.md` §6.1 的待定项在此**裁定为：沿用现有 Tailwind 调色板**。
设计稿的 ivory/clay 只表达层级关系，不表达色值。映射如下，全程照此执行：

| 设计稿 | 实现 |
| --- | --- |
| clay `#D97757` | `blue-600` / `dark:blue-400` |
| clay-dark `#A8451F` | `blue-700` / `dark:blue-300` |
| clay-tint `#FBEDE6` | `blue-50` / `dark:blue-950/40` |
| ivory `#FAF9F5` | `white` / `dark:neutral-900` |
| 父节点文字 `#141413` | `neutral-900` / `dark:neutral-100` |
| 子节点文字 `#5C5A54` | `neutral-500` / `dark:neutral-400` |
| 更次级 `#8A867C` | `neutral-400` / `dark:neutral-500` |
| 分隔线 `#E3DFD6` | `neutral-200` / `dark:neutral-800` |
| 辅助面底色 `#F7F5F0` | `neutral-50` / `dark:neutral-900/60` |
| 已索引 `#4B7A52` | `emerald-600` / `dark:emerald-400` |

不新增 `tailwind.config.js` 的自定义 theme。

---

## Phase 1 · 视觉层级令牌与左栏

**目标**：把 `docs/ia-v2.md` §6 的层级规则做成可复用的东西，并在左栏落地。
**风险**：低。纯表现层。

### 1.1 新增 `src/ui/components/TreeNode.tsx`

现有 `src/ui/components/` 已有 `ContextPill` / `EmptyStateCard` / `IconButton` /
`OverflowMenu` / `SectionHeader` / `StatusDot`。本阶段新增两个：

```ts
// TreeNode: 导航树的父节点与子节点，层级差别封装在组件内部
export interface TreeNodeProps {
  level: 'parent' | 'child';
  label: string;
  count?: number;              // 仅 parent 渲染角标；child 传入被忽略
  expanded?: boolean;          // parent：渲染 ▾ / ▸
  selected?: boolean;          // 仅 child 有选中底色
  icon?: React.ReactNode;
  onClick?: () => void;
  testId?: string;
  children?: React.ReactNode;  // parent 的子节点容器，自动加 2px 连接线与缩进
}
```

硬规则，写进组件内部，调用方无法绕过：

- `parent`：`text-sm font-bold text-neutral-900 dark:text-neutral-100`
- `child`：`text-xs font-normal text-neutral-500 dark:text-neutral-400`；
  `selected` 时 `font-semibold text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-950/40`
- 计数角标只在 `level === 'parent'` 且 `count != null` 时渲染
- 子节点容器：`ml-[19px] pl-[11px] border-l-2 border-neutral-200 dark:border-neutral-800`
- **不接受 `className` 覆写内部结构**；容器级布局类由调用方传（沿用 v1 §7.2 的约定）
- 明暗色一律在组件内部用 `dark:` 成对定义

### 1.2 新增 `src/ui/components/CollapsibleSection.tsx`

给左栏「最近」分区用：11px/700 + `tracking-wider` + `text-neutral-400` 的分区标题，
带 `▸ / ▾`，默认折叠状态由调用方控制。

### 1.3 改造左栏

`src/entrypoints/workspace/Workspace.tsx` 的 `nav-projects-section`（`:1206`）与
`nav-conversations-section`（`:1423`）：

1. 项目节点与其下会话改用 `TreeNode`，`level` 分别为 `parent` / `child`
2. **项目节点的计数角标数会话数**（该项目关联的会话条数），不是来源数
3. 每个展开的项目节点下固定一条 `＋ 新会话`；项目列表末尾一条 `＋ 新建项目`
4. **新增「最近」分区**（`CollapsibleSection`）：
   - 默认折叠，折叠状态持久化到 `chrome.storage.local` 的 `ui.workspace.recentOpen`
     （独立 UI state 键，**不并入 `Settings`**，沿用 v1 §4.3 的约定）
   - 展开后不分项目、按 `updatedAt` 倒序、**最多 8 条**
   - 复用现有会话列表的数据源，不新增消息类型
   - 新 testid：`nav-recent-section` / `nav-recent-toggle` / `nav-recent-conversation-{id}`
5. 左栏层级深度上限 2 层，不出现第三级缩进

`nav-conversations-section` 这个 testid 的语义宿主发生了变化（原来是根部会话列表，
现在会话挂在项目下）。按 §0.3：保留 testid 给「最近」分区之外的项目内会话容器，
或在同一提交中删除它并删掉对应用例、在提交说明里列明。**二选一，不允许悬空。**

### 1.4 验收

- 左栏父子节点在字号、字重、颜色、连接线、角标五个维度上都有差别
- 「最近」分区默认折叠；展开后至多 8 条，按时间倒序，不分项目
- 刷新页面后「最近」的折叠状态保持
- 现有导航、`nav-rail-collapsed`（`:1145`）窄宽行为不回归
- 三项检查全绿

---

## Phase 2 · 中栏

**目标**：消息流顶部对齐、知识范围行改纯展示、项目概览。
**风险**：中。触及中栏渲染与路由状态。

### 2.1 消息流顶部对齐

Workspace 与 Sidepanel 两处消息容器：`justify-content: flex-end` → `flex-start`
（Tailwind：去掉 `justify-end`，加 `justify-start`）。输入框仍贴底。

行为要求：新回答向下追加并**自动滚到底**；短会话停在视野上方，不被吸在输入框上边缘。
若现有自动滚动依赖 `flex-end` 的视觉效果，改为显式滚动到底（`scrollTop = scrollHeight`
或 `scrollIntoView`），并保留"用户手动上滚后不强制拉回"的行为——若现在没有这个行为，
本阶段不新增，只保证不回归。

### 2.2 知识范围行改纯展示

Workspace 中栏标题行下方那一行（现由 `ContextRail` 的勾选或 Context Pills 承担）：

- 改为纯展示：`知识范围　{项目名}　整个项目的来源都在检索范围内`
- **移除 chip 上的 `×`**，**移除「＋ 添加项目」**
- 多项目会话仍要能显示全部已关联项目（并列多个 pill），只是不可编辑
- 不调用 `setProjectIds` / `UPDATE_CONVERSATION` 的 scope 修改路径

因为不再有 scope 缩小入口，v1 §5.4 的 streaming 期间禁用取消勾选的规则**失去触发条件**。
不要删除后端 `revokeTurnsForNarrowedScope`（§0.1），只删前端那段禁用/置灰逻辑与其 tooltip。

### 2.3 项目概览

路由 `#/p/{id}` 的中栏内容。三块，顺序固定：

1. **来源概况**：三张数字卡
   - `{N} 个来源`
   - `{M} 已索引，可检索`
   - `{K} 未就绪 · {第一条未就绪来源标题}` —— 带「重试」按钮，走现有重试路径
   - `K === 0` 时第三张卡显示为"全部就绪"的中性态，不显示重试
   - **不做时长卡**
2. **最近对话**：该项目下按 `updatedAt` 倒序取前 5 条，每条显示标题 + 首句摘要 +
   相对时间（复用 `workspace/formatDate.ts`），点击路由到 `#/c/{id}`
3. **底部输入框**：该屏唯一主按钮样式（`blue-600` 实心发送按钮），占位文案
   `问点什么，开始一段新会话…`

**关键行为：点项目本身不创建会话记录。** 只有在这个输入框发送第一句时才创建
Conversation 并落库，随后路由切到 `#/c/{新 id}` 并把这句话作为首条消息发出。
需要一次"草稿态提交"的流程：`create()` → `setProjectIds([projectId])` → 发送消息 →
`navigate('#/c/{id}', { replace: true })`。全程走既有消息协议，不新增消息类型。

`ProjectDetail` 的概览信息与 `EmptyDetailPlaceholder` 若仍有残留，在本阶段归并进项目概览。

新 testid：`project-overview-root` / `project-overview-stat-sources` /
`project-overview-stat-indexed` / `project-overview-stat-pending` /
`project-overview-retry-{sourceId}` / `project-overview-recent-{conversationId}` /
`project-overview-composer`。

### 2.4 验收

- 会话页消息从顶部开始排列，输入框贴底，新消息自动滚到底
- 知识范围行不可编辑，无 `×` 无 `＋`；多项目会话仍显示全部项目名
- 点左栏项目 → 中栏是项目概览，**IndexedDB 中不新增 Conversation 记录**（需一条测试断言）
- 在项目概览输入框发送第一句 → 创建会话、路由切到 `#/c/{id}`、该句作为首条消息
- 刷新 `#/p/{id}` 能恢复项目概览
- 三项检查全绿

---

## Phase 3 · 右栏

**目标**：来源详情钻入取代 Reading 模式；删知识切片 tab 与三条自动折叠规则；
加命中导航与命中刻度轨。
**风险**：中高。删除面积最大，testid 影响最集中。

### 3.1 删除

| 删什么 | 位置 |
| --- | --- |
| Reading 模式左右劈开布局 | `Workspace.tsx:1561` `reading-mode-root` 整块 |
| 「知识切片」tab 与 tab 控件 | `Workspace.tsx:1573-1600` 区域、`activeReadingTab` state（`:339`） |
| 三条自动折叠规则 + 记忆 | `Workspace.tsx:415-511`，含 `ui.workspace.rightRail` 读写与 `viewportWidth < 1280` 判断 |

`reading-tab-knowledge` / `reading-tabs` 等 testid 随之废弃 —— 按 §0.3 在同一提交中
删除对应用例并在提交说明列明。

`ProjectKnowledgeExplorer` / `SourceKnowledge` / `useProjectKnowledgeExplorer` 若在删除
知识切片视图后不再被引用，一并删除；仍被别处引用则保留原位不动。**先 grep 确认，不要猜。**

### 3.2 右栏两视图

`src/entrypoints/workspace/ContextRail.tsx` 承载，整体切换，不并置：

**视图 A · 来源列表**（默认）
- 标题行：`来源` + 计数角标 + `⚙ 项目设置` + 折叠按钮
- 导入进度条保留（`ProjectImportJobPanel`）
- 来源行：`StatusDot` + 标题 + 时长；未就绪显示「重试」
- **单项目会话不显示任何项目名，也不再有勾选框**——`context-rail-project-checkbox-{id}`
  随之废弃，按 §0.3 处理
- 多项目会话按项目分组，分组标题 `text-[11px] font-normal text-neutral-400`，
  **不加粗**
- 底部 `＋ 导入来源`

**视图 B · 来源详情**（路由 `#/p/{id}/s/{sourceId}`，中栏保持 Chat 不变）
- `← 返回来源列表`
- 标题 + `⧉ 在原站打开` + `⋯`；元信息行 `● 已索引　{时长}　{行数} 行`
  （**不显示切片数**，"切片"一词不出现在界面上）
- 「在逐字稿中搜索」输入框，占据原 tab 行的位置
- **命中导航条**：`本次回答引用了本来源 {n} 段　‹ {i} / {n} ›`，箭头在命中之间跳
- 逐字稿每行是 `<a>`，href 指向原视频对应时间点，点击新标签打开
- **右边缘 9px 命中刻度轨**：绝对定位，按片段 `fromMs / 总时长` 计算 `top`，
  高度按 `(toMs - fromMs) / 总时长` 计算，最小 6px
- 不连续命中之间插入分隔线 `中间 {n} 行未被引用`

### 3.3 高亮规则

底色 = **最近一次 assistant 消息引用了本来源的片段**，按 `sourceId` 过滤。

- 数据来源：当前会话最后一条 assistant 消息的 `references`，`filter(r => r.sourceId === 当前来源)`
- 按 `fromMs` 排序；相邻或重叠的片段合并为一个连续高亮块
- 本次回答没引用本来源时，**一处高亮都没有**
- **不存在播放态高亮**，这个视图不播放视频
- 现有 `MessageReference` 已带 `sourceId` / `fromMs` / `toMs`，**不需要新数据**，
  只需给右栏详情多一个"当前引用集"的 prop

### 3.4 折叠

仅手动，收为 48px 图标轨（来源数角标、导入进行中指示、项目设置）。点任意图标展开回 320px。
折叠状态可以留在组件内存态，**不持久化**（`ui.workspace.rightRail` 已删）。

### 3.5 验收

- 点右栏来源 → 右栏整体切详情，**中栏 Chat 宽度与内容不变**，同屏永远 ≤ 3 栏
- 界面上搜不到"切片"二字
- 视口从 1400px 缩到 1100px，右栏**不自动折叠**
- 进入来源详情，右栏**不自动折叠**
- 逐字稿每行可点击，跳原视频对应时间点
- 最近一次回答引用了本来源时，对应片段有底色，命中导航显示正确的 `n`；
  没引用时无任何高亮（各需一条测试）
- 多项目会话的右栏仍按项目分组列出全部已关联项目的来源
- 三项检查全绿

---

## Phase 4 · 行内引用

**目标**：引用标记挂在它支撑的句子末尾，一律带来源名。
**风险**：高。唯一触及 `src/llm/` 的阶段。**信任模型不得松动（§0.2）。**

### 4.1 协议：模型给位置

`src/llm/prompts.ts` 增加一条指令（与现有 `[mm:ss]` 那条并列，`:74` 附近）：

> 引用知识库内容时，在它支撑的那句话末尾写 `[[cite:<chunk_id>]]`，`chunk_id`
> 用 `search_knowledge` / `get_knowledge_chunk` 返回的原值。不要写别的形式，
> 不要编造 id，不要在括号里写标题或时间。

`tools.ts:394` 已经把 `chunk_id` 交给模型，**无需改动工具输出**。

### 4.2 渲染：仓储给身份

新增 `src/entrypoints/sidepanel/remarkCitation.ts`，与 `remarkTimestamp.ts` 同构：

- 匹配 `[[cite:<id>]]`，转成 `url: '#cite:<id>'` 的 link 节点，
  带 `data-vsub-citation="<id>"`
- 与 `remarkTimestamp` 一样，只做语法转换，不做信任判断

`MarkdownMessage.tsx` 的 link 渲染分支（`:22` 起）增加 `#cite:` 分支：

- 从 `#cite:(<id>)` 取出 id，用 `data-vsub-citation` 做二次校验（照 `:24-31` 现有做法）
- 拿 id 去 `references` 里找 `r.chunkId === id || r.id === 'knowledge:' + id`
- **找到**：渲染 `<CitationPill>`；**找不到**：渲染为普通文本或不渲染，**静默丢弃**
- `MarkdownMessage` 需要新增 `references?: MessageReference[]` prop，由
  `ChatMessageBubble` 传入（它已经持有 `entry.references`，`ChatMessageBubble.tsx:87`）

新增 `src/ui/components/CitationPill.tsx`：

- 形态：`inline-block`、`text-[10px]`、`align-[2px]`、`whitespace-nowrap`、
  `blue-50` 底 + `blue-700` 字 + 1px 边 + `rounded`
- **文案一律 `{短来源名} · {mm:ss}`**，不分单来源多来源
- 短来源名从 `reference.title` 推导：取可辨识前缀（如 `P3`）；**同一条消息内短名冲突时
  退到更长的可辨识片段**，需要一个纯函数 `shortSourceLabel(refs): Map<id, string>`
  并单测覆盖冲突情形
- `title` 属性为全名 + 时间区间；点击走既有 `getReferenceNavigationUrl`

### 4.3 取消独立引用行

`ChatMessageBubble.tsx:111` 的 `<ReferenceList>` 块：从 assistant 消息下方移除。

`ReferenceList.tsx` **不删**：`isBilibiliIdentityReference` 等导出仍被引用，且历史消息
（没有 `[[cite:]]` 标记的旧数据）需要兜底。兜底规则：

> 一条 assistant 消息若有 `references` 但正文里**一个 `[[cite:]]` 标记都没有**，
> 仍在消息下方渲染 `ReferenceList`。这保证旧会话不丢引用。

这条兜底必须有测试。

### 4.4 两处一致

Workspace 与 Sidepanel 共用 `ChatMessageBubble`（`src/entrypoints/shared/`），
所以这一步一次改动同时覆盖两个 surface。确认没有第二处独立的消息渲染路径。

### 4.5 验收

- 模型输出 `[[cite:<合法 id>]]` → 渲染成 `P3 · 04:12` 形态的行内 pill，点击可跳转
- 模型输出 `[[cite:<不在可信集里的 id>]]` → **不渲染任何 pill**，且不报错（一条测试）
- 模型输出 `[[cite:<伪造 id>]]` 且该消息 `references` 为空 → 不渲染（一条测试）
- 一句话挂多个标记正常；没有标记的句子不出现任何标记
- 同一条消息内两个来源短名相同时，退到更长的可辨识片段（一条测试）
- 旧会话（有 references、无标记）仍在消息下方显示 `ReferenceList`（一条测试）
- 当前视频的 `[mm:ss]` 跳转行为不回归
- 三项检查全绿

---

## Phase 5 · 首页、侧边栏、搜索

**目标**：收尾三件互相独立的事。
**风险**：低到中。第 5.3 是唯一涉及数据层的改动。

### 5.1 首页

`src/entrypoints/workspace/Home.tsx`：

- **删「继续学习」整区**：`:684-700` 的 `home-continue-learning-section` 与
  `continueItems`（`:492`）计算。对应 testid 与用例同批删除
- **删「⬇ 导入当前标签页」**按钮及其 `chrome.tabs.query` 逻辑
- 顶部只留一个 `＋ 新建项目` 主按钮；网格末尾保留虚线 `＋ 新建项目` 卡
- 项目卡片：项目名 15px/700 + `{N} 个来源 · {M} 段会话` + 索引进度条 + 最近活动时间
- 首页无右栏

### 5.2 侧边栏七处视觉改动

`src/entrypoints/sidepanel/App.tsx`，结构三条带不动：

1. 视频行标题 → `text-[15px] font-bold`，**面板内唯一的 bold**
2. 范围行 chips → `text-[11px] font-normal` + 浅底无边框，纯展示。
   现有 `ContextPill`（`:1085`）本来就没有 `×` / `＋`，本条只调样式
3. 只有 `⊕ 加入项目` 保留 `blue-600`，`⧉ ⋯ ⊕新会话 ⟳历史` 统一 `neutral-400`
4. 删掉视频行与范围行之间的 `border-t`（`:1062`），改用 `gap` 分组
5. tab（`:1140` 起）从胶囊改为 2px `blue-600` 下划线 + `font-semibold`；
   未选中 `font-normal text-neutral-400`
6. 引用已在 Phase 4 改为行内，本阶段只确认侧边栏无残留的独立引用行
7. padding 与消息间距各 +2px，输入框圆角 `rounded-xl`

窄宽：`@media (max-width: 380px)` 下范围 chips 超过 2 个折叠为 `+2`，点开成浮层。

### 5.3 ⌘K 搜索新增消息全文

`src/core/repositories/workspace-search.ts:215` 附近，`conversations` 段目前**只匹配
`conversation.title`**。改为标题或消息正文命中即算命中。

实现要求：

- 只扩展 `conversations` 段。`projects` / `sources` / `knowledge` 三段行为不变
- 命中项返回结构保持 `WorkspaceSearchConversationHit`；如需给出命中片段摘要，
  作为**可选字段新增**，不改已有字段
- 注意性能：不要把全部消息读进内存做全表扫描。若现有仓储没有按会话读消息的窄接口，
  先加一个只读投影（id + 文本），或限制扫描范围为最近 N 条会话并在文档里注明上限
- `status === 'deleted'` 的会话仍排除
- 搜索词切分沿用 `workspaceSearchTerms`，`matchesAll` 语义不变

### 5.4 验收

- 首页只有项目网格 + 一个顶部主按钮 + 网格末尾虚线卡；无「继续学习」，无「导入当前标签页」
- 侧边栏：标题是面板内唯一 bold；只有一个 blue 图标；视频行与范围行之间无分隔线；
  tab 是下划线式
- 侧边栏 360px 与 380px 两档宽度下无横向滚动、无元素被压扁
- ⌘K 用只出现在某条消息正文里的词能搜到该会话；项目 / 来源 / 知识三类结果不回归
- 三项检查全绿

---

## 附录 A · 阶段依赖

```text
Phase 1  令牌 + 左栏          ← 无依赖
Phase 2  中栏                 ← 依赖 1（复用令牌组件）
Phase 3  右栏                 ← 依赖 2（详情视图要求中栏 Chat 不变）
Phase 4  行内引用             ← 依赖 3（高亮规则与命中导航共用"当前引用集"）
Phase 5  首页 + 侧边栏 + 搜索  ← 5.1 / 5.3 无依赖，可提前；5.2 依赖 1 与 4
```

Phase 5.1 和 5.3 与前面完全独立，若想并行可以先做，不影响其他阶段。

## 附录 B · 风险登记

| 风险 | 阶段 | 应对 |
| --- | --- | --- |
| testid 大面积废弃导致测试红 | 3 | 开工前 grep 清单；删 testid 与删用例同提交 |
| 删自动折叠后窄视口挤爆 | 3 | 右栏可手动折叠仍在；`nav-rail-collapsed` 的窄宽行为不动 |
| 模型不按格式写 `[[cite:]]` | 4 | 渲染层静默丢弃 + 旧格式兜底，最坏情况退化为现状 |
| 引用信任模型被绕过 | 4 | §0.2 是硬约束；伪造 id 必须有测试 |
| 消息全文搜索拖慢 ⌘K | 5.3 | 窄投影读取或限制扫描范围，并在文档注明上限 |
| 项目概览误创建空会话 | 2 | 验收要求一条断言 IndexedDB 无新增记录的测试 |

## 附录 C · 提交规范

- 提交信息用中文，首行 `refactor(ia-v2): {阶段或组名} — {一句话}`
- 每个 commit 的说明中必须列出该组：删除的 testid 清单、删除的测试用例清单、新增的测试清单
- 按逻辑组分多次提交，保持可 bisect

---

## 附录 E · 实施结果与遗留（2026-09-20 验收）

### E.1 落地情况

| 分组 | commit | 结果 |
| --- | --- | --- |
| Phase 1 令牌 + 左栏 | `d1f6226` | 通过 |
| P2 中栏 | `d7cf95f` | 通过 |
| P5.1 首页 | `f40e892` | 通过 |
| P5.3 搜索 | `8adbfa9` | 通过 |
| P3 右栏 | `3322c83` | 通过 |
| P4 行内引用 | `c4e52c7` | 通过 |
| P5.2 侧边栏 | `8f8696b` | 通过 |
| 验收后修正 | 见 E.3 | — |

最终检查：`npm run compile` 0 error · `npm test` 105 文件 / 1675 项全绿 ·
`npm run build` 完成（980.74 kB）。

已核实删净：`reading-mode-root`、`activeReadingTab`、`reading-tab-knowledge`、
`ui.workspace.rightRail`、`viewportWidth < 1280`、`context-rail-project-checkbox`
在 `src/` 下无任何残留；「切片」二字不出现在非测试源码中；
`ProjectKnowledgeExplorer.tsx` 与 `useProjectKnowledgeExplorer.ts` 已删除。
全仓无 `test.skip` / `test.only` / `TODO`。

### E.2 与方案的偏差（已接受）

1. **「未分类」父节点**（`Workspace.tsx` 左栏）是方案外新增：`projectIds` 为空的历史会话
   在"会话收进项目内部"之后会失去入口，故给它一个兜底桶。它故意**默认展开**，
   代码内有注释说明，符合 §0.3 的"二选一"要求。
2. **⌘K 正文检索是有界的**：`WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT = 50`，
   只对最近 50 条会话扫描消息正文，更早的会话仍只能靠标题命中。这是 §5.3 明确允许的
   实现方式（"限制扫描范围并注明上限"）。
   **需要留意的后果**：会话查找现在只有三条路——左栏按归属、「最近」8 条、⌘K 按内容——
   第 51 条及更早的会话因此存在可达性天花板。数据量上来后需重新评估这个常量。

### E.3 验收后修正

1. **引用高亮的取值改为"最近一条 assistant 消息"**（原实现只看 `entries[last]`）。
   原写法会在用户发出新问题、回答尚未到达时把全部高亮清空，与 §3.3「最近一次回答」
   的语义不符。现抽出纯函数 `pickLatestAssistantReferences(entries)`（从
   `Workspace.tsx` 导出），反向扫描取最近一条 assistant 的 `references`，
   并在 `Workspace.phase3.test.tsx` 新增 5 条单测覆盖：正常取值、待答期间保持、
   多条 assistant 取最新、空列表与纯 user 列表、最新回答无引用。
2. `TreeNode.tsx` 计数角标的 `py-0.2`（非法 Tailwind 类，不生成 CSS）已修为 `py-0.5`。

### E.4 唯一未端到端验证的环节

**模型是否真的按 `[[cite:<chunk_id>]]` 格式输出。** 整条行内引用链路依赖模型遵守一个
新的输出格式，而单元测试只能证明"格式正确会渲染、格式错误会被静默丢弃"，无法证明
模型会照做。实施时 IndexedDB 中没有消息记录，故未做真实会话验收。

需要一次人工验证：建项目 → 导入两个视频 → 提一个需要跨视频检索的问题 → 看行内 pill
是否出现。若模型不配合，按附录 B 的预案会退化为消息下方的 `ReferenceList`——
功能不会坏，但本次改动的收益归零，届时应回到 `src/llm/prompts.ts` 调整指令措辞
或考虑 few-shot 示例。
