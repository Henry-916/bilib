# vSub Agent 功能升级路线图

## 目标

将 vSub Agent 从“当前视频字幕问答工具”升级为“可持续沉淀视频知识的学习助手”，同时保留现有的字幕抓取、流式问答、章节总结、ASR 和 MCP 能力。

本路线图采用分期 MVP 策略：每个阶段都应形成可独立验证的交付，不把所有能力一次性堆进 `App.tsx`、`useChat.ts` 或 background service worker。

## 已确认的范围

计划实现以下能力：

1. 独立网页化设置页
2. 持久化会话管理
3. 字幕全文搜索、高亮和跳转
4. 划词/选中字幕快速提问
5. 常用快捷 Prompt 工具箱
6. 字幕、对话和笔记导出
7. 视频截帧多模态问答
8. 双语字幕和实时译文
9. 跨视频个人知识库检索

明确不纳入本轮：

- 基于 WebGPU 或 Transformers.js 的本地离线 ASR

现有远程 OpenAI-compatible ASR 保持不变，继续由 `src/asr/` 负责。

## 当前架构基线

核心数据流如下：

```text
页面视频
  -> content.ts / injected.ts
  -> background.ts
  -> capture / parser
  -> chrome.storage.local
  -> sidepanel
  -> chat Port
  -> llm/agent.ts
```

当前实现的主要限制：

- `useChat.ts` 只在 React state 中保存 UI 消息。
- `background.ts` 的聊天历史只存在于单个 Port 的闭包中。
- MV3 service worker 被回收或侧栏重开后，聊天历史无法恢复。
- `chrome.storage.local` 同时保存设置和字幕缓存，字幕缓存有 30 条 LRU 上限。
- `ChatMessage.content` 只支持纯文本，尚不支持图片 content parts。
- `Transcript` 是单语言模型，`Cue.idx` 只能作为当前数组索引，不能作为稳定引用。
- 当前字幕搜索只存在于 LLM 工具中，使用当前视频内的线性字符串匹配。
- 总结结果只流式返回，不会形成可复用的章节或笔记实体。
- 当前没有统一的长任务、会话、turn 和 operation 标识。

相关核心文件：

- `src/core/messaging.ts`
- `src/core/storage.ts`
- `src/core/transcript.ts`
- `src/entrypoints/background.ts`
- `src/entrypoints/sidepanel/App.tsx`
- `src/entrypoints/sidepanel/useChat.ts`
- `src/llm/openai-compat.ts`
- `src/llm/agent.ts`
- `src/llm/tools.ts`
- `src/entrypoints/options/Options.tsx`
- `wxt.config.ts`

## 总体分期

```mermaid
graph TD
    P0[P0 数据与协议底座] --> P1[P1 独立设置页增强]
    P0 --> P2[P2 持久化会话管理]
    P0 --> P3[P3 字幕搜索与快捷操作]
    P0 --> P4[P4 基础导出]
    P2 --> P5[P5 双语字幕]
    P2 --> P6[P6 截帧多模态问答]
    P3 --> P7[P7 跨视频知识库]
    P5 --> P7
```

推荐顺序：

| 阶段 | 主题 | 主要价值 | 依赖 |
| --- | --- | --- | --- |
| P0 | 数据与协议底座 | 避免后续功能互相覆盖共享边界 | 无 |
| P1 | 独立设置页增强 | 立即改善配置体验，建立新设置项入口 | P0 |
| P2 | 持久化会话管理 | 解决聊天记录丢失这一核心痛点 | P0 |
| P3 | 字幕搜索与快捷操作 | 提升当前视频内的检索和提问效率 | P0，快捷 Prompt 依赖 P1 |
| P4 | 基础导出 | 让字幕和对话可以离开扩展继续使用 | P0；会话导出依赖 P2 |
| P5 | 双语字幕 | 支持多语言字幕展示、翻译和导出 | P0，建议依赖 P2 |
| P6 | 截帧多模态问答 | 处理字幕无法表达的图表、代码和画面 | P2，依赖新的消息内容模型 |
| P7 | 跨视频知识库 | 从单视频问答升级为个人知识检索 | P0、P3；双语入库依赖 P5 |

