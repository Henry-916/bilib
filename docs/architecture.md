# vSub Agent Architecture

> Status: Draft 0.1  
> Last updated: 2026-09-13  
> Product source of truth: `docs/product-spec.md`  
> Scope: Project 化 MVP 的技术架构

## 1. Architecture Goal

本架构将现有 vSub Agent 从“当前视频 + 全局知识库”演进为：

```text
当前视频上下文
        ↓
Project / Source
        ↓
Project-scoped Knowledge
        ↓
Conversation Scope
        ↓
Agent Retrieval + Citation
        ↓
Sidepanel / Workspace
```

演进原则是复用当前已经稳定的字幕抓取、ASR、翻译、MCP、会话持久化和 IndexedDB 基础设施，只调整 Project、Source、Conversation、Knowledge 与 Agent Context 之间的关系。

## 2. Current Architecture Baseline

当前主要运行链路：

```text
Web Page
  ↓
content.ts / injected.ts / relay.content.ts
  ↓
background.ts
  ├── capture / ASR / translation
  ├── chat orchestration
  ├── MCP runtime
  └── storage routing
        ↓
chrome.storage.local + IndexedDB
        ↓
sidepanel / options
```

当前关键事实：

- `chrome.storage.local`
  - 保存 Settings。
  - 保存带 30 条 LRU 上限的字幕缓存。
- IndexedDB `vsub-agent` 当前版本为 `DB_VERSION = 6`。
- IndexedDB 已有 stores：
  - `conversations`
  - `messages`
  - `transcripts`
  - `knowledgeDocuments`
  - `knowledgeChunks`
- `Conversation` 当前只有 `video | global` 两种 scope。
- `KnowledgeDocument` 当前以 `videoKey` 为核心身份。
- `KnowledgeChunk` 当前通过 `documentId` 关联文档。
- `searchKnowledgeChunks()` 当前扫描整个知识库后打分。
- `ChatPortCommand.send` 当前强依赖 `tabId`。
- `runCommand()` 当前必须先 probe 当前标签页视频，因此无法直接承载没有活动视频的 Workspace 对话。
- `ToolContext` 当前同时承载播放器和知识库工具所需上下文。
- `ConversationMessage.references` 当前只支持 `CueRef[]`，无法表达跨 Project / Source 的知识引用。

这些现状决定了 Project 化的核心改造集中在数据模型、聊天上下文、检索 scope 和引用模型四个区域。

## 3. Target System Overview

目标模块关系：

```text
┌──────────────────────┐     ┌──────────────────────┐
│      Sidepanel       │     │      Workspace       │
│ 当前视频 / 边看边问   │     │ Project / 跨项目对话 │
└──────────┬───────────┘     └──────────┬───────────┘
           │                            │
           └────────────┬───────────────┘
                        ↓
              ┌──────────────────┐
              │ background.ts    │
              │ orchestration    │
              └────────┬─────────┘
                       │
          ┌────────────┼────────────┐
          ↓            ↓            ↓
   Project Domain   Agent Context   MCP / Capture
          │            │
          ↓            ↓
   IndexedDB       Retrieval Tools
          │            │
          └──────┬─────┘
                 ↓
         Structured References
```

background service worker 继续承担跨 context 协调和流式任务宿主，但持久用户资产全部以 IndexedDB / `chrome.storage.local` 为准。

## 4. Core Data Model

### 4.1 Project

Project 是用户层面的长期学习空间。

```ts
interface Project {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
}
```

存储：IndexedDB `projects`。

索引：

- `by_updatedAt`

### 4.2 Source

Source 表示一份可复用的原始学习资料。

MVP 首先支持视频 Source。

```ts
type SourceType = 'video';

interface Source {
  id: string;
  type: SourceType;
  canonicalKey: string;
  title: string;
  url: string;
  video?: VideoRef;
  createdAt: number;
  updatedAt: number;
}
```

视频 `canonicalKey` 使用稳定身份：

```text
video:youtube:<vid>
video:bilibili:<vid>
video:generic:<vid>
```

同一视频只保存一份 Source 实体。

存储：IndexedDB `sources`。

索引：

- `by_canonicalKey`，unique
- `by_updatedAt`

### 4.3 ProjectSource

Project 与 Source 使用显式 membership 关系：

