# Workspace Product Completion Plan

> Status: Ready for implementation  
> Created: 2026-09-16  
> Scope: product-completeness hardening only  
> Product source of truth: `docs/product-spec.md`  
> Architecture source of truth: `docs/architecture.md`

## 1. Goal

本阶段不继续横向增加新能力，而是把已经存在的 Project / Source / Knowledge / Conversation / Bilibili Multi-P 能力收口成完整产品体验。

主线：

```text
Workspace 生命周期补齐
→ Knowledge 可用状态可见
→ Multi-P 导入任务脱离 Drawer 生命周期
→ 用户能够明确知道“资料在哪里、是否可检索、任务做到哪一步、失败后如何恢复”
```

完成后，Workspace 应从“项目与会话查看页”升级为真正的长期知识管理入口。

## 2. Current Baseline

当前已存在且必须复用：

- Project / Source / ProjectSource 数据模型与 repository。
- `CREATE_PROJECT` / `UPDATE_PROJECT` / `DELETE_PROJECT`。
- `ADD_VIDEO_TO_PROJECT` / `REMOVE_SOURCE_FROM_PROJECT`。
- Conversation 创建、重命名、删除、Project scope 修改。
- Source-owned Knowledge、Project-scoped Retrieval、trusted citation。
- `KnowledgeDocument.status`、`chunksCount`、`errorMessage`、`transcriptVersion`。
- `GET_AUTO_INDEX_STATUS` 与手动 `INDEX_TRANSCRIPT`。
- Bilibili Multi-P 识别、批量加入 Project、逐 Source 导入字幕与建立 Knowledge。
- `IMPORT_PROJECT_SOURCE` / `CANCEL_PROJECT_SOURCE_IMPORT`。
- Sidepanel ConversationDrawer 已有会话重命名 / 删除交互，可复用其语义。

当前验证基线：

```text
npm run compile  → PASS
npm test         → 64 files / 1288 tests PASS
npm run build    → PASS
```

## 3. Scope

本阶段只做以下三个 Slice。

---

## Slice A — Workspace Lifecycle Completion

### A1. Project lifecycle

Workspace 必须直接支持：

- 新建空 Project。
- 重命名 Project。
- 修改 Project description。
- 删除 Project。
- 删除前必须明确确认。
- 删除成功后左侧选择状态、Source detail、Conversation scope UI 不得残留已删除 Project。

优先复用现有 repository / messaging；如 `UPDATE_PROJECT` 当前只支持 name，可最小扩展 patch 以支持 description，不为本阶段重做 Project 数据模型。

### A2. Source membership lifecycle

Project Detail 中每个 Source 必须支持：

- 打开原视频。
- 从当前 Project 移除。
- 移除前确认。
- 移除后立即从当前 Project Source 列表消失。
- 若 Source 同时属于其他 Project，不得删除其他 Project membership 或共享 Knowledge。

复用 `REMOVE_SOURCE_FROM_PROJECT`，不要新增第二套删除语义。

### A3. Conversation lifecycle in Workspace

Workspace 必须支持：

- 新建 Project Conversation（保留现有能力）。
- 重命名 Conversation。
- 删除 Conversation。
- 删除前确认。
- 删除当前选中 Conversation 后安全回到空选择或下一个有效 selection，不显示已删除会话内容。
- 若已有成熟导出逻辑可低成本复用，可加入 Markdown 导出；若需要明显扩大实现范围，本阶段不强制。

### A4. Empty state

Workspace 无 Project 时，空状态必须提供直接“新建项目”入口，而不是只提示用户去 Sidepanel。

### Slice A Acceptance

- 用户不离开 Workspace 即可完成 Project 的 create / edit / delete。
- 用户不离开 Workspace 即可移除 Source membership。
- 用户不离开 Workspace 即可 rename / delete Conversation。
- 所有 destructive action 有确认。
- Project / Source / Conversation 删除后 UI 无 stale selection。
- 已有 Sidepanel Project / Conversation 流程无回归。

---

## Slice B — Knowledge Readiness Visibility

### Problem

“Source 已加入 Project”不等于“Source 已经可以被 Project RAG 检索”。当前 UI 无法清楚区分：

```text
仅加入项目
无字幕 / 无 transcript
待建立 Knowledge
正在建立
已可检索
建立失败
```

这会直接造成“视频已经加入项目，但 Agent 为什么搜不到”的产品困惑。

### B1. Define one user-facing readiness model

建立统一、可复用的 UI readiness 状态，至少覆盖：

```text
pending       尚未形成可检索 Knowledge
indexing      正在建立 / 更新 Knowledge
ready         KnowledgeDocument indexed 且有可用 chunks
failed        最近建立失败，可显示错误并重试
```

