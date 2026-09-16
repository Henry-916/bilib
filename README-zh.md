# vSub Agent

[English README](README.md)

一款 Chrome MV3 扩展，内置支持提取 YouTube 与 Bilibili 视频字幕，并可在用户配置的额外站点上通过通用 `<track>` 轨道和网络嗅探作为回退方案。支持围绕视频内容进行提问、跳转到任意时刻以及获取章节划分。

自备 Key（BYOK）—— 任何兼容 OpenAI `chat/completions` 协议的服务均可使用（OpenAI、DeepSeek、Groq、自建网关等）。

## 运行

```bash
npm install        # 安装依赖并自动执行 wxt prepare 生成 .wxt/ 支持文件
npm run dev        # 构建到 .output/chrome-mv3-dev 并开启监听模式
```

然后在开启开发者模式的情况下，在 `chrome://extensions` 中加载 `.output/chrome-mv3-dev`。使用聊天功能前，请先在 **Settings** 中添加模型。

> 如果修改了生成清单（Manifest）所依据的内容（权限、`wxt.config.ts` 中的入口点选项），需要对已解压的扩展进行完整的**移除并重新添加**。Chrome 的“重新加载”按钮不会重新读取清单，其现象是行为未更新且没有任何报错。

```bash
npm test           # 单次运行 Vitest 单元与集成测试
npm run test:watch # 交互式 Vitest 测试监听模式
npm run compile    # tsc --noEmit 校验类型
npm run build      # 生产构建到 .output/chrome-mv3
npm run zip        # 将扩展打包为可分发的 zip 压缩包
```

## 目录结构

```
src/
├─ entrypoints/
│  ├─ background.ts     service worker：消息路由、抓取、Agent 宿主
│  ├─ content.ts        ISOLATED world：定位视频、跳转播放、监听媒体状态
│  ├─ relay.content.ts  ISOLATED world：校验并中继页面桥接数据（page-bridge payloads）
│  ├─ injected.ts       MAIN world：fetch/XHR 拦截钩子（运行时动态注册）
│  ├─ sidepanel/        UI 界面 — 聊天、转录文本与批量翻译
│  ├─ options/          设置界面（模型、ASR、MCP 与站点权限）
│  ├─ workspace/        全页工作区（Workspace）：管理项目、视频源与知识库索引
│  ├─ offscreen/        offscreen 文档：用于标签页音频录制
│  └─ oauth-callback/   OAuth 2.1 重定向处理（用于 MCP 授权）
├─ capture/
│  ├─ index.ts          适配器分发
│  ├─ adapters/         youtube、bilibili
│  └─ parsers/          vtt、json3、ttml、bilibili — 纯函数字幕解析器，附带测试
├─ core/                转录模型、消息协议、设置/缓存存储、
│                       以及 IndexedDB 仓储（对话、项目、知识库）
├─ asr/                 语音转录（ASR）会话调度与音频切片
├─ mcp/                 MCP 客户端、带 PKCE 的 OAuth 2.1 与工具调度
└─ llm/                 OpenAI 兼容客户端、工具、Agent 循环、Prompt
```

## 字幕获取机制

按顺序尝试，优先命中即生效：

1. **YouTube** —— 优先读取被动嗅探缓存：MAIN-world 钩子监听播放器自身的 `timedtext` 请求并保存响应。由于这类 URL 带有签名且有效期较短，拦截请求远比自行构造 URL 更稳定。如果播放器尚未请求字幕，则采用主动回退方案：读取页面中的 `ytInitialPlayerResponse` 并直接拉取字幕轨；若仍未获取到，则再次回退检查嗅探缓存。
2. **Bilibili** —— `x/web-interface/view` → `x/player/wbi/v2` → 字幕文件，全程携带 Cookie。未登录用户调用该 API 会返回空列表，因此适配器会单独检查登录状态，以便 UI 可以提示“请登录”而不是误报“无字幕”。
3. **网络嗅探（Network sniffing）** —— 匹配当前活动标签页与页面 URL，从 session 嗅探缓存中读取拦截到的字幕数据载荷。
4. **通用 `<track>`** —— 读取页面自带的 `TextTrack` cues，随后重新检查一次缓存，以防激活字幕轨时触发了网络请求。