```ts
interface ProjectSource {
  id: string;          // `${projectId}:${sourceId}`
  projectId: string;
  sourceId: string;
  addedAt: number;
}
```

这样同一个视频可以加入多个 Project，同时复用同一份 Transcript 和 Knowledge 索引。

关系：

```text
Project A ─┐
           ├─ ProjectSource ─→ Source X
Project B ─┘
```

存储：IndexedDB `projectSources`。

索引：

- `by_projectId`
- `by_sourceId`

### 4.4 Transcript

现有 `transcripts` store 继续作为 durable transcript 层。

现有：

```ts
StoredTranscriptRecord {
  id
  videoKey
  lang
  kind
  transcript
  updatedAt
  originalFingerprint
}
```

Project 化不复制 Transcript。Source 通过 `videoRef / canonicalKey` 找到对应 Transcript。

`chrome.storage.local` 中的 30 条字幕继续作为快速、有限缓存；IndexedDB transcript 记录作为后续索引与翻译等持久能力的 durable 数据源。

### 4.5 KnowledgeDocument

目标模型：

```ts
interface KnowledgeDocument {
  id: string;
  sourceId: string;
  title: string;
  lang?: string;
  transcriptRecordId?: string;
  transcriptVersion?: string;
  status: 'indexed' | 'failed';
  cuesCount: number;
  chunksCount: number;
  createdAt: number;
  updatedAt: number;
  errorMessage?: string;
}
```

KnowledgeDocument 归属于 Source，而不是直接归属于 Project。

原因：同一 Source 被多个 Project 使用时，索引只生成一次。

### 4.6 KnowledgeChunk

```ts
interface KnowledgeChunk {
  id: string;
  documentId: string;
  sourceId: string;
  chunkIndex: number;
  content: string;
  fromMs: number;
  toMs: number;
  cueIndices: number[];
}
```

存储：继续使用 `knowledgeChunks`。

新增索引：

- `by_documentId`
- `by_sourceId`

### 4.7 Conversation

Conversation 的核心变化是从单一 `video | global` scope 升级为显式 Project scope。

```ts
interface Conversation {
  id: string;
  title: string;
  projectIds: string[];
  video?: VideoRef | null;
  videoKey?: string | null;
  createdAt: number;
  updatedAt: number;
  status: 'active' | 'archived' | 'deleted';
}
```

语义：

```text
projectIds = []
→ 当前视频 / 普通对话

projectIds = [A]
→ 单 Project 对话

projectIds = [A, B]
→ 跨 Project 对话
```

`video` 继续保留，用于 Sidepanel 创建的当前视频会话与历史兼容。

`scope: 'video' | 'global'` 在迁移完成后退出主模型。

### 4.8 MessageReference

现有 `CueRef[]` 无法表示 Project 知识引用，目标统一为：

```ts
interface MessageReference {
  id: string;
  kind: 'video';
  projectId?: string;
  sourceId: string;
  documentId?: string;
  chunkId?: string;
  title: string;
  url: string;
  fromMs?: number;
  toMs?: number;
  excerpt?: string;
}
```

`ConversationMessage.references` 迁移为：

```ts
references?: MessageReference[];
```

MVP 的引用 UI 以结构化 source card / timestamp chip 为准，引用元数据来自 retrieval tool，而不是依赖模型自行生成 URL 或时间戳。

## 5. IndexedDB Target Schema

下一次 Project 化 schema migration 将数据库版本从 `2` 提升到 `3`。

目标 stores：

| Store | 作用 | 关键索引 |
| --- | --- | --- |
| `projects` | Project | `by_updatedAt` |
| `sources` | 全局 Source 实体 | `by_canonicalKey`, `by_updatedAt` |
| `projectSources` | Project ↔ Source membership | `by_projectId`, `by_sourceId` |
| `conversations` | Conversation | `by_videoKey`, `by_projectId` multiEntry |
| `messages` | 会话消息 | `by_conversationId` |
| `transcripts` | durable transcript | `by_videoKey` |
| `knowledgeDocuments` | Source 索引文档 | `by_sourceId`, 保留旧 `by_videoKey` 迁移兼容 |
| `knowledgeChunks` | 检索 chunk | `by_documentId`, `by_sourceId` |

当前 `db.ts` 的 index 定义通过名称推导 keyPath，只适合现有简单索引。v3 应把 store definition 改为显式配置：