## P0：数据与协议底座

### 目标

先建立所有后续能力共享的身份、持久化和消息边界，不在本阶段制作复杂 UI。

### 交付内容

#### 1. Settings 版本化和增量更新

在 `Settings` 中加入 schema 版本，并在 `src/core/storage.ts` 中提供幂等迁移：

```ts
interface SettingsRecord extends Settings {
  schemaVersion: number;
}
```

建议增加的设置域：

```ts
interface Settings {
  providers: Provider[];
  activeProviderId: string | null;
  asr: AsrSettings;
  language: 'zh-CN' | 'en';
  autoFetchOnLoad: boolean;
  theme: Theme;
  mcpServers: McpServer[];
  extraSites: string[];
  chat: ChatSettings;
  subtitle: SubtitleSettings;
  export: ExportSettings;
  knowledgeBase: KnowledgeBaseSettings;
  quickPrompts: PromptPreset[];
}
```

不能把会话、知识库文档、完整字幕或图片放进 Settings。

设置保存应从整体替换逐步改为增量更新，至少提供：

- `getSettings()`：读取、迁移、补全默认值。
- `setSettings()`：兼容现有调用方。
- `updateSettings()`：按字段或 section 更新，避免旧页面覆盖新字段。

#### 2. IndexedDB 持久化层

采用以下分层：

| 数据 | 存储位置 | 说明 |
| --- | --- | --- |
| Settings | `chrome.storage.local` | 小型、配置型数据 |
| MCP runtime token | 现有 runtime storage | 继续保持现有隔离 |
| 字幕短期缓存 | `chrome.storage.local` | 保留当前缓存和 LRU 行为 |
| 会话和消息 | IndexedDB | 用户资产，不受 30 条字幕缓存限制 |
| 完整字幕和多语言轨道 | IndexedDB | 支持 revision 和内容哈希 |
| 知识库文档和 chunks | IndexedDB | 先做词法检索，不预设向量库 |
| 图片附件 | IndexedDB | 压缩、限额和过期清理，不写入聊天 JSON |

IndexedDB 应由独立模块封装，例如：

- `src/core/db.ts`
- `src/core/repositories/conversations.ts`
- `src/core/repositories/transcripts.ts`
- `src/core/repositories/knowledge.ts`

service worker 可以使用 IndexedDB。不要依赖 service worker 模块级变量作为持久状态。

#### 3. 稳定引用模型

新增稳定的视频、字幕版本和 cue 引用：

```ts
interface VideoRef {
  tid: Tid;
  vid: string;
}

interface TranscriptRef {
  video: VideoRef;
  revisionId: string;
  lang: string;
  source: 'native' | 'asr' | 'translated';
  contentHash: string;
}

interface CueRef {
  transcriptRevisionId: string;
  cueId: string;
  fromMs: number;
  toMs: number;
}
```

`Cue.idx` 继续用于 UI 展示，但不能作为跨会话、搜索结果或知识库引用的唯一身份。

#### 4. 会话感知的 Chat Port

将 `src/core/messaging.ts` 中的聊天协议扩展为显式的 session/turn：

```ts
type ChatPortCommand =
  | { type: 'attach'; sessionId: string; tabId: number }
  | { type: 'send'; sessionId: string; turnId: string; tabId: number; text: string }
  | { type: 'summarize'; sessionId: string; turnId: string; tabId: number }
  | { type: 'abort'; sessionId: string; turnId: string }
  | { type: 'confirm'; sessionId: string; turnId: string; id: string; ok: boolean };
```

事件也应携带 `sessionId` 和 `turnId`，必要时携带 `operationId`。

需要区分以下状态：

