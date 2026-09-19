# vSub Agent Product Spec

> Status: Draft 0.2  
> Last updated: 2026-09-19  
> Scope: 下一阶段 MVP  
> Purpose: 作为 vSub Agent 当前最高层产品规范，统一产品目标、核心对象、主要用户流程、功能需求与验收标准。

## 1. Product Overview

vSub Agent 是一个**面向视频学习的 AI Workspace**。

它以浏览器中的真实学习现场为入口，自动获取用户正在观看的视频、字幕和播放位置；以 Project 组织一组长期相关的学习资料；再由 Agent 基于当前视频和一个或多个 Project 进行检索、问答和知识整理，并返回可追溯到原始视频时间点的引用。

核心链路：

```text
正在观看的视频
    ↓
当前视频上下文
    ↓
Project 知识空间
    ↓
Agent 检索 / 理解 / 对话
    ↓
带来源、时间戳和可跳转引用的回答
```

核心价值：**把视频学习中的即时上下文与长期项目知识连接起来。**

## 2. Problem

在线视频学习通常以单个视频或单个分 P 为单位，但用户真正的学习目标往往跨越多个视频。

当前主要问题：

1. **视频上下文容易断裂。** 用户在当前视频中提问时，普通 AI 对话通常不知道当前播放位置，也无法自然回到原视频内容。
2. **多 P / 多视频知识彼此孤立。** 一门课程往往包含多个分 P，用户需要跨视频回忆、比较和复习，但单视频问答无法形成持续知识空间。
3. **长期学习缺少统一入口。** 用户可能同时学习多门课程，希望按项目组织资料，并在一个对话中连接一个或多个项目。
4. **回答缺少可靠来源。** 学习型问答需要知道结论来自哪个视频、哪个时间点，并能快速回到原内容核对。

vSub Agent 要解决的核心问题是：**让用户在“正在看什么”和“之前学过什么”之间保持连续上下文。**

## 3. Target Users

主要面向经常通过 Bilibili、YouTube 等在线视频学习课程、技术知识或专题内容的个人用户。

典型用户行为：

- 跟随一门多 P 课程持续学习。
- 边看视频边向 AI 提问。
- 几天后继续课程，希望 AI 能利用此前内容。
- 同时学习两门相关课程，希望跨项目比较和综合。
- 希望把学习结果继续整理到 Notion、Obsidian 等外部工具。

## 4. Product Goals

下一阶段 MVP 聚焦以下四个目标。

### G1. 建立 Project 作为长期学习单位

用户可以把一组相关视频组织到同一个 Project 中，并持续向其中添加 Source。

### G2. 打通当前视频与 Project 知识

Sidepanel 中的当前视频可以加入 Project；Agent 可以同时利用当前视频上下文与 Project 中此前保存的内容。

### G3. 提供统一的 Workspace 对话入口

用户可以在独立 Workspace 中管理 Project、查看历史 Conversation，并创建连接一个或多个 Project 的对话。

### G4. 保证知识回答可溯源

Agent 使用 Project 知识回答时，引用必须能够定位到具体 Source；视频来源应尽量定位到具体时间范围。

## 5. Success Metrics

以下指标作为 MVP 的首轮验收指标，后续根据真实使用数据调整。

| 指标 | MVP 目标 |
| --- | --- |
| 当前视频加入 Project 成功率 | ≥ 95% |
| 已入库 Source 可被 Project 检索到 | ≥ 95% |
| Project 检索结果保留 Source 信息 | 100% |
| 视频检索结果保留时间范围 | 100% |
| Conversation 连接多个 Project 后按 scope 检索 | 100% 按选定范围执行 |
| Sidepanel / Workspace 重开后 Project 与 Conversation 仍可恢复 | 100% |
| Bilibili 多 P 中已成功加入的 P 可独立引用与跳转 | 100% |

这些指标首先用于产品和功能验收，不要求当前阶段建设完整遥测系统。

## 6. Core Product Concepts

### 6.1 Project

Project = 围绕同一课程、主题或学习目标组织的长期知识空间。

示例：