```ts
interface IndexDefinition {
  name: string;
  keyPath: string | string[];
  options?: IDBIndexParameters;
}
```

这样才能正确创建 `projectIds` 的 `multiEntry` 索引和 unique `canonicalKey`。

## 6. Storage Ownership

数据归属固定为：

| 数据 | 存储 |
| --- | --- |
| Settings / Provider / UI 偏好 | `chrome.storage.local` |
| 有上限的当前字幕缓存 | `chrome.storage.local` |
| Project | IndexedDB |
| Source / ProjectSource | IndexedDB |
| Conversation / Message | IndexedDB |
| Durable Transcript | IndexedDB |
| KnowledgeDocument / Chunk | IndexedDB |
| MCP runtime token / OAuth runtime state | 现有 MCP runtime storage |

Sidepanel 与 Workspace 共享同一个 extension origin，因此直接共享同一个 IndexedDB。

所有 Project / Source / Conversation mutation 仍通过 background request router 进行，UI 不直接各自实现写入逻辑。

读取也优先通过 repository + background request contract，避免 Sidepanel 和 Workspace 各自复制查询规则。

## 7. Domain Repositories

目标 repository 层：

```text
src/core/repositories/
├── projects.ts
├── sources.ts
├── conversations.ts
├── transcripts.ts
└── knowledge.ts
```

建议职责：

### `projects.ts`

- create / rename / list / delete Project
- 查询 Project 基本信息

### `sources.ts`

- upsert Source by `canonicalKey`
- add Source to Project
- remove Source from Project
- list Project Sources
- 查询 Source 所属 Projects
- 清理失去所有 Project membership 的孤立 Source 及其 Knowledge

### `knowledge.ts`

- 根据 Source + Transcript 建索引
- 按 Source 删除索引
- scoped search
- citation metadata 构建

### `conversations.ts`

- 保留现有消息持久化行为
- 增加 `projectIds` 更新
- Project 删除时清理 Conversation scope 中对应 project id

## 8. Project-scoped Retrieval

目标检索流程：

```text
query + conversation.projectIds
          ↓
ProjectSource lookup
          ↓
allowedSourceIds
          ↓
KnowledgeChunk candidates
          ↓
lexical scoring
          ↓
KnowledgeHit[]
          ↓
Agent tool result + MessageReference[]
```

MVP 继续使用现有词法评分逻辑，不在本阶段引入远程 embedding 或独立向量数据库。

接口目标：

```ts
interface KnowledgeSearchScope {
  projectIds: string[];
}

interface KnowledgeHit {
  chunk: KnowledgeChunk;
  score: number;
  source: Source;
  projectIds: string[];
  reference: MessageReference;
}

searchKnowledge(query, scope, limit): Promise<KnowledgeHit[]>
```

实现上优先通过 `projectSources.by_projectId` 得到允许的 `sourceId`，再通过 `knowledgeChunks.by_sourceId` 获取候选集合。

这样 Project scope 在 repository 层即被执行，Agent 无法通过 prompt 或模型参数绕过 scope。

### 8.1 Hybrid RAG（P10）

`search_knowledge` 可选混合检索；默认仍为词法检索，完全本地。

```text
query + conversation.projectIds
   ├─ searchKnowledge（词法，原样不变）──────────────┐
   └─ query embedding → searchKnowledgeSemantic ─────┤  同一 scoped read：membership/Source/Document/Chunk 校验后才看向量
                                                     ↓
                     relevance gate（相似度下限 / 词法覆盖率）
                                                     ↓
                     RRF（k=60，确定性 tie-break，按 chunk id 去重）
                                                     ↓
                     getKnowledgeHitsInScope：逐 id 走 get_knowledge_chunk 同一校验，重建 MessageReference
```

