# vSub Agent 信息架构重构 — 执行计划

> Status: Completed（5 / 5 阶段已验收）
> Last updated: 2026-09-19
> 设计依据: `docs/ia-redesign.md`（Implemented；执行期间为 Decided v1，仅第 5.2 规则 8 经验收订正）
> 执行方式: **分 5 阶段**，每阶段独立验收后方可进入下一阶段

---

## 1. 执行摘要

### 1.1 为什么分阶段而非一次性

| 因素 | 数据 | 结论 |
| --- | --- | --- |
| 改动面 | 3 个 surface、10 个工作单元、`Workspace.tsx`(1605 行) 与 `App.tsx`(1880 行) 均需大改 | 一次性改完无法定位回归来源 |
| 测试风险 | 147 处 `data-testid` / 14 个文件，被 88 个测试文件中的 20+ 个 UI 用例依赖 | 需要逐步收敛，每步可回滚 |
| 端到端保护 | 仓库无 E2E / 浏览器环境测试（Vitest 跑 Node 环境） | 单元测试兜不住布局回归，必须人工分段验收 |
| 依赖结构 | 原子组件与路由被后续 4 个阶段复用 | 地基必须先独立验证 |

**结论：分 5 阶段，每阶段一个 commit，每阶段结束停下来等待人工验收。**

### 1.2 基线（2026-09-18 实测）

```text
npm run compile   → 通过，无错误
npm test          → 88 个测试文件 / 1475 个测试全部通过（11.4s）
git status        → main 分支干净
生产 testid       → 147 处 / 14 个文件
```

**任何阶段结束时，这两条命令都必须回到同等或更好的状态。**

**阶段基线滚动记录**（每次验收通过后更新）：

| 阶段 | Commit | 测试文件 / 测试数 | 生产 testid | 验收 |
| --- | --- | --- | --- | --- |
| 基线 | `9d870a3` | 88 / 1475 | 147 | — |
| Phase 0 | `c698f74` | 95 / 1545 | 191 | 通过（2026-09-18） |
| Phase 1 | `ea2d45c` | 96 / 1577 | 192 | 通过（2026-09-19） |
| Phase 2 | `fe90a5c` | 96 / 1579 | — | 通过（2026-09-19） |
| Phase 3 | `c575b74` | 97 / 1604 | 零删除 / +26 | 通过（2026-09-19），带 2 项待修 |
| Phase 4 | `b6070b0` | 98 / 1621 | 零删除 / +25 | 通过（2026-09-19），Phase 3 两项待修已修 |

**全部阶段完成（2026-09-19）**：5 个阶段全部通过人工验收。整条分支相对 `main`
共 51 个文件、+12133 / −3325 行。`background.ts`、`core/`、`llm/`、`capture/`、
`asr/`、`mcp/`、`wxt.config.ts` 的 diff 全空 —— §2.1 的边界自始至终未被触碰。
改动文件中无 TODO / FIXME / `.skip` / `.only` 残留。

> testid 计数方法说明：早期用 `grep -c 'data-testid'`（含模板字符串、含注释行），
> Phase 2 起改用「`data-testid="…"` 字面量 + `testId="…"` prop」的集合比对。
> 两种方法的绝对值不可跨阶段比较，**以集合差集为准**：Phase 2 仅
> `conversation-project-scope-drawer` 与 `edit-conversation-scope-btn` 消失，
> 均属已批准删除的 Drawer，其余全部保留。

> Phase 1 验收备注：5 个 testid 从 `App.tsx` 消失属**语义宿主迁移**，非删除 ——
> `current-video-projects` / `video-project-chip` / `video-projects-loading` /
> `video-projects-unjoined` 随「所属项目」chips 迁入 `ProjectSelectDrawer`（⊕ 面板），
> `chat-context-project-chip` 改为经 `ContextPill` 的 `testId` prop 传递。
> 用纯文本 `grep 'data-testid="'` 核对会误报为删除；后续阶段核对需同时匹配 `testId=` prop。

### 1.3 分支与提交