如果能可靠判断 transcript 缺失，可进一步显示：

```text
needs-source-content   尚无可用于建库的字幕/ASR 内容
```

不要让 UI 直接散落判断 `KnowledgeDocument` 各字段；应有一个集中 resolver / view model。

### B2. Project summary

Project Detail 顶部至少显示：

```text
N 个来源 · X 个可检索 · Y 个待处理 · Z 个失败
```

状态必须来自真实持久化数据，而不是前端本地猜测。

### B3. Source row status

Workspace 每个 Source 行必须显示 Knowledge readiness badge。

建议语义：

- `可检索`
- `待建立`
- `建立中`
- `建立失败`
- 可可靠判断时显示 `缺少字幕`

失败项：

- 显示简短 error message 或可展开详情。
- 提供“重试建立知识”操作。

待建立项：

- 如果已有 transcript，可提供“建立知识”。
- 如果没有 transcript 且当前 Source 支持 headless import，则调用已有 import 路径，而不是要求用户重新打开原视频。

### B4. Status refresh

- 建库完成后 Workspace 状态自动或明确刷新。
- 手动重试期间显示 `indexing`。
- 失败不得短暂显示 `ready`。
- reload Workspace 后状态仍正确。

### B5. API principle

如果现有 `GET_AUTO_INDEX_STATUS(videoKey)` 无法高效满足 Project Source 列表，允许增加一个**批量只读查询**，例如：

```text
GET_PROJECT_SOURCE_KNOWLEDGE_STATUS
```

或等价接口。

目标是一次获取 Project 下各 Source 的 readiness，不要在几十个 Source 时制造明显 N+1 IPC / DB 查询。

### Slice B Acceptance

至少验证：

1. Source membership 存在但无 Knowledge → `待建立`，不能显示 `可检索`。
2. indexed document + chunks → `可检索`。
3. failed document → `建立失败`，错误可见，可重试。
4. 重试成功 → 状态转为 `可检索`。
5. Project summary 数量与 Source rows 一致。
6. reload 后状态一致。
7. Source 属于多个 Project 时，状态展示不破坏共享 Source / Knowledge 语义。

---

## Slice C — Durable Bilibili Multi-P Import Job

### Problem

当前批量 Source Import 的 orchestration 位于 `useProjectSourceImport`，其生命周期绑定 Drawer / 当前 video：

```text
Drawer close / video switch / component unmount
→ cancel operation
→ reset local batch state
```

对于课程型多 P，这不是完整产品体验。

### C1. Move job ownership out of the Drawer

将批量导入任务的 authoritative state 移到 background + durable storage。

Drawer / Workspace 只作为观察和控制 UI，不再拥有任务生命周期。

建议增加明确 Job 模型，例如：

```ts
interface ProjectSourceImportJob {
  id: string;
  projectId: string;
  sourceIds: string[];
  status: 'queued' | 'running' | 'completed' | 'partial' | 'cancelled' | 'interrupted';
  currentIndex: number;
  results: Array<{
    sourceId: string;
    status: 'pending' | 'running' | 'indexed' | 'skipped' | 'failed' | 'cancelled';
    error?: string;
  }>;
  createdAt: number;
  updatedAt: number;
}
```

字段可根据现有 domain 调整，不要求逐字一致。

### C2. Durable state

Job 至少要做到：

- Drawer 关闭后继续执行，不自动 cancel。
- Sidepanel 关闭后，只要 extension background 正常执行，任务继续。
- reopen Sidepanel / Workspace 后能恢复任务进度和逐项结果。
- Chrome MV3 service worker 被回收 / 重启后，绝不能永久保留一个假的 `running` 状态。

对于 worker restart，本阶段允许两种实现之一：

1. 自动恢复未完成 job；或
2. 将未完成 job 安全标记为 `interrupted`，提供明确“继续 / 重试失败和未完成项”。

第二种完全可接受，不要求为了自动续跑引入复杂调度系统。

### C3. Background orchestration

批处理循环必须由 background 管理：

```text
Job
→ source 1 IMPORT_PROJECT_SOURCE
→ persist result
→ source 2
→ ...
→ terminal job state
```

复用现有单 Source `IMPORT_PROJECT_SOURCE` 逻辑，不复制抓取、持久化、index pipeline。

### C4. UI

ProjectSelectDrawer：

- “加入项目”后可直接发起“导入字幕与知识库”。
- 发起 Job 后即使关闭 Drawer，Job 不取消。
- 再打开时能看到当前 Job 状态。

Workspace：