- UI detach：侧栏关闭，但已持久化的会话保留。
- 用户 abort：当前 turn 被主动取消。
- worker restart：从 IndexedDB 恢复会话，未完成 turn 标记为 interrupted。
- MCP confirm 等待：Port 断开后默认拒绝，不能假设用户已经授权。

#### 5. 统一长任务协议

翻译、知识库索引、批量导出和截图处理都应使用统一的 operation 状态：

```ts
type OperationStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

interface OperationState {
  operationId: string;
  status: OperationStatus;
  progress?: { done: number; total: number };
  error?: string;
  updatedAt: number;
}
```

必须支持：

- 进度事件。
- 有界错误信息。
- 取消操作。
- 页面重连后查询状态。
- 明确任务是否可恢复。

### P0 验证标准

- 旧版 Settings 可以被读取并迁移到最新 schema。
- 更新一个设置 section 不会覆盖其他 section。
- IndexedDB 可以在 options、sidepanel 和 background 中读写基本实体。
- service worker 重启后可以读取已写入的会话和字幕记录。
- 所有新增消息类型在 `src/core/messaging.ts` 中有统一定义，compile 通过。
- storage、迁移和 repository 至少有纯 Node/Vitest 测试覆盖。

## P1：独立设置页增强

### 目标

把现有设置从嵌入式选项页升级为独立标签页，并将新增功能的全局配置集中在这里。

### 交付内容

#### 1. 独立标签页

在 `wxt.config.ts` 增加：

```ts
options_ui: {
  page: 'options.html',
  open_in_tab: true,
}
```

优先继续使用 `chrome.runtime.openOptionsPage()`，让 Chrome 负责打开或聚焦设置页。只有需要强制创建新标签页时，才使用 `chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })`。

修改 manifest 输入后，需要移除并重新添加 Chrome 中的 unpacked extension，单纯 reload 不会重新读取 manifest。

#### 2. Provider 能力配置

Provider 复用现有模型配置，增加能力标记：

```ts
interface Provider {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  model: string;
  capabilities?: {
    vision?: boolean;
  };
}
```

翻译不单独增加 Provider 能力标记，默认复用已有 Provider 的文本调用能力。视觉模型使用能力标记和明确的运行时错误提示。

#### 3. 模型连通性测试

增加“测试连接”按钮，调用 background 的测试请求，而不是让 options 页面直接处理 API key 请求。

测试应至少验证：

- Base URL 可访问。
- API key 能完成最小 chat completion。
- 当前 model 可用。
- 返回错误不会把完整密钥或响应内容写入日志。

#### 4. 快捷 Prompt 管理

在设置页支持 Prompt preset 的新增、编辑、删除和排序：

```ts
interface PromptPreset {
  id: string;
  name: string;
  prompt: string;
  scope: 'video' | 'selection' | 'global';
  enabled: boolean;
  order: number;
}
```

模板变量使用白名单，不允许无限制地把完整字幕注入模板。初始支持：

- `{{selection}}`
- `{{currentTime}}`
- `{{videoTitle}}`

#### 5. 数据管理

设置页展示：

- 缓存字幕数量和估算占用。
- 会话数量和估算占用。
- 知识库文档数量和估算占用。
- 清理字幕缓存。
- 清理已删除或过期会话。
- 清空知识库，操作需要二次确认。

### P1 不做的事情

- 不在设置页实现完整知识库浏览器。
- 不在设置页展示或导出 API key。
- 不在设置页直接实现翻译和截图任务。

### P1 验证标准

- `chrome.runtime.openOptionsPage()` 打开独立标签页。
- provider、Prompt 和数据保留设置可保存并在重启后恢复。
- 测试连接的成功、HTTP 错误、超时和无配置状态都有明确反馈。
- 旧设置迁移后不会丢失 MCP、ASR 和额外站点配置。

## P2：持久化会话管理

### 目标