- 全部工作在 `refactor/ia-v1` 分支上进行，从 `main` 切出。
- **每个阶段一个 commit**，提交信息格式：`refactor(ia): Phase N — <阶段名>`。
- 不合并回 `main`，不推送，不开 PR —— 由维护者在全部阶段验收后处理。

---

## 2. 通用规则（对所有阶段生效）

### 2.1 不可逾越的边界

以下内容**禁止修改**，任何阶段都不例外（见 `ia-redesign.md` §9）：

- `Conversation.projectIds: string[]` 的数据结构（`src/core/messaging.ts:711`）。
- `src/entrypoints/background.ts` 的检索过滤、scope 权限上下文、durable turn 撤销逻辑。
- IndexedDB schema 与 `src/core/migrations/`。
- `src/core/retrieval/`、`src/llm/`、`src/capture/`、`src/asr/`、`src/mcp/` 的任何逻辑。
- `wxt.config.ts` 的 manifest 输入（权限、entrypoint 选项）。

本次重构是**纯表现层与导航层**改动。所有 scope 变更仍走既有的
`setProjectIds` / `UPDATE_CONVERSATION` 消息路径。

**如果某个 UI 需求看起来必须改动上述文件，停下来报告，不要自行变通。**

### 2.2 测试契约

- **`data-testid` 跟随语义宿主。** 组件拆解 / 移动 / 改名时，testid 原样保留。
  例：`create-project-conversation-btn` 从 `ProjectDetail` 迁到中栏草稿态时保持原值。
- **只允许新增，不允许静默删除。** 确需废弃（如 Phase 2 删除 `ConversationProjectScopeDrawer`）时，
  必须在**同一个 commit** 中删除对应用例，并在阶段报告中列明「删除了哪些、由哪些新测试等价覆盖」。
- **每阶段结束 `npm test` 必须全绿。** 不接受「后续统一修测试」。
- **测试总数只增不减**，唯一例外是 Phase 2 的组件删除，且必须有等价覆盖的新测试补上。
- 拆解某个组件前，先 `grep -o 'data-testid="[^"]*"' <file>` 导出清单作为 checklist，拆解后逐项核对。

### 2.3 每阶段的完成定义（DoD）

一个阶段只有同时满足以下全部条件才算完成：

1. `npm run compile` 通过。
2. `npm test` 全绿，且测试数符合 §2.2。
3. 该阶段的「自验收清单」逐条通过（见各阶段小节）。
4. 已提交 commit。
5. 已按 §4 格式输出阶段报告，并**停止执行，等待人工验收**。

### 2.4 编码约定

- 遵循 `AGENTS.md`。TypeScript `strict` + `noUncheckedIndexedAccess` 已开启，不要用 `any` 绕过。
- 新组件一律放 `src/ui/components/`，与其 `.test.tsx` 同批提交。
- 明暗色一律在组件内部用 `dark:` 成对定义，调用方不感知主题。
- 不引入任何新的 npm 依赖。路由用自写 hook，不装 react-router。
- UI 文案一律中文（本扩展为中文界面）。

---

## 3. 阶段详述

### Phase 0 — 地基（原子组件 + 路由 + 标签页聚焦）

**目标**：沉淀被后续阶段复用的基础设施。本阶段对用户可见的变化仅有一处（⧉ 不再重复开标签页）。

**新增文件**

| 文件 | 说明 |
| --- | --- |
| `src/ui/components/ContextPill.tsx` | scope chip / 项目 chip。props: `label`、`tone`、`onRemove?`、`icon?` |
| `src/ui/components/EmptyStateCard.tsx` | 居中空态卡。props: `icon`、`title`、`description?`、`primaryAction`、`secondaryAction?` |
| `src/ui/components/IconButton.tsx` | 顶栏 / 工具栏图标按钮。props: `icon`、`label`(必填，作 `aria-label`)、`badge?`、`size` |
| `src/ui/components/StatusDot.tsx` | `●` 已索引 / `◌` 未就绪 / `◐` 索引中 |
| `src/ui/components/SectionHeader.tsx` | 带计数角标与右侧操作区的分区标题 |
| `src/ui/components/OverflowMenu.tsx` | `⋯` 溢出菜单。键盘可达（Esc 关闭、方向键移动、外部点击关闭） |
| `src/ui/useHashRoute.ts` | hash 路由 hook |
| 以上每个文件对应的 `.test.tsx` / `.test.ts` | — |