- Project Detail 能看到当前 / 最近一个相关 Import Job。
- 展示总进度：`x / total`。
- 展示逐 Source 成功 / 失败。
- 失败项可重试。
- running job 可取消。

### C5. Retry semantics

提供：

```text
Retry failed / interrupted items only
```

不能默认把已经成功 indexed 的 Source 全部重跑。

### C6. Cancellation

用户主动取消：

- 当前单 Source operation 尽力 abort。
- 未开始项标记 cancelled / pending according to chosen model。
- 已成功项保留成功，不回滚。
- Job 进入 terminal `cancelled`。

### Slice C Acceptance

至少验证：

1. Multi-P job 开始后关闭 Drawer，任务不被取消。
2. reopen UI 能恢复真实 progress。
3. 单项失败不回滚已成功项。
4. completed / partial / cancelled / interrupted 状态可持久恢复。
5. Retry 只重跑失败 / 未完成项。
6. 用户取消时当前 operation 收到 cancel，已成功项保留。
7. worker restart 后没有永久假 `running`。
8. Project / membership 在任务期间被删除时，任务安全失败对应 item，不产生越权 Knowledge。

---

## 4. Explicit Non-Goals

本阶段禁止顺手实现以下内容：

- Hybrid / semantic RAG。
- Embedding Provider / Reranker。
- Notion / Obsidian 作为一等 Source。
- `SourceType` 扩展到 note / webpage / pdf。
- Workspace 全局 Knowledge Search。
- Flashcard / Quiz / 学习进度 / 知识图谱。
- 新视频网站适配。
- Live translation overlay。
- 大规模 UI redesign。
- 重写现有 Project / Knowledge / Conversation architecture。

如果实现当前三项时发现这些能力“以后会需要”，只保留干净扩展点，不在本阶段实现。

## 5. Recommended Implementation Order

严格按以下顺序：

```text
A1 Project lifecycle
→ A2 Source membership lifecycle
→ A3 Conversation lifecycle
→ A4 empty state
→ Slice A tests

→ B1 readiness resolver / query
→ B2 Project summary
→ B3 Source row status + retry
→ B4 refresh / persistence
→ Slice B tests

→ C1 durable Job model + storage
→ C2 background orchestration
→ C3 cancellation / restart semantics
→ C4 ProjectSelectDrawer observer/controller
→ C5 Workspace job UI
→ C6 retry failed/interrupted
→ Slice C tests

→ full regression
```

不要把三个 Slice 同时铺开后再一起收尾。

## 6. Product Acceptance Flow

最终必须可以真实走通：

```text
安装并配置模型
→ 打开 Bilibili 多 P 课程
→ 选择多个 P 加入 Project
→ 发起字幕/Knowledge 导入
→ 关闭 Drawer
→ 在 Workspace 查看任务继续执行
→ 每个 Source 显示真实 Knowledge readiness
→ 失败 Source 可单独重试
→ Project 显示可检索数量
→ 新建 Project Conversation
→ 对 Project 提问并得到 trusted citation
→ 从 Project 移除某 Source
→ 后续检索不再读取该 membership
→ rename / delete Conversation
→ rename / edit / delete Project
```

## 7. Test Requirements

每个 Slice 都补聚焦测试，不只依赖最终全量测试。

至少覆盖：

- Workspace CRUD interaction tests。
- stale selection / deletion race tests。
- Project Source readiness aggregation tests。
- failed → retry → ready state transition。
- shared Source membership semantics。
- durable import job repository / storage tests。
- Drawer close does not cancel job。
- job restore after UI remount。
- worker-restart reconciliation semantics。
- partial failure + retry only failed items。
- cancellation preserves completed items。
- membership revoked / Project deleted during import。

最终必须通过：

```text
npm run compile
npm test
npm run build
git diff --check
```

并建议进行真实 Chrome MV3 手工验收：

- 普通单视频 Project。
- Bilibili 多 P 课程。
- 至少制造一次单项导入失败并重试。
- 任务运行时关闭 / 重开 Drawer 和 Workspace。

## 8. Done Definition

只有同时满足以下条件才算完成：

1. Workspace 能完整管理 Project / Source membership / Conversation 生命周期。
2. 用户能够一眼判断每个 Source 是否真正可被 Agent 检索。
3. 批量导入任务不再依附 Drawer 生命周期。
4. 失败状态都有明确恢复路径。
5. 已有 transcript / ASR / translate / chat / citation / Project scope / MCP 功能无回归。
6. 全量 compile / test / build / diff-check 通过。
7. 不实施第 4 节 Non-Goals。
8. 不创建 git commit；等待人工验收后再提交。