仅第 3 和第 4 种方式与特定站点无关，且默认不对任何站点启用。各抓取脚本 —— MAIN-world 钩子（`injected.ts`）、隔离 relay（`relay.content.ts`）以及页面控制器（`content.ts`）—— 仅注入到内置支持的站点：

- `https://*.youtube.com/*`
- `https://*.youtube-nocookie.com/*`
- `https://*.bilibili.com/*`

以及用户在 **Settings → 允许抓取的网站** 中配置的额外站点。当添加额外站点时，任何输入格式 —— 纯域名（如 `example.com`）、带协议的域名（如 `https://example.com`）或完整 URL（如 `https://example.com/watch?v=123`）—— 都会去除开头的 `www.` 并规范化为 `https://*.host/*`。这样能将权限覆盖到该主机的全部子域名及所有路径，以支持单页应用（SPA）无需刷新页面的动态导航跳转。

匹配模式的注册会逐项验证，因此无效的自定义模式绝不会导致内置站点失效。如果在用户访问的每个网页中都挂钩 `fetch` 与 `XMLHttpRequest`，会带来严重的性能、隐私与稳定性风险；严格限定注入范围能够在保障功能的同时确保安全。

为防止泄漏和内存失控，拦截到的网络数据载荷均受到严格的边界限制与验证：隔离 relay 在转发给 background worker 之前会校验同帧来源（same-frame origin）及格式规范限制（1 MB 响应体上限、受限的 URL）。条目按活动标签页和顶层页面 URL 缓存在 session storage 中，防范视频 ID 不匹配，每个标签页上限 5 条（全局上限 30 条，总预算 5 MB），并在 15 分钟后自动清理。

## Agent 如何处理长视频

预估不超过 12,000 token（`INLINE_TOKEN_BUDGET`）的较短转录文本会直接内联到 system prompt 中。超过 12,000 预估 token 时则不会内联：模型将改为获得 `search_transcript` 和 `get_transcript` 工具，按需检索所需内容。这样既能控制长视频的使用成本，又无需依赖特定网关的 Prompt 缓存行为（各兼容端点之间的 Prompt 缓存实现差异很大）。

章节划分采用独立的 map-reduce 流程处理，而非占用对话轮次，因此转录文本窗口绝不会混入对话历史中。

## 状态

已支持：
- **字幕抓取**：YouTube、Bilibili，以及通过通用 `<track>` 元素或网络嗅探支持的用户自定义站点。
- **转录面板**：支持播放高亮跟读与点击时间戳跳转播放。
- **批量翻译**：侧边栏面板内提供批量字幕翻译，支持原文、译文与双语对照三种视图模式（非播放器页面实时字幕覆层）。
- **聊天与章节**：兼容 OpenAI 协议的对话、工具调用与基于 map-reduce 的章节摘要提取。
- **工作区与项目（Workspace）**：独立全页工作区，支持将多个视频源归入项目管理、开展基于项目作用域的对话，并将转录文本自动切片索引为知识库片段以供检索（`search_knowledge`、`get_knowledge_chunk`）。
- **存储架构**：
  - `chrome.storage.local`：保存扩展配置项以及基于 LRU 策略上限 30 篇的转录文本缓存。
  - `chrome.storage.session`：保存临时的网络嗅探数据载荷。
  - IndexedDB（`vsub-agent`）：持久化保存对话、消息、导入的视频转录文本、项目、数据源以及知识库文档与切片实体。
- **MCP 工具**：支持用户配置的 MCP 服务器（Settings → MCP 服务器），兼容 Streamable HTTP、带 PKCE 与动态客户端注册的 OAuth 2.1，或静态 Bearer Token；写操作在执行前需在聊天界面获得确认。
- **语音转录（ASR）**：为无字幕视频提供可选的语音转录能力（默认关闭，详见 Settings）。支持两种方式：在 Bilibili 上，DASH 清单包含独立的纯音频轨，仅需一次请求即可下载并完成转录；在其他网站上，通过 offscreen 文档以约 25 秒独立切片录制标签页音频，切片带有有效容器头并与播放器时间线事件对齐，停止录制时执行带确认的清空刷新。两种模式均向兼容 OpenAI 的 `/audio/transcriptions` 端点发送请求并依赖 `verbose_json` 获取时间戳。

尚未实现：
- 播放器画面上的实时翻译字幕覆层（live translation overlay）。