**`useHashRoute` 契约**

```ts
type Route =
  | { type: 'home' }
  | { type: 'project'; id: string }
  | { type: 'source'; projectId: string; sourceId: string }
  | { type: 'conversation'; id: string }
  | { type: 'search'; query: string };

function useHashRoute(): {
  route: Route;
  navigate: (to: Route, opts?: { replace?: boolean }) => void;
};
```

- 监听 `hashchange` + 首次解析 `location.hash`。
- 无法解析或空 hash → `{ type: 'home' }`。
- `Route` 刻意与现有 `NavSelection`（`Workspace.tsx:37`）同构，便于平移。
- 测试在 jsdom 下直接操作 `location.hash` 验证。

**修改文件**

- `src/entrypoints/workspace/Workspace.tsx`：`navSelection` 的 `useState` 改由 `useHashRoute` 驱动。
  **本阶段只换驱动源，不动任何布局与渲染结构。**
- `src/entrypoints/sidepanel/App.tsx:503`：`⧉` 的 `chrome.tabs.create` 改为「先查后聚焦」：

  ```text
  chrome.tabs.query({ url: chrome.runtime.getURL('workspace.html') + '*' })
    ├─ 命中 → chrome.tabs.update(id, { active: true, ...(hash 不同时才带 url) })
    │         + chrome.windows.update(windowId, { focused: true })
    └─ 未命中 → chrome.tabs.create({ url: 'workspace.html' + hash })
  ```

  同 hash 命中时**必须跳过 `url` 赋值**，否则页面会重载。多个命中取第一个。

**自验收清单**

- [ ] `npm run compile` 通过；`npm test` 全绿且总数 > 1475。
- [ ] 加载扩展，Workspace 中点选一个 Project → 地址栏出现 `#/p/{id}`。
- [ ] 在该状态下按 F5 刷新 → 仍停在同一个 Project（当前行为是回到空态）。
- [ ] 浏览器后退键可在之前选中的条目间回退。
- [ ] Sidepanel 连点 `⧉` 两次 → 只存在一个 Workspace 标签页，第二次为聚焦。
- [ ] Workspace 标签页在另一个窗口时，点 `⧉` 会聚焦到那个窗口。

**风险**：`Workspace.test.tsx`(1700 行 / 30 testids) 可能断言了 `navSelection` 的内部行为。
若测试直接操作 state，改为操作 `location.hash`；**不要为了让测试通过而削弱路由功能**。

---

### Phase 1 — Sidepanel 重构

**目标**：5 条常驻横带收敛为 3 条；字幕获取链路从「被动报错」改为「主动恢复」。

**依据**：`ia-redesign.md` §4 全节。

**修改文件**：`src/entrypoints/sidepanel/App.tsx` 为主。

**工作项**

1. **两行顶栏**（§4.1）。严格按语义归位：
   - 第 ① 行（视频行）：`⟨标题⟩` + `⊕`(加入项目，角标=已加入数) + `⧉`(工作区) + `⋯`(重新抓取 / 语音识别 / 主题 / 设置)。
   - 第 ② 行（范围行）：`范围: [chips]` + `⊕`(新会话) + `⟳`(历史会话)。
   - 删除独立的「所属项目」chips 行（`App.tsx:520`）与常驻字幕状态操作行（`App.tsx:557`）。
   - 原会话工具栏（`App.tsx:729`）整体并入第 ② 行；「导出会话」移入历史会话面板内。
   - 字幕行数 / 语言移入「字幕」tab 内部头部。