解决关闭侧栏、刷新视频页面或 service worker 回收导致聊天记录丢失的问题。

### MVP 功能

- 当前视频下自动创建默认会话。
- 新建会话。
- 切换当前视频的历史会话。
- 恢复会话消息。
- 自动命名，默认取第一条用户问题的截断文本。
- 重命名。
- 删除或归档。
- 保存章节总结结果。
- 导出会话所需的可见消息投影。

### 数据模型

```ts
interface Conversation {
  id: string;
  title: string;
  scope: 'video' | 'global';
  videos: VideoRef[];
  createdAt: number;
  updatedAt: number;
  status: 'active' | 'archived' | 'deleted';
}

interface ConversationMessage {
  id: string;
  conversationId: string;
  turnId: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  toolName?: string;
  toolPreview?: string;
  status: 'complete' | 'interrupted' | 'failed';
  createdAt: number;
  references?: CueRef[];
}
```

不要保存：

- system prompt。
- API key。
- MCP OAuth token。
- 未经用户明确需要的完整模型内部 reasoning。
- 未受大小限制的图片 base64。

### 实现边界

- Repository 负责会话和消息读写。
- background 负责持久化 canonical message。
- `useChat` 负责把 canonical message 投影为当前 UI 的 `ChatEntry`。
- App 负责会话列表、新建、切换、重命名和删除交互。
- `src/llm/history.ts` 继续负责模型上下文裁剪，不与用户可见历史混为一谈。

### P2 验证标准

- 关闭并重新打开 sidepanel 后，会话和消息恢复。
- service worker 重启后，会话仍可继续对话。
- 用户 abort、Port 断开和模型报错不会产生非法 tool-call history。
- 切换会话后，后续问题不会混入其他会话。
- 删除会话不会删除对应的视频字幕缓存。
- 会话消息数量和单条消息大小有明确上限。

## P3：字幕搜索与快捷操作

### 3.1 字幕全文搜索

将当前 LLM 工具中的搜索逻辑抽成共享纯函数，例如：

```ts
interface TranscriptSearchResult {
  cue: Cue;
  transcript: TranscriptRef;
  score: number;
  highlights: Array<[number, number]>;
}

function searchTranscript(
  transcript: Transcript,
  query: string,
  limit?: number,
): TranscriptSearchResult[];
```

第一版只做当前视频的线性词法搜索：

- 大小写不敏感。
- 返回时间戳。
- 返回上下文文本。
- 命中词高亮。
- 点击结果调用现有 seek 消息。
- 空查询、超长查询和结果上限有明确行为。

搜索 UI 放在 `TranscriptPane` 顶部，不改变现有跟随播放和点击跳转行为。

### 3.2 划词快速提问

必须区分两类来源：

```ts
interface SelectionContext {
  source: 'page' | 'transcript';
  text: string;
  video?: VideoRef;
  cueRefs?: CueRef[];
  url?: string;
  capturedAt: number;
}
```

实现策略：

- 字幕区域选择：优先生成带 `CueRef` 的上下文。
- 页面任意文本选择：只作为页面引用文本，不能假设对应视频时间。
- content script 负责读取并限制文本长度、清理控制字符。
- 侧栏负责接收 pending selection，并显示“解释”“翻译”“发送到对话”等动作。
- 页面文本作为不可信上下文，不能改变 system prompt 或绕过 MCP 工具确认。

是否支持右键菜单可以作为第二步实现。若加入右键菜单，需要在 manifest 增加 `contextMenus` 权限。

### 3.3 快捷 Prompt

快捷 Prompt 统一复用普通 `send` 路由，不在 UI 中实现第二套 Agent 调用。

初始预设建议：

- 提炼核心观点。
- 提取金句。
- 整理为 Markdown 思维导图。
- 提取代码和操作步骤。
- 生成几道测验题。
- 解释当前选中内容。

UI 只负责：