- **向量只是 chunk 的附属索引**：`knowledgeVectors`（IndexedDB v4 新增，v5 增加 `by_identity` 索引，v6 复跑幂等 schema 创建以修复开发期残缺的 v5 库，key = chunkId）记录 `profileKey`（endpoint + model + dimensions，不含 API key）与 `contentHash`（标题 + chunk 文本）。查询时两者任一不匹配即视为 stale，不参与排序。
- **失效**：Knowledge 重建保留文本未变 chunk 的向量、删除变化/消失者；删除文档、Source 最后一个 membership、Project 删除导致的孤儿 Source、清空知识库都在同一事务删向量。membership 变化不删共享 Source 的向量，scope 在查询时判定。
- **退化**：未配置 / embedding 失败或超时 / scope 内无 fresh 向量 → 结果与 `searchKnowledge(query, scope, limit)` 完全一致。部分缺失时仍跑 hybrid，无向量 chunk 只能经词法通道进入，且不受词法覆盖率门槛过滤（与纯词法结果一致）。
- **语义索引构建**：幂等、可恢复——每次读取缺失/过期 chunk，分批 embedding，逐批提交；失败或取消保留已提交部分。Knowledge 写入后（仅 Hybrid 开启且已配置）防抖触发增量构建。每批 embedding 前重新读取已保存设置，设置变更时立即取消不再允许的任务（关闭 Hybrid、服务地址或模型变更），排队的补跑同样受此约束。状态统计只读索引键，不反序列化向量。语义索引状态与 Knowledge readiness 相互独立。
- **范围**：Workspace 的 Project Knowledge Explorer 与统一搜索保持词法。
- **评估**：`npm run eval:retrieval:hybrid` 用确定性概念 embedding fixture 在 `retrieval-eval-v1` 上对比词法与混合检索（`src/eval/retrieval/retrieval-eval-v1-hybrid-fixture.json`）；真实 Provider 的阈值与效果需实机验收。

## 9. Agent Context Model

当前 `runCommand()` 先 probe `tabId`，这会阻止 Workspace 独立对话。

目标将“当前页面上下文”和“Project scope”拆开：

```ts
interface AgentExecutionContext {
  conversationId?: string;
  projectIds: string[];
  activeVideo?: {
    tabId: number;
    video: VideoInfo;
    transcript: Transcript | null;
    currentMs: number;
  };
}
```

Context 解析流程：

```text
Chat command
   ↓
load Conversation
   ↓
resolve projectIds from durable Conversation
   ↓
optional tabId
   ↓
optional activeVideo probe
   ↓
AgentExecutionContext
```

重要原则：Project scope 由 background 从持久化 Conversation 读取，不能直接信任 UI 在单次 chat message 中传入任意 `projectIds`。

## 10. Chat Protocol Evolution

当前：

```ts
{ type: 'send'; tabId: number; sessionId?: string; ... }
```

目标：

```ts
{
  type: 'send';
  sessionId: string;
  tabId?: number;
  text: string;
  turnId?: string;
  attachments?: ChatAttachment[];
}
```

Workspace 可以没有 `tabId`。

Sidepanel 继续传当前 `tabId`，从而启用当前视频能力。

`attach` 同样允许 Workspace：

```ts
{ type: 'attach'; sessionId: string; tabId?: number }
```

## 11. Dynamic Agent Tool Surface

工具根据当前 execution context 暴露。

### 有 activeVideo

可用：

- `get_video_info`
- `search_transcript`
- `get_transcript`
- `seek_video`（存在 `tabId` 时）

### Conversation 有 Project scope

可用：

- `search_project_knowledge`
- `get_knowledge_chunk`

### 配置 MCP

继续追加 MCP tools，并沿用现有写操作确认机制。

最终 tool surface：

```text
Video tools
+ Project knowledge tools
+ MCP tools
```

`ToolContext` 应拆为明确的可选上下文，而不是继续假设每个 Agent turn 都有当前视频。

## 12. Citation Flow

引用链路：

```text
KnowledgeChunk
   ↓
KnowledgeHit
   ↓
MessageReference
   ↓
Agent turn reference registry
   ↓
ConversationMessage.references
   ↓
Sidepanel / Workspace citation UI
```

retrieval tool 返回给模型的文本中同时带稳定引用标识，例如：

```text
[ref:chunk-id]
Project: Vue3
Source: P4 computed
Time: 08:42-09:31
Content: ...
```

Agent runtime 在执行 retrieval tool 时同步收集对应 `MessageReference`。

最终 assistant message 持久化时写入这一 turn 实际检索得到的 references。UI 使用结构化 references 生成来源卡片和跳转按钮。

MVP 先保证“回答附带可靠来源集合”；更细粒度的句子级 inline citation 可在后续增强。

## 13. Sidepanel / Workspace Boundary

### Sidepanel

负责当前浏览器学习现场：

```text
current tab
→ video
→ transcript
→ ask / seek / translate / ASR
→ add to Project
```

Project 相关 UI 保持轻量：