2. **状态矩阵**（§4.2）。`FAILURE_MESSAGE`（`App.tsx:847`）从文案表升级为恢复路径表
   `failure → { message, primaryAction, secondaryAction }`，8 个状态全部用 `EmptyStateCard` 渲染在主内容区居中。
   `unsupported-site` 的主操作深链到 `options.html#sites`；`login-required` 新标签打开 B 站登录页。
3. **Tab Sticky Memory**（§4.3）。新增 `chrome.storage.local` 键 `ui.sidepanel.lastTab`，
   **不并入 `Settings`**。判定优先级：无字幕且未抓取 → 强制「字幕」tab；`autoFetchOnLoad` 开启且抓取成功 → 恢复记忆值；其余 → 恢复记忆值，缺省「对话」。
4. **对话 tab 的降级态**：无字幕时顶部显示轻量 Alert Bar + 行内「抓取字幕」按钮，
   **不得禁用输入框**（chat 不强依赖 transcript）。
5. **Phase 0 验收带入的两项修正**：
   - **`⧉` 不应重置已打开 Workspace 的位置。** Phase 0 的 `activateTab` 用
     `tab.url !== workspaceUrl` 判断是否赋值 `url`，而停在 `#/p/xyz` 的标签页 URL 含 fragment、
     必然不等，于是被重置回无 hash 的首页。**改为：命中任意 `workspace.html*` 标签页时纯聚焦，
     完全不赋值 `url`**，保住用户原来的位置。（待 Phase 2 之后 `⧉` 需要深链到「当前视频」时，
     再改为「仅当调用方传入目标 hash 才赋值」。）
   - **删除 `src/ui/useHashRoute.ts` 中的死代码**：`routeRef` 被赋值但从未读取。

**自验收清单**

- [ ] `npm run compile` 通过；`npm test` 全绿。
- [ ] 常驻横带数为 3（视频行 / 范围行 / tabs）。
- [ ] 在非视频页打开 → 居中空态，主操作「打开工作区」。
- [ ] 在 YouTube 视频页关闭自动抓取 → 默认落「字幕」tab，居中「抓取字幕」大按钮。
- [ ] 点「抓取字幕」成功后 → 正常显示字幕；切到「对话」tab 后关闭再开 sidepanel → 仍在「对话」tab。
- [ ] 未登录状态打开 B 站视频 → 空态主操作为「去登录 B 站」，点击新标签打开登录页。
- [ ] 在不支持的站点 → 空态主操作「添加此站点」，点击跳转 options 的站点面板。
- [ ] 无字幕时切到「对话」tab → 顶部 Alert Bar 可见，**输入框仍可输入并发送**。
- [ ] `⋯` 菜单可用键盘操作，Esc 可关闭。

---

### Phase 2 — Workspace 三栏骨架 + 右栏 scope

**目标**：中栏恒为 Chat；scope 从 Drawer 迁到常驻右栏。这是本次重构的核心阶段。

**依据**：`ia-redesign.md` §5.1、§5.2 规则 1–6、§5.3、§5.4。

**修改**：`Workspace.tsx`、`WorkspaceConversationChat.tsx`
**新增**：`src/entrypoints/workspace/ContextRail.tsx`（右栏）
**删除**：`src/entrypoints/sidepanel/ConversationProjectScopeDrawer.tsx` 及其 `.test.tsx`

**工作项**

1. **三栏骨架**：导航 240px / 中栏 `flex-1 min-h-0` / 右栏 320px。
2. **修掉 chat 布局缺陷**：`WorkspaceConversationChat.tsx:43` 的 `h-[520px]` 改为
   `flex-1 min-h-0`，消息区自滚、输入框贴底。中栏不再是可滚动文档。
3. **右栏 = scope 控件**（D4 硬约束）：**勾选框只出现在 Project 层级**；其下展开陈列
   该 Project 的 Sources 与就绪状态（用 `StatusDot`）；**Source 行无勾选框**。
   勾选变更走既有 `conversations.setProjectIds`，不新增消息类型。
4. **删除 `ConversationProjectScopeDrawer`**，清理 sidepanel 与 workspace 两处引用。
   Sidepanel 的「知识范围」入口已在 Phase 1 由范围行 chips 取代。