```text
Project：尚硅谷 Vue3 教程
├── P1 课程介绍
├── P2 Vue 基础
├── P3 ref / reactive
├── P4 computed
└── P5 watch
```

Project 同时承担：

- Source 的组织边界。
- 默认知识检索边界。
- 项目级 Conversation 的上下文边界。
- 摘要、笔记、学习进度等后续能力的归属边界。

### 6.2 Source

Source = Project 中的一份原始学习资料。

MVP 重点支持：

- Bilibili 单 P 视频。
- YouTube 视频。

后续可继续扩展网页、PDF、用户笔记等来源。

每个 Source 必须保留原始来源身份、标题、URL 和引用所需信息。

### 6.3 Knowledge

Knowledge = Source 经过标准化、切分和索引后形成的可检索内容。

Agent 检索 Knowledge 时，结果必须能够追溯到所属 Project 和 Source；视频内容还应保留对应时间范围。

### 6.4 Conversation

Conversation = 一段持久化对话，同时拥有明确的知识作用域。

一段 Conversation 可以连接：

```text
0 个 Project  → 当前页面 / 普通对话
1 个 Project  → 单项目学习对话
多个 Project  → 跨项目研究与比较
```

Conversation 的 Project scope 决定 Agent 可以检索哪些 Project。

## 7. Product Experience

vSub Agent 有两个主要入口。

### 7.1 Sidepanel

Sidepanel = **当前学习现场**。

主要职责：

- 获取当前视频与字幕。
- 展示并跟随播放位置。
- 字幕搜索、点击跳转、划词提问。
- 当前视频问答、总结和解释。
- 将当前视频加入 Project。
- 在当前学习过程中调用 Project 知识。
- 执行播放器跳转、ASR、翻译等页面相关能力。

Sidepanel 聚焦“边看边问”和当前视频交互。

### 7.2 Workspace

Workspace = **长期学习与统一 Agent 入口**。

第一版使用 Chrome Extension 内部全尺寸页面实现，例如 `workspace.html`。

主要职责：

- 创建、查看和管理 Project。
- 管理 Project 中的 Sources。
- 查看历史 Conversation。
- 新建单 Project 或多 Project Conversation。
- 展示当前对话已连接的 Project。
- 作为所有学习项目的统一入口。

Workspace 的核心交互形式是带明确知识范围的 Agent 对话。

## 8. Core User Flows

### UF-01 边看边问

```text
打开视频
→ Sidepanel 获取字幕
→ 用户提问
→ Agent 使用当前视频上下文
→ 返回带时间引用的回答
→ 用户点击引用回到原视频位置
```

### UF-02 将当前视频加入 Project

```text
当前视频
→ 点击加入 Project
→ 选择已有 Project / 新建 Project
→ 创建 Source
→ 建立可检索知识
→ Project 可继续用于后续对话
```

### UF-03 多 P 课程

```text
检测到 Bilibili 多 P
→ 用户创建 / 选择课程 Project
→ 选择要加入的 P
→ 每个 P 作为独立 Source 加入
→ Project 范围内统一检索与问答
```

### UF-04 Workspace 单项目对话

```text
打开 Workspace
→ 选择 Project
→ 新建 Conversation
→ Conversation 连接该 Project
→ Agent 在该 Project 中检索并回答
```

### UF-05 跨项目对话

```text
新建 Conversation
→ 添加多个 Project
→ 用户提问
→ Agent 在已连接 Project 中检索
→ 回答保留每条引用所属 Project / Source
```

## 9. Functional Requirements

### FR-01 Project 管理

用户可以在 Workspace 中创建、查看、重命名和删除 Project。

**Acceptance Criteria**

- 新建 Project 后立即出现在 Workspace Project 列表中。
- 重开 Workspace 后 Project 仍然存在。
- 重命名后所有引用该 Project 的界面显示最新名称。
- 删除 Project 后，Project 不再出现在可选 scope 中。

### FR-02 将当前视频加入 Project

用户可以从 Sidepanel 将当前视频加入已有 Project，或在流程中创建新 Project。