- 加入 Project
- 查看当前视频已属于哪些 Project
- 当前 Conversation 的 Project scope

### Workspace

新增入口：

```text
src/entrypoints/workspace/
├── index.html
├── main.tsx
└── App.tsx
```

负责：

```text
Project list
→ Project detail / Sources
→ Conversation list
→ Agent chat
→ Project scope selector
```

Workspace 与 Sidepanel 复用同一 repository contract、Chat Port 协议、消息渲染组件和 Agent runtime。

## 14. UI State Synchronization

IndexedDB 是唯一 durable truth。

Sidepanel / Workspace 的同步采用：

```text
mutation request
→ background transaction
→ success response
→ DATA_CHANGED event
→ interested UI refetches
```

`DATA_CHANGED` 只作为实时刷新提示；页面重新打开或 service worker 重启后均通过 repository 重新读取 durable state。

建议事件：

```ts
type DomainChangedEvent =
  | { entity: 'project'; id: string }
  | { entity: 'source'; id: string }
  | { entity: 'conversation'; id: string }
  | { entity: 'knowledge'; sourceId: string };
```

## 15. Bilibili Multi-P Flow

多 P 在产品层是一个 Project 下多个 Source。

技术链路：

```text
current Bilibili video
→ fetch page / API multi-P metadata
→ Part[]
→ user selects parts
→ upsert Source for each part
→ create ProjectSource memberships
→ acquire transcript for each accessible part
→ index Source knowledge
```

每个 P 必须拥有自己的稳定 `VideoRef`、URL 和时间轴。

批量导入使用 operation 状态上报：

```text
queued → running → completed / failed / cancelled
```

单个 P 失败只记录该 Source 的失败状态，已成功加入的其他 Source 保持可用。

## 16. Auto-index Semantics

现有 `knowledgeBase.autoIndex` 的语义调整为：

```text
字幕被抓取 / 更新
→ 查询该视频是否已经对应 Source
→ Source 是否属于至少一个 Project
→ 是：自动刷新 Knowledge
→ 否：只保存 Transcript
```

这样自动索引继续帮助已纳入 Project 的内容保持最新，同时避免重新产生无 Project 归属的全局知识。

Sidepanel 原来的“存入库”入口演进为“加入 Project”。

## 17. Migration From Current Model

### 17.1 Schema migration

`DB_VERSION 2 → 3`：

1. 创建 `projects`。
2. 创建 `sources`。
3. 创建 `projectSources`。
4. 为现有 stores 增加新索引。
5. Conversations 增加 `projectIds` 兼容字段。

### 17.2 Existing Conversations

现有 conversation：

```text
scope = video
→ projectIds = []
→ 保留 video / videoKey

scope = global
→ projectIds = []
```

旧历史会话继续可读。

### 17.3 Existing Knowledge

当前已有 `KnowledgeDocument` 使用 `videoKey`，已有 chunk 使用 `documentId`。

迁移策略：

1. 若数据库中存在旧 KnowledgeDocument，创建一个系统迁移 Project：`已有知识库`。
2. 每个旧 `videoKey` 生成或复用一个 Source。
3. 建立 `已有知识库 ↔ Source` membership。
4. 为旧 KnowledgeDocument 写入 `sourceId`。
5. 为其 chunks 写入相同 `sourceId`。
6. 保留原 document / chunk id，避免无意义重建索引。

这个迁移是一次性的用户数据保全措施；迁移完成后的新内容按正常 Project 流程进入系统。

### 17.4 Migration Safety

迁移必须满足：

- 幂等。
- 中断后再次启动可以继续。
- 不删除现有 transcript / conversation / message。
- 旧知识库 chunk 内容不重新生成即可完成归属迁移。
- migration 完成状态持久化记录。

建议新增 `meta` store 保存数据迁移版本：

```ts
{ id: 'dataMigrationVersion', value: 1 }
```

IndexedDB `DB_VERSION` 负责 schema；`dataMigrationVersion` 负责可重试的数据迁移。

## 18. Delete Semantics

### 删除 Project

一个 transaction / coordinated mutation 完成：

1. 删除 Project。
2. 删除其 ProjectSource memberships。
3. 从 Conversation `projectIds` 中移除该 Project。
4. Source 若仍属于其他 Project，完整保留。
5. Source 若失去全部 membership，删除 Source 及对应 KnowledgeDocument / KnowledgeChunk。