5. **Project 草稿态**：点 Project（非会话）→ 中栏进入新会话草稿态，消息区居中显示
   Project 概览卡（来源数 / 就绪状态 / 最近会话）+ Primary Action。
6. **Context Pills**：中栏标题下方显示当前会话关联的全部 Project，与右栏勾选双向同步。
7. **组件去向**按 §5.3 表执行（`ProjectDetail` / `ConversationDetail` 拆解，
   `ProjectImportJobPanel` 进右栏顶部）。

**⚠ 本阶段最易出错的一点 —— Streaming 期间的 scope 变更**

`background.ts:2598` 的 `revokeTurnsForNarrowedScope` 在 scope **缩小**时会撤销正在进行的
durable turn（发一条 terminal stop notice 且不持久化）。交互从「Drawer 显式保存」变成
「checkbox 单击即生效」后，用户会在回答流式输出到一半时意外掐断它，且**现象是回答凭空消失，极难归因**。

**必须实现的规则**：`chat.streaming` 期间，右栏 checkbox **只允许勾上**（扩大 scope 不触发 revoke）；
**取消勾选置灰**，tooltip 文案「回答生成中，无法移除知识范围」。这是纯 UI 约束，**不要改 background**。

**自验收清单**

- [ ] `npm run compile` 通过；`npm test` 全绿。删除的测试已在报告中列明并有等价新测试覆盖。
- [ ] `ConversationProjectScopeDrawer` 文件已删除，全仓库无残留引用（`grep -r ConversationProjectScopeDrawer src/` 无结果）。
- [ ] 中栏 Chat 长对话时：消息区自身滚动，输入框始终贴在底部可见，页面整体不滚动。
- [ ] 右栏勾选一个 Project → Context Pills 同步出现 → 提问，回答引用来自该 Project。
- [ ] 取消勾选 → 再提问，不再检索该 Project 的内容。
- [ ] **回答流式输出过程中**，右栏已勾选项的取消操作被置灰且有 tooltip；未勾选项仍可勾上。
- [ ] 点击左栏 Project（非会话）→ 中栏显示该 Project 概览卡与主操作，而非空白。
- [ ] 右栏中 Source 行**没有**勾选框，点击 Source 行有响应（Phase 3 才实现 Reading 模式，本阶段可先高亮或占位）。

---

### Phase 3 — 导航树 + Reading 模式 + 响应式

**目标**：左栏层级化；Source 获得一等视图；窄视口不挤爆。

**依据**：`ia-redesign.md` §5.2 规则 7–8、§5.2.1。

**工作项**

1. **投影导航树**（D3）：Project 节点可展开显示其会话；多 Project 会话在**每个关联
   Project 下都出现**，但物理上是同一条记录，全部路由到 `#/c/{id}`。根部保留
   「全部会话」总览，**不做过滤、显示全部会话**（2026-09-19 订正，见
   `ia-redesign.md` §5.2 规则 8 的修订说明；初版误写为「装无项目 / 跨项目会话」，
   导致标签说谎，已在 Phase 4 工作项 2 修正）。
2. **「全部会话」时间分组**（F1）：`今天 / 昨天 / 7 天内 / 更早`，组内按 `updatedAt` 倒序，分组标题 sticky。
3. **Reading 模式**（F2）：点右栏 Source → 中栏左右劈开为 `[阅读区 | Chat]`；
   **阅读区内部用 Tab 切换 `[逐字稿] / [知识切片]`，不做上下并置**（避免双层长列表滚动冲突）。
   路由 `#/p/{pid}/s/{sid}`。复用 `ProjectKnowledgeExplorer` / `SourceKnowledge` 的既有逻辑。