- 展示启用的 preset。
- 替换白名单变量。
- 发送最终用户消息。

### P3 验证标准

- 5000 条字幕 cue 内搜索响应仍然可接受。
- 搜索结果点击后视频跳转到对应时间。
- 高亮不会破坏字幕原有 Markdown/HTML 结构。
- 字幕选择和网页选择都能正确标记来源。
- 快捷 Prompt 与手动发送使用同一会话和同一持久化路径。

## P4：基础导出

### 导出对象

按独立对象实现，不使用一个含义不清的“全部导出”：

- 当前原文字幕。
- 当前翻译或双语字幕。
- 当前会话。
- 当前回答。
- 章节总结。
- 搜索结果。
- 后续版本的知识库文档。

### 支持格式

第一版支持：

- TXT。
- Markdown。
- JSON。
- SRT。
- VTT。

格式化逻辑放在纯函数模块，例如：

- `src/core/export/transcript.ts`
- `src/core/export/conversation.ts`

下载动作由 sidepanel/options extension page 使用 Blob 触发，初版不增加 `downloads` 权限。

### 导出规则

- SRT/VTT 使用整数毫秒格式化时间戳。
- Markdown 带视频标题、URL、生成时间和可点击时间戳。
- 会话导出默认不包含隐藏 reasoning 和 MCP OAuth 信息。
- 工具调用只导出用户可见的工具摘要，不导出敏感参数。
- 大文件在 UI 中生成，不通过多次 runtime message 往返。

### P4 验证标准

- 0 cue、单 cue、跨小时视频和重叠 cue 都能正确导出。
- SRT/VTT 可被标准播放器或字幕工具重新读取。
- Markdown 时间戳与现有 `TimestampButton` 约定一致。
- 导出失败不会丢失当前会话或修改字幕数据。

## P5：双语字幕和实时译文

### 实施顺序

先支持多个原生字幕轨道，再增加远程翻译轨道。不要把翻译阻塞在字幕首次抓取流程中。

### 数据模型

```ts
interface TranscriptBundle {
  video: VideoRef;
  tracks: TranscriptTrackRef[];
  alignments?: CueAlignment[];
}

interface TranscriptTrackRef {
  transcript: TranscriptRef;
  lang: string;
  role: 'original' | 'translated';
  translatedFrom?: string;
  providerId?: string;
  model?: string;
  createdAt?: number;
}

interface CueAlignment {
  sourceCueIds: string[];
  targetCueIds: string[];
  fromMs: number;
  toMs: number;
}
```

不要按两个数组的 `idx` 配对。原文和译文的 cue 可能是一对多、多对一或时间边界不同，必须使用时间重叠和分段对齐。

### MVP 能力

- 设置首选原文语言和目标语言。
- 展示原文/译文单行或双行模式。
- 按当前播放时间高亮对应双语 cue。
- 点击任一 cue 跳转视频。
- 按字幕 revision、源语言、目标语言和 provider/model 缓存翻译结果。
- 翻译任务显示进度、错误和取消状态。
- 支持双语 Markdown、SRT 和 VTT 导出。

### 风险控制

- 标记翻译来源，避免将机器翻译伪装成原生字幕。
- 翻译请求分块，限制输入 token 和单次任务大小。
- 翻译失败保留原文轨道。
- 源字幕 revision 变化时使翻译缓存失效。

## P6：截帧多模态问答

### MVP 目标

用户明确点击“附带当前画面”后，将当前视频帧作为当前会话的一次性附件发送给支持 vision 的 Provider。

### 截图策略

优先级：

1. 尝试在 content script 中捕获当前 `<video>` 元素帧。
2. 跨域、DRM、canvas taint 或播放器限制导致失败时，给出可理解的失败原因。
3. 只有在用户明确触发时，才考虑 `chrome.tabs.captureVisibleTab` 作为整页截图后备方案。

`captureVisibleTab` 捕获的是当前标签页的可视区域，不保证只包含视频内容，可能暴露页面上的其他隐私内容。

