# vSub Agent Implementation Roadmap

> Status: Draft 0.1  
> Last updated: 2026-09-13  
> Product source of truth: `docs/product-spec.md`  
> Architecture source of truth: `docs/architecture.md`

## 1. Goal

本路线图负责把 Project 化 MVP 从当前代码演进到可交付状态。

主线：

```text
Data Foundation
→ Project / Source
→ Scoped Knowledge
→ Conversation Scope
→ Agent Context + Citation
→ Workspace
→ Bilibili Multi-P
→ MVP Integration
```

实施原则：每个阶段都必须形成可独立验证的结果，再进入下一阶段。

## 2. Current Baseline

当前已经可复用：

- YouTube / Bilibili / 通用字幕抓取。
- ASR。
- 字幕搜索、跳转、翻译和导出。
- 持久化 Conversation / Message。
- IndexedDB 基础层。
- `KnowledgeDocument / KnowledgeChunk` 与词法检索。
- Chat Port 与 Agent tool loop。
- MCP 与写操作确认。
- 独立 Options 页面。

当前 Project 化的主要缺口：

- 没有 Project / Source / ProjectSource。
- Knowledge 仍按 video/global 平铺。
- Conversation 没有 `projectIds` scope。
- Workspace 页面不存在。
- Chat 强依赖当前 `tabId`。
- Citation 只有 `CueRef`，无法表达跨 Project / Source 引用。
- Bilibili 多 P 尚未映射到 Project + Sources。

## 3. Delivery Phases

```text
P0  DB v3 + Migration Foundation
P1  Project / Source Domain
P2  Source-owned Knowledge + Scoped Retrieval
P3  Conversation Project Scope
P4  Agent Context + Structured Citation
P5  Workspace MVP
P6  Sidepanel Project Integration
P7  Bilibili Multi-P
P8  MVP Integration & Hardening
```

依赖关系：

```text
P0
├── P1
│   ├── P2
│   │   └── P4
│   └── P3
│       └── P4
└───────────┘
            ↓
           P5
            ↓
           P6
            ↓
           P7
            ↓
           P8
```

## 4. P0 — DB v3 + Migration Foundation

### 目标

先把新的持久化结构和迁移机制建立起来，保证后续每个功能都建立在稳定数据模型上。

### 主要改动

#### 4.1 IndexedDB schema

`DB_VERSION: 2 → 3`。

新增 stores：

```text
projects
sources
projectSources
meta
```

新增 / 调整 indexes：

```text
projects.by_updatedAt
sources.by_canonicalKey (unique)
sources.by_updatedAt
projectSources.by_projectId
projectSources.by_sourceId
conversations.by_projectId (multiEntry)
knowledgeDocuments.by_sourceId
knowledgeChunks.by_sourceId
```

`db.ts` 的 index 定义改为显式 `keyPath + options`，支持 `multiEntry` 和 `unique`。

#### 4.2 Data migration framework

新增可重试的数据迁移版本：

```text
meta:dataMigrationVersion
```

schema upgrade 只负责建 store/index；数据迁移放在 repository / migration 模块中执行。

建议新增：

```text
src/core/migrations/
└── project-v1.ts
```

### 验收

- 空数据库可以正常创建 v3 schema。
- v2 数据库升级后原有 Conversation / Transcript / Knowledge 仍可读取。
- 升级中断后再次打开可以继续完成。
- migration 重复执行结果一致。
- `npm run compile`、相关 DB tests 通过。

## 5. P1 — Project / Source Domain

### 目标

建立 Project、Source 和 membership，先把“资料属于哪个学习项目”这件事跑通。

### 主要改动

新增：

```text
src/core/repositories/projects.ts
src/core/repositories/sources.ts
```

核心能力：

```text
createProject
renameProject
listProjects
deleteProject

upsertVideoSource
addSourceToProject
removeSourceFromProject
listProjectSources
listSourceProjects
```

视频 Source 使用稳定 `canonicalKey` 去重。

### Messaging

新增请求：

```text
GET_PROJECTS
GET_PROJECT
CREATE_PROJECT
UPDATE_PROJECT
DELETE_PROJECT
GET_PROJECT_SOURCES
ADD_VIDEO_TO_PROJECT
REMOVE_SOURCE_FROM_PROJECT
GET_SOURCE_PROJECTS
```

### Sidepanel 最小入口

这一阶段只提供最小可验证入口：

```text
当前视频
→ 加入 Project
→ 选择已有 Project / 新建 Project
```

不在本阶段制作完整 Workspace。

### 验收

- 可以创建、重命名、删除 Project。
- 当前视频可以加入 Project。
- 同一视频重复加入同一 Project 不生成重复 membership。
- 同一 Source 可以同时属于两个 Project。
- 重启扩展后数据仍存在。

## 6. P2 — Source-owned Knowledge + Scoped Retrieval

### 目标

把现有全局知识库改造成 Source-owned Knowledge，并使 Project scope 在数据层生效。