4. **响应式收敛**（F3）：

   | 触发条件 | 行为 |
   | --- | --- |
   | 进入 Reading 模式 | 右栏自动折叠为 48px Icon Rail |
   | 视口 `< 1280px` | 右栏自动折叠为 Icon Rail |
   | 视口 `< 1024px` | 左侧导航栏一并折叠为 Icon Rail |

   Icon Rail 竖排：来源数角标、导入任务进行中指示、项目设置入口；点任意图标展开回 320px。
   折叠是自动行为**但可被用户覆盖**：手动展开后，在当前视口尺寸下不再自动折叠，
   记忆存 `ui.workspace.rightRail`。

**自验收清单**

- [ ] `npm run compile` 通过；`npm test` 全绿。
- [ ] 一个关联 2 个 Project 的会话，在两个 Project 节点下都出现；点任一处都进同一个 `#/c/{id}`；重命名后两处同步更新。
- [ ] 「全部会话」按时间分组，滚动时分组标题吸顶。
- [ ] 点右栏 Source → 中栏变为阅读区 + Chat，地址栏为 `#/p/{pid}/s/{sid}`，刷新后仍在该 Source。
- [ ] 阅读区 `[逐字稿] / [知识切片]` tab 可切换，各自独立滚动，不互相干扰。
- [ ] 进入 Reading 模式时右栏自动折叠为窄 Icon Rail，中栏宽度明显增加。
- [ ] 窗口拖窄到 1280px 以下 → 右栏自动折叠；手动展开后再拖动（仍 < 1280px）→ 不再自动折叠。
- [ ] 右栏折叠时，scope 仍可通过中栏 Context Pills 看到。

---

### Phase 4 — 首页 + Options 重组

**目标**：给 Workspace 一个根；收拾设置页分类。两项互不依赖。

**依据**：`ia-redesign.md` §5.5、§6。

**工作项**

1. **首页**（D6 / F4），新增 `src/entrypoints/workspace/Home.tsx`，路由 `#/`，取代 `EmptyDetailPlaceholder`：
   - 顶部快捷入口：`[+ 新建项目]`、`[⬇ 导入当前标签页]`。后者查询当前活动标签页，
     受支持的视频页则走 Source 导入流程，否则置灰并提示原因。
   - 中部「继续学习」：会话与来源的并集按 `updatedAt` 倒序**取前 4**。会话卡显示标题 +
     Context Pills；来源卡显示视频标题 + 所属 Project + 就绪状态。分别路由到
     `#/c/{id}` 与 `#/p/{pid}/s/{sid}`。**不足 4 张时收缩而非占位补齐；一张都没有时整段隐藏。**
   - 底部「我的项目」卡片网格（名称 / 来源数 / 就绪状态）+ 末位「+」新建卡。
2. **Phase 3 验收带入的两项修正**：

   - **设计订正：「全部会话」改为真正显示全部。** 原设计（本文 Phase 3 工作项 1、
     `ia-redesign.md` §5.2 规则 8）写的是「装无项目 / 跨项目会话」，实现照做了
     （`Workspace.tsx:536` 过滤 `projectIds.length !== 1`）。**但这让标签说谎** ——
     叫「全部会话」却只显示子集，且用户失去了「想不起在哪个项目里」时的可靠兜底入口。
     **改为不过滤，`rootConversations` 直接用 `conversations.conversations`。**
     单 Project 会话同时出现在其 Project 节点与此处，与 D3 的投影语义一致，不矛盾。
     时间分组已存在，长列表可控。
   - **Bug：折叠态左栏的「全部会话」计数与展开态不一致。** 展开态用
     `rootConversations.length`（`Workspace.tsx:1442`），折叠态 Icon Rail 的角标与
     tooltip 用 `conversations.conversations.length`（`Workspace.tsx:1205-1206`、`:1211`），
     同一个导航项在两种状态下显示两个数字。此外折叠态的 onClick 跳到
     `conversations.conversations[0]`，可能是一条**不属于该分区**的单 Project 会话。
     上一条订正后两个计数自然一致；onClick 仍需改为跳该分区的第一条。