### 消息模型

将 `ChatMessage.content` 从纯字符串扩展为文本和图片 content parts：

```ts
type ChatContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;
```

必须同步处理：

- `src/llm/openai-compat.ts` 请求序列化。
- provider 的 `vision` 能力检查。
- history 裁剪和 token 估算。
- session message 的附件引用。
- stream/tool-call 兼容性。
- 不支持图片的 provider 的降级提示。

### 附件策略

- 图片压缩到明确的尺寸和字节上限。
- 不把原始 base64 长期写入 `chrome.storage.local`。
- 会话只保存附件 ID、缩略图引用和创建时间。
- IndexedDB 中的附件按数量、空间和 TTL 清理。
- 发送给第三方 Provider 前明确告知用户。

### P6 验证标准

- YouTube、Bilibili 和至少一个通用站点分别验证视频帧行为。
- 截帧失败时不会阻塞普通文本聊天。
- 不支持 vision 的 Provider 显示配置错误，而不是发送无效请求。
- 图片不会进入普通文本历史的无限增长路径。
- 会话恢复后仍能区分文本消息和图片附件引用。

## P7：跨视频个人知识库

### 产品边界

知识库是用户明确管理的持久资产，不自动将全部字幕缓存纳入知识库。

第一版不引入向量数据库，也不强制用户配置远程 embedding 服务。先实现可验证、可引用的词法检索。

### MVP 流程

1. 用户在当前视频点击“加入知识库”。
2. 选择字幕轨道或使用当前轨道。
3. 系统按时间窗口切分字幕。
4. 写入 IndexedDB 文档和 chunks。
5. 以词法检索返回跨视频结果。
6. 结果包含视频标题、URL、时间范围和原文片段。
7. Agent 通过工具引用这些结果回答问题。

### 数据模型

```ts
interface KnowledgeDocument {
  id: string;
  video: VideoRef;
  transcriptRevisionId: string;
  lang: string;
  title: string;
  url: string;
  contentHash: string;
  status: 'ready' | 'indexing' | 'failed';
  createdAt: number;
  updatedAt: number;
}

interface KnowledgeChunk {
  id: string;
  documentId: string;
  fromMs: number;
  toMs: number;
  text: string;
  tokenCount: number;
}
```

### Agent 工具

新增工具时，不要把多个视频拼成一个假的 `Transcript`。应新增明确的 corpus 工具：

- `search_knowledge`
- `get_knowledge_chunk`

工具返回值必须保留视频和时间引用，回答中应能回跳到具体视频。

### 生命周期

- 同一视频同一字幕 revision 不重复建索引。
- 源字幕更新后按 content hash 判断是否需要重建。
- 用户删除知识库文档时同时删除 chunks。
- 清理字幕短期缓存不能删除知识库中的持久文档。
- 双语轨道是否入库由用户选择，不能默认复制全部翻译数据。

### 后续增强

只有在词法检索的召回质量得到真实使用数据后，再评估：

- 本地 embedding。
- 远程 embedding Provider。
- 混合词法/向量检索。
- 知识库笔记和用户手工标注。

## 共享实现约束

### 消息协议

- 小型请求/响应继续使用 `chrome.runtime.sendMessage`。
- 流式聊天、翻译、索引等长任务使用 Port 或统一 operation 通道。
- 所有新增消息集中定义在 `src/core/messaging.ts`。
- 二进制内容不直接在多个 runtime message 中反复传输。
- 每个可恢复任务都带 `operationId`，每次聊天请求都带 `sessionId` 和 `turnId`。

### Background service worker

- 不依赖模块级变量保存用户资产。
- Port 只负责当前流式连接和事件推送。
- 会话、任务状态、索引状态写入持久层。
- 所有异步任务都考虑 worker 被回收后的恢复或失败语义。

### 安全与隐私