### 主要改动

`KnowledgeDocument` 增加：

```text
sourceId
```

`KnowledgeChunk` 增加：

```text
sourceId
```

索引入口从：

```text
video → KnowledgeDocument
```

调整为：

```text
Source + Transcript → KnowledgeDocument
```

### Scoped retrieval

替换核心接口：

```text
searchKnowledgeChunks(query, limit)
```

为：

```text
searchKnowledge(query, { projectIds }, limit)
```

执行链：

```text
projectIds
→ ProjectSource
→ allowed sourceIds
→ chunks
→ lexical score
→ KnowledgeHit[]
```

### Existing knowledge migration

旧全局 Knowledge：

```text
旧 videoKey
→ Source
→ 系统迁移 Project「已有知识库」
→ ProjectSource
→ document.sourceId
→ chunk.sourceId
```

### Auto-index

调整 `auto-index.ts`：

```text
字幕更新
→ 是否存在对应 Source
→ Source 是否属于 Project
→ 刷新 Knowledge
```

### 验收

- Project A 只能检索 A 关联 Source。
- Project B 的独有内容不会出现在 A 的查询结果中。
- 同一 Source 属于 A、B 时，两边均可检索。
- Knowledge 只存一份。
- 删除一个 membership 不影响其他 Project。
- 旧知识库可迁移且内容仍可检索。

## 7. P3 — Conversation Project Scope

### 目标

让 Conversation 成为 Agent knowledge scope 的持久化来源。

### Model

Conversation 增加：

```ts
projectIds: string[];
```

旧 `scope: 'video' | 'global'` 进入兼容迁移阶段。

### Repository

新增能力：

```text
setConversationProjects
addConversationProject
removeConversationProject
```

Project 删除时：

```text
所有 Conversation.projectIds 自动移除该 projectId
```

### Messaging

`CREATE_CONVERSATION` 支持：

```text
projectIds?: string[]
video?: VideoRef
```

`UPDATE_CONVERSATION` 可以修改 Project scope。

### 验收

- Conversation 可以连接 0、1、多个 Project。
- 重开会话后 scope 正确恢复。
- 删除 Project 后历史 Conversation 仍存在，只移除对应 scope。
- 旧 video/global Conversation 可无损读取。

## 8. P4 — Agent Context + Structured Citation

### 目标

让 Agent 同时支持 Sidepanel 的当前视频上下文和 Workspace 的 Project-only 对话，并持久化可靠引用。

### 8.1 Chat protocol

调整：

```ts
send.tabId: number → tabId?: number
attach.tabId: number → tabId?: number
```

`sessionId` 成为 durable Conversation 的核心标识。

### 8.2 Agent context resolver

新增类似：

```text
resolveAgentExecutionContext()
```

流程：

```text
Conversation
→ projectIds
→ optional tabId
→ optional current video
→ AgentExecutionContext
```

### 8.3 Tool surface

有视频时提供：

```text
get_video_info
search_transcript
get_transcript
seek_video
```

有 Project scope 时提供：

```text
search_project_knowledge
get_knowledge_chunk
```

继续拼接 MCP tools。

### 8.4 Citation

新增统一 `MessageReference`。

retrieval tool 执行时：

```text
KnowledgeHit
→ turn reference registry
→ assistant message.references
```

UI 引用基于结构化 references 渲染。

### 验收

- Workspace 无 `tabId` 时可以正常聊天。
- Sidepanel 有 `tabId` 时继续可以 seek / transcript search。
- Project 对话只能检索 Conversation scope。
- 多 Project 回答可以包含不同 Source 的引用。
- 视频引用可保留时间范围。
- references 重开会话后仍存在。

## 9. P5 — Workspace MVP

### 目标

新增统一 Project / Conversation Agent 页面。

### Entry point

新增：

```text
src/entrypoints/workspace/
├── index.html
├── main.tsx
├── App.tsx
└── ...
```

### 第一版布局

```text
┌───────────────┬──────────────────────────────┐
│ Projects      │                              │
│ Conversations │          Chat                │
│               │                              │
│               │  [Project A] [Project B]     │
│               │                              │
└───────────────┴──────────────────────────────┘
```

核心功能：

- Project 列表。
- Project detail。
- Source 列表。
- Conversation 列表。
- 新建 Conversation。
- 选择 1..N Project。
- 对话。
- Citation 展示。

### 复用

优先抽取并复用：

- Chat message rendering。
- MarkdownMessage。
- tool call UI。
- Conversation history hooks 中可复用部分。

### 验收

- 打开 `workspace.html` 即可管理 Project。
- 可以新建单 Project / 多 Project Conversation。
- 对话无当前视频 tab 也可工作。
- 关闭页面再打开后完整恢复。

## 10. P6 — Sidepanel Project Integration

### 目标

让 Sidepanel 成为“当前视频 → Project”的自然入口。

### 主要 UI

当前视频区域增加：

```text
加入 Project
已属于：Vue3 教程 / 前端基础
```