**Acceptance Criteria**

- 成功加入后，对应视频出现在 Project 的 Source 列表中。
- 同一视频重复加入同一 Project 时，系统识别已有 Source，并保持单一有效条目。
- Source 保留视频标题、URL 和视频身份信息。

### FR-03 Source 管理

用户可以在 Workspace 中查看某个 Project 已包含的 Sources，并删除其中的 Source。

**Acceptance Criteria**

- 每个 Source 至少显示标题和来源类型。
- 视频 Source 可打开原始视频。
- 删除 Source 后，该 Source 对应知识不再参与该 Project 检索。

### FR-04 Project-scoped Retrieval

Agent 可以在指定 Project 范围内检索已加入的 Sources。

**Acceptance Criteria**

- 对只存在于 Project A 的内容进行查询时，连接 A 的 Conversation 可以检索到对应结果。
- Conversation 仅连接 Project B 时，相同查询不会读取 A 的知识。
- 每个检索结果都带有 Project、Source 和原始内容引用信息。

### FR-05 Conversation Project Scope

用户可以为 Conversation 连接一个或多个 Project，并在对话过程中调整 scope。

**Acceptance Criteria**

- Workspace 明确显示当前 Conversation 已连接的 Projects。
- 用户可以添加或移除 Project。
- scope 修改后，后续 Agent 检索立即按新范围执行。
- Conversation 重开后仍能恢复原 Project scope。

### FR-06 Workspace 统一对话入口

Workspace 提供独立于 Sidepanel 的全尺寸 Agent 对话页面。

**Acceptance Criteria**

- 用户可以从 Workspace 创建新 Conversation。
- 用户可以打开历史 Conversation。
- 对话区域显示当前连接的 Project。
- Workspace 重开后历史 Conversation 可恢复。

### FR-07 可溯源回答

Agent 使用视频或 Project 知识回答时，应提供来源引用。

**Acceptance Criteria**

- Project 知识引用至少包含 Source 标题。
- 视频来源引用包含对应时间范围。
- 从当前视频产生的引用可以触发播放器跳转。
- 跨项目回答能够区分不同 Project / Source 的引用。

### FR-08 Bilibili 多 P Project 化

用户可以把 Bilibili 多 P 课程中的多个 P 组织到同一 Project。

**Acceptance Criteria**

- 系统能够识别当前视频所属的多 P 列表。
- 用户可以选择一个或多个 P 加入 Project。
- 每个 P 形成独立 Source。
- 每个 P 保留独立视频身份、URL 和时间轴。
- Project 对话可以跨这些 P 检索。

### FR-09 Agent Scope Awareness

Agent 在每次检索时使用当前 Conversation scope，并优先结合当前视频上下文。

**Acceptance Criteria**

- Sidepanel 中存在当前视频时，Agent 可以读取当前视频上下文。
- Conversation 连接 Project 时，Agent 可以调用 Project 检索。
- 多 Project Conversation 中，Agent 能返回来自不同 Project 的结果并保留来源。

### FR-10 外部工具连接

Agent 可以通过现有 MCP 能力调用用户配置的外部工具，例如将整理结果写入 Notion。

**Acceptance Criteria**

- Project 和 Conversation 的核心功能可直接使用。
- 已配置 MCP 时，Agent 可以按现有权限确认流程调用对应工具。
- 外部写入结果与 Project 内部知识保持独立身份。

## 10. MVP Acceptance

下一阶段 MVP 完成需要同时满足：

1. 用户可以创建 Project，并从 Sidepanel 把当前视频加入其中。
2. Project 可以保存多个视频 Source。
3. 已加入的 Source 可以在 Project 范围内被检索。
4. Workspace 可以查看 Project、Sources 和历史 Conversation。
5. Conversation 可以连接 1..N 个 Project。
6. Agent 检索严格遵循当前 Conversation scope。
7. 视频知识回答带 Source 与时间引用。
8. Bilibili 多 P 可以映射为一个 Project 下的多个独立 Source。
9. 关闭并重新打开扩展后，Project、Source、Conversation 与 scope 均可恢复。
10. 现有字幕抓取、ASR、翻译、字幕跳转、MCP 和导出功能保持可用。