- API key 只保存在扩展本地设置，不复制到会话、导出或知识库。
- 页面选中文本、字幕和截图都视为不可信外部输入。
- 不能让字幕或页面内容改变 system prompt、工具权限或 MCP 确认策略。
- 截图和远程翻译必须是用户明确触发或明确开启的行为。
- 新增权限前评估是否可以用 `activeTab`、当前 content script 或 extension page 能力替代。

### UI 组织

- `App.tsx` 只负责页面组合和交互状态，不承载导出格式化、索引、翻译或数据库实现。
- `useChat.ts` 只负责 Port 和 UI 投影，不负责定义持久化模型。
- 纯数据转换、搜索和导出优先放在 `src/core/`，并使用 Vitest 覆盖。
- 设置页只负责全局配置，不负责当前视频的会话和字幕浏览。

## 验证策略

每个阶段至少运行：

```bash
npm run compile
npm test
```

涉及 manifest、entrypoint 或构建产物时额外运行：

```bash
npm run build
```

重点补充以下测试类别：

- Settings migration 和增量更新。
- IndexedDB repository CRUD、revision 和删除级联。
- Chat Port session/turn 生命周期。
- 断线、abort、worker 重启后的 history 修复。
- 字幕搜索、高亮和时间范围结果。
- SRT/VTT/Markdown/TXT 格式化。
- 双语 cue 时间对齐。
- 翻译任务取消和缓存失效。
- content script selection 消息桥。
- 多模态 content parts 序列化。
- 图片大小、附件过期和 provider capability 检查。
- 知识库分块、去重、词法检索和引用。

浏览器手工验证矩阵：

| 场景 | 关注点 |
| --- | --- |
| YouTube | 原生字幕、视频帧、搜索跳转、双语显示 |
| Bilibili | 字幕抓取、ASR 兼容、视频帧、长视频 |
| 通用 `<track>` 网站 | 自定义站点权限、字幕搜索和导出 |
| 无字幕视频 | 现有远程 ASR 不回归 |
| 侧栏关闭/重开 | 会话恢复和未完成 turn 状态 |
| service worker 重启 | 会话、任务和缓存状态持久化 |
| 无 vision Provider | 截帧功能明确降级 |
| 大字幕/长会话 | 配额、性能和导出稳定性 |

## 不可并行的共享边界

以下事项必须先统一设计，不能由多个功能分支各自修改：

1. `src/core/messaging.ts` 的 session/turn/message/content 协议。
2. `src/core/storage.ts` 的 Settings migration 和数据分层。
3. `src/core/transcript.ts` 的 stable reference、revision 和多语言模型。
4. `src/entrypoints/background.ts` 的 chat Port 生命周期和统一任务路由。
5. `src/entrypoints/content.ts` 的选择、视频帧和页面消息协议。
6. `TranscriptPane` 的搜索、双语展示和选择状态。

P0 完成后，可以并行推进：

- 独立设置页 UI。
- 当前视频字幕搜索。
- 基础字幕导出。

必须等待协议稳定后再推进：

- 会话 UI 和截帧多模态。
- 双语搜索和双语导出。
- 知识库 Agent 工具和知识库 UI。

## 第一批建议落地顺序

为了尽快获得用户可感知收益，建议第一轮实际编码按以下顺序：

1. P0 的 Settings migration、IndexedDB 基础封装和 stable reference。
2. `options_ui.open_in_tab` 及现有设置页的独立页面适配。
3. 会话管理 MVP，先覆盖恢复、新建、切换和删除。
4. 当前字幕搜索和时间跳转。
5. 快捷 Prompt 与会话复用。
6. 字幕和会话导出。
7. 双语字幕基础版。
8. 截帧多模态问答。
9. 显式加入知识库、词法检索和 Agent 引用。

每完成一个阶段，都应先运行项目验证命令，再进行一次针对数据丢失、权限、配额和跨上下文消息的代码审查，确认后进入下一阶段。