Conversation 区域显示当前 scope：

```text
当前视频
+ [Vue3 教程]
```

允许从 Sidepanel：

- 把视频加入 Project。
- 创建 Project。
- 查看当前视频所属 Projects。
- 给当前 Conversation 增减 Project scope。
- 打开 Workspace。

### Knowledge UI 调整

现有字幕页中的：

```text
存入库
搜索知识库
```

调整为 Project 语义，避免继续暴露“全局知识库”概念。

### 验收

- 用户从当前视频两步内可以加入 Project。
- 加入后 Project 对话立即可检索该 Source。
- Sidepanel 当前视频能力无回归。

## 11. P7 — Bilibili Multi-P

### 目标

把 Bilibili 多 P 课程自然映射到 Project + Sources。

### Capture metadata

新增多 P metadata 获取：

```ts
interface VideoPart {
  video: VideoRef;
  title: string;
  url: string;
  index: number;
}
```

### Flow

```text
当前 Bilibili 多 P
→ 检测 parts
→ 创建 / 选择 Project
→ 选择 P
→ 批量创建 Source memberships
→ 获取字幕
→ 建索引
→ Project 可问答
```

### Operation progress

批量流程复用 operation：

```text
queued
running x / total
completed / partial failed / cancelled
```

每个 P 独立记录结果。

### 验收

- 能识别当前多 P 列表。
- 可选择部分或全部 P。
- 每个 P 是独立 Source。
- 每个 P 引用可以跳到对应 URL / 时间点。
- 一个 P 失败不会回滚其他成功 P。

## 12. P8 — MVP Integration & Hardening

### 目标

完成 Product Spec 的 MVP Acceptance，并解决跨模块边界问题。

### Integration matrix

至少验证：

| 场景 | 验证点 |
| --- | --- |
| YouTube 单视频 | 加 Project、检索、citation |
| Bilibili 单 P | 加 Project、检索、citation |
| Bilibili 多 P | 批量加入、跨 P 检索 |
| 无字幕视频 | ASR → Source Knowledge |
| 单 Project Conversation | scope 隔离 |
| 多 Project Conversation | 跨 Project retrieval |
| Workspace 无活动视频 | Agent 正常工作 |
| Sidepanel 当前视频 | transcript / seek / ASR / translate |
| 删除 Project | membership / Conversation scope / GC |
| worker 重启 | durable state 恢复 |
| v2 → v3 | migration |

### Regression

必须保持：

- 字幕抓取。
- ASR。
- 翻译。
- 字幕跳转。
- 会话历史。
- MCP。
- 导出。
- Provider 配置。

### 最终检查

```text
npm run compile
npm test
npm run build
git diff --check
```

并进行真实 Chrome 手工验收。

## 13. Recommended Implementation Order

实际编码按以下顺序：

```text
1. db.ts v3 schema abstraction
2. migration framework
3. projects repository
4. sources / projectSources repository
5. messaging for Project / Source
6. minimal Sidepanel “加入 Project”
7. knowledge sourceId migration
8. scoped retrieval
9. conversation projectIds
10. optional-tab Chat protocol
11. AgentExecutionContext
12. structured MessageReference
13. project-aware tools
14. Workspace shell
15. Workspace conversations
16. Workspace Project detail / sources
17. Sidepanel scope UI cleanup
18. Bilibili Multi-P
19. integration / migration / browser validation
```

这个顺序优先固定共享数据边界，再做 UI。

## 14. Phase Gate Rules

每个阶段进入下一阶段前必须满足：

1. 当前阶段 Acceptance Criteria 全部通过。
2. 聚焦测试通过。
3. `npm run compile` 通过。
4. 涉及 manifest / entrypoint 时运行 `npm run build`。
5. 共享数据模型变更必须补 migration test。
6. repository scope 相关逻辑必须有隔离测试。

完整 `npm test` 至少在 P2、P4、P5、P7、P8 结束时运行一次。

## 15. First Development Slice

第一批代码只做：

```text
P0 + P1 基础部分
```

即：

```text
DB v3
+ migration framework
+ Project repository
+ Source / ProjectSource repository
+ Project / Source messaging
+ 最小“当前视频加入 Project”入口
```

这一批完成后，用户已经可以真正创建 Project 并往里面加入视频，同时不会提前碰 Agent 和 Workspace 的复杂联动。

完成标准：

- 数据结构稳定。
- Project CRUD 可用。
- 视频 Source 去重正确。
- 一个 Source 可属于多个 Project。
- reload / worker restart 后恢复。
- 旧数据保持完整。

## 16. Document Relationship

```text
docs/product-spec.md
    ↓
What / Why / Acceptance

docs/architecture.md
    ↓
System model / storage / protocol / migration

docs/implementation-roadmap.md
    ↓
Phases / order / delivery gates
```

本路线图中的实现细节受 `architecture.md` 约束；产品范围和验收目标受 `product-spec.md` 约束。