## 11. Existing Capabilities Mapping

| 已有能力 | 在新产品中的位置 |
| --- | --- |
| YouTube / Bilibili 字幕抓取 | Source 获取层 |
| 通用字幕嗅探 | Source 获取层 |
| ASR | 视频 Source 的内容获取方式 |
| 字幕搜索 / 跳转 | 当前视频交互层 |
| AI 对话 | Agent 交互层 |
| 历史会话 | Conversation 基础 |
| 章节总结 | Source 派生内容 |
| 双语翻译 | Source 派生内容 |
| KnowledgeDocument / Chunk | Project Knowledge 基础 |
| `search_knowledge` | Project-scoped Retrieval 的现有基础 |
| MCP | 外部能力扩展层 |
| Notion | MCP 可连接的外部工具 |
| Options | 全局配置入口 |

## 12. Product Decisions

### PD-01 Project 是长期知识组织核心

课程、专题和多 P 视频统一通过 Project 组织。

### PD-02 Sidepanel 与 Workspace 分工

Sidepanel 服务当前视频；Workspace 服务长期项目与统一对话。

### PD-03 Conversation 使用显式 Project scope

用户通过连接一个或多个 Project 控制当前对话的知识范围。

### PD-04 vSub 自主管理 Project Knowledge

Project、Source、Knowledge 和 Conversation 由 vSub 自身管理；Notion、Obsidian、NotebookLM 等作为外部集成或参考能力。

### PD-05 可溯源引用属于核心体验

所有基于 Project Knowledge 的回答都应尽可能保留原始 Source；视频内容进一步保留时间范围。

### PD-06 Bilibili 多 P 映射为 Project + Sources

一个多 P 课程对应一个 Project，每个 P 对应一个独立 Source。

## 13. Open Questions

以下问题需要在 architecture 或后续产品设计中确定：

1. 同一个 Source 是否允许同时属于多个 Project，以及这种情况下采用引用还是复制。
2. ~~Workspace 中 Project、Conversation 与全局入口的最终导航结构。~~
   **已解决（2026-09-19）** → 见 `docs/ia-redesign.md` §5。Workspace 采用 Chat-first
   三栏（导航 / Chat / 上下文栏），中栏恒为 Chat；Conversation 以投影方式挂在每个关联
   Project 节点下，物理上仍是单一记录并统一路由 `#/c/{id}`；根部「全部会话」为不过滤的
   总览；全局入口为首页 `#/`（继续学习 + 项目网格）。
3. Bilibili 多 P 批量加入时，字幕抓取与索引采用何种交互反馈。
4. Project 内手工笔记是否作为独立 Source 类型进入第一版 Workspace。
5. ~~Conversation 在 Sidepanel 与 Workspace 之间如何共享或切换。~~
   **已解决（2026-09-19）** → 见 `docs/ia-redesign.md` §4.1、§5.2。两处共享同一份
   Conversation 记录与同一个 `useChat`，差别只在承载的上下文：Sidepanel 是「现场」，
   其范围行同时表达当前视频与 Project scope；Workspace 是「长期」，scope 由常驻右栏的
   Project 级勾选表达。Sidepanel 的 `⧉` 聚焦已打开的 Workspace 标签页而非新开，
   两个 surface 通过 hash 路由互相深链。
6. Project scope 改变后，历史消息引用的旧 scope 如何展示。

## 14. Document Relationship

```text
docs/product-spec.md
    ↓  产品目标、用户流程、需求与验收标准

docs/architecture.md
    ↓  数据模型、存储、消息协议、检索与模块边界

docs/implementation-roadmap.md
    ↓  实施顺序、阶段依赖与交付计划

docs/ia-redesign.md
    ↓  信息架构与 UI 布局设计（回答本文 §13 的 #2 与 #5）

docs/ia-refactor-plan.md
    ↓  上述设计的分阶段执行计划与验收标准
```

后续技术设计与实施计划均以本 Product Spec 为产品层依据。