Transcript 作为视频级缓存与 durable 内容，不随 Project 删除。

### 从 Project 移除 Source

只删除对应 membership；最后一个 membership 消失时执行 Source knowledge garbage collection。

## 19. Module Mapping

现有模块与目标职责：

| 当前模块 | 目标变化 |
| --- | --- |
| `src/core/db.ts` | 升级 schema/index 描述能力与 v3 stores |
| `src/core/repositories/conversations.ts` | 加入 Project scope |
| `src/core/repositories/transcripts.ts` | 基本保持 |
| `src/core/repositories/knowledge.ts` | 从 video/global 变为 Source + scoped retrieval |
| `src/core/auto-index.ts` | 按 Source membership 决定刷新 |
| `src/core/messaging.ts` | 新 Project/Source 请求、Chat optional tabId、统一 reference |
| `src/entrypoints/background.ts` | 增加 domain orchestration 与 Workspace chat context |
| `src/llm/tools.ts` | 拆分 video / project knowledge context |
| `src/llm/agent.ts` | 收集结构化 retrieval references |
| `src/entrypoints/sidepanel/` | 加入 Project 与 scope 轻量 UI |
| `src/entrypoints/workspace/` | 新增完整 Workspace |
| `src/entrypoints/options/` | 保持全局配置职责 |

## 20. Key Architecture Decisions

### AD-01 Source 与 Project membership 分离

同一视频 Source 可以属于多个 Project，Transcript 与 Knowledge 只维护一份。

### AD-02 Knowledge 归属于 Source

Project 只定义检索范围；索引实体不随 Project 重复复制。

### AD-03 Conversation 是 scope 的持久化来源

Agent 每个 turn 的 Project 范围从 Conversation durable state 读取。

### AD-04 Workspace 不依赖当前浏览器视频

`tabId` 变为可选，Workspace 可以只基于 Project Knowledge 对话。

### AD-05 Scope enforcement 位于 repository / tool boundary

Project 检索范围在数据查询层执行，而不是只依赖 system prompt 约束模型。

### AD-06 Citation metadata 来自 retrieval system

URL、Source、时间范围由本地数据层产生并持久化，模型只负责基于这些内容组织回答。

### AD-07 background 负责协调，IndexedDB 负责事实

service worker module memory 仅保存当前运行任务和 Port 状态，不保存 Project / Source / Conversation 的唯一状态。

## 21. Technical Acceptance Criteria

架构落地完成时至少满足：

1. DB v2 用户可以无数据丢失升级到 v3。
2. 一个 Source 可以同时属于两个 Project，Knowledge 只存在一份。
3. 删除其中一个 Project 后，另一个 Project 仍能检索该 Source。
4. Conversation 连接 Project A 后，repository 层不会返回 Project B 独有 Source 的结果。
5. Workspace 在没有活动视频 tab 的情况下可以正常进行 Project 对话。
6. Sidepanel 仍可使用当前视频工具和播放器跳转。
7. Assistant message 可以持久化 Project / Source / timestamp reference。
8. 重启 sidepanel、workspace 或 service worker 后，Project、Source membership、Conversation scope 和 references 均可恢复。
9. 现有字幕抓取、ASR、翻译、MCP、导出链路保持可用。

## 22. Open Technical Questions

以下问题放到具体实现阶段决策，不阻塞当前架构：

1. Workspace 的 Project / Conversation 导航组件如何复用 Sidepanel 现有聊天组件。
2. `search_project_knowledge` 第一版是按多个 `by_sourceId` 查询，还是在知识量达到阈值后增加本地倒排索引。
3. inline citation 最终采用 Markdown marker、独立 content part，还是仅结构化 reference card；MVP 先以结构化 reference card 为稳定基线。
4. 多 P 批量抓取在 Bilibili 登录、API 限流与部分 P 无字幕时的具体重试策略。

## 23. Document Relationship

```text
docs/product-spec.md
    ↓
产品目标、用户流程、FR 与验收标准

docs/architecture.md
    ↓
数据模型、存储、Agent Context、检索、迁移与模块边界

docs/implementation-roadmap.md
    ↓
阶段拆分、依赖顺序、任务与验证计划
```

后续 `implementation-roadmap.md` 应基于本架构重写，避免继续使用旧的“全局知识库 P7”模型。