3. **Options 重组**（D5），`src/entrypoints/options/Options.tsx` 的 `CATEGORIES`（第 45 行）
   由 9 项平铺改为 3 组 10 项，**加分组标题**：

   ```text
   模型与能力          字幕与知识            应用
   ├ 模型提供商         ├ 允许的网站          ├ 快捷提示词
   ├ 语音识别           ├ 字幕与翻译 ★        ├ 会话与导出 ★
   └ MCP 工具          └ 知识库检索          ├ 外观
                                           └ 本地数据
   ```

   - ★ **字幕与翻译**：合并原 `sessions` 的「翻译目标语言 / 字幕字号」与原 `general` 的
     「首选字幕语言」——这三项本就是同一件事。
   - ★ **会话与导出**：原 `sessions` 拆分后仅留「保存历史」开关 + 默认导出格式 + 时间戳设置。
   - **外观**：原 `general` 的界面主题。
   - 现有的键盘导航（`Options.tsx:114` 的方向键循环）必须在分组结构下继续可用，
     且能跨组连续移动。

**自验收清单**

- [ ] `npm run compile` 通过；`npm test` 全绿。
- [ ] 打开 Workspace 默认落首页，三段式布局齐全。
- [ ] 在 YouTube 视频页点「导入当前标签页」→ 走导入流程；在普通网页点 → 按钮置灰且有原因提示。
- [ ] 「继续学习」最多 4 张、按 `updatedAt` 倒序；全新安装（无任何数据）时该段整体不显示。
- [ ] 点会话卡进 `#/c/{id}`，点来源卡进 `#/p/{pid}/s/{sid}`。
- [ ] Options 左栏为 3 个分组、10 个条目，分组标题可见。
- [ ] 字幕的三项设置（首选语言 / 翻译目标语言 / 字号）集中在「字幕与翻译」一个面板内。
- [ ] Options 左栏方向键可跨分组连续上下移动，不被分组标题打断。

---

## 4. 阶段报告格式

每个阶段结束后停止执行，输出以下报告：

```markdown
## Phase N 完成报告

**Commit**: <sha> <commit message>

**基线对比**
- npm run compile: 通过 / 失败（附错误）
- npm test: NN 个文件 / NNNN 个测试通过（基线 88 / 1475）
- 测试净变化: +N（新增 X 个，删除 Y 个）

**改动文件**
- 新增: ...
- 修改: ...
- 删除: ...

**testid 核对**
- 保留: N 个（迁移到新宿主的列明去向）
- 新增: N 个
- 删除: N 个（逐个说明原因与等价覆盖的新测试）

**自验收清单**
逐条列出，标注 通过 / 未通过 / 不适用（附原因）

**偏离设计的地方**
如无则写「无」。如有，说明是哪一条、为什么、采用了什么替代方案。

**遇到的问题与未决项**
```

---

## 5. 风险与回滚

| 风险 | 阶段 | 缓解 |
| --- | --- | --- |
| Streaming 中取消勾选导致回答静默消失 | 2 | §3 Phase 2 的置灰规则，必须实现且必须自验收 |
| `Workspace.test.tsx`(1700 行 / 30 testids) 大面积失败 | 0、2 | 先导出 testid checklist；测试改为操作 `location.hash` 而非内部 state |
| 组件拆解丢失 testid 导致测试红 | 2、3 | §2.2 的 checklist 流程 |
| 为让测试通过而削弱功能 | 全部 | 阶段报告中必须声明「偏离设计的地方」；宁可报告阻塞也不要静默妥协 |
| 需求看似必须改 background / 数据结构 | 2、3 | **停下来报告**，不自行变通（§2.1） |

**回滚**：每阶段一个 commit，`git revert <sha>` 即可退回上一阶段的可用状态。
阶段之间不做 rebase 或 squash，保留可回滚的粒度。

---

## 6. 与其他文档的关系

```text
docs/product-spec.md       产品目标与需求（本次重构回答了其 §13 Open Question #2、#5）
docs/architecture.md       数据模型与模块边界（本次重构不改动）
docs/ia-redesign.md        信息架构与 UI 设计（Decided v1，本计划的设计依据）
docs/ia-refactor-plan.md   ← 本文：执行计划、阶段划分与验收标准
```
