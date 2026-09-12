# vSub Agent

[English README](README.md)

一款 Chrome MV3 扩展，用于提取您正在观看的任意视频字幕，并支持围绕视频内容进行提问、跳转到任意时刻以及获取章节划分。

自备 Key（BYOK）—— 任何兼容 OpenAI `chat/completions` 协议的服务均可使用（OpenAI、DeepSeek、Groq、自建网关等）。

## 运行

```bash
npm install
npm run dev        # 构建到 .output/chrome-mv3-dev 并开启监听模式
```

然后在开启开发者模式的情况下，在 `chrome://extensions` 中加载 `.output/chrome-mv3-dev`。使用聊天功能前，请先在 **Settings** 中添加模型。

> 如果修改了生成清单（Manifest）所依据的内容（权限、`wxt.config.ts` 中的入口点选项），需要对已解压的扩展进行完整的**移除并重新添加**。Chrome 的“重新加载”按钮不会重新读取清单，其现象是行为未更新且没有任何报错。

```bash
npm test           # vitest — 解析器、转录计算、SSE/工具调用组装
npm run compile    # tsc --noEmit
npm run build      # 生产构建
```

## 目录结构

```
src/
├─ entrypoints/
│  ├─ background.ts     service worker：消息路由、抓取、Agent 宿主
│  ├─ content.ts        ISOLATED world：定位视频、跳转播放、监听媒体状态
│  ├─ relay.content.ts  ISOLATED world：校验并中继页面桥接数据（page-bridge payloads）
│  ├─ injected.ts       MAIN world：fetch/XHR 拦截钩子（运行时动态注册）
│  ├─ sidepanel/        UI 界面 — 聊天 + 转录文本
│  └─ options/          模型与 ASR 设置
├─ capture/
│  ├─ index.ts          适配器分发
│  ├─ adapters/         youtube、bilibili
│  └─ parsers/          vtt、srt、json3、ttml、bilibili — 均为纯函数且附带测试
├─ core/                转录模型、消息协议、存储
└─ llm/                 OpenAI 兼容客户端、工具、Agent 循环、Prompt
```

## 字幕获取机制

按顺序尝试，优先命中即生效：

1. **YouTube** —— 优先读取被动嗅探缓存：MAIN-world 钩子监听播放器自身的 `timedtext` 请求并保存响应。由于这类 URL 带有签名且有效期较短，拦截请求远比自行构造 URL 更稳定。如果播放器尚未请求字幕，则采用主动回退方案：读取页面中的 `ytInitialPlayerResponse` 并直接拉取字幕轨；若仍未获取到，则再次回退检查嗅探缓存。
2. **Bilibili** —— `x/web-interface/view` → `x/player/wbi/v2` → 字幕文件，全程携带 Cookie。未登录用户调用该 API 会返回空列表，因此适配器会单独检查登录状态，以便 UI 可以提示“请登录”而不是误报“无字幕”。
3. **网络嗅探（Network sniffing）** —— 匹配当前活动标签页与页面 URL，从 session 嗅探缓存中读取拦截到的 `.vtt`/`.srt`/`.ttml`/json3 数据载荷。
4. **通用 `<track>`** —— 读取页面自带的 `TextTrack` cues，随后重新检查一次缓存，以防激活字幕轨时触发了网络请求。

仅第 3 和第 4 种方式与特定站点无关，且默认不对任何站点启用。各抓取脚本 —— MAIN-world 钩子（`injected.ts`）、隔离 relay（`relay.content.ts`）以及页面控制器（`content.ts`）—— 仅注册给 YouTube 和 Bilibili，以及用户在 **Settings → 允许抓取的网站** 中配置的匹配模式。匹配模式的注册会逐项验证，因此无效的自定义模式绝不会导致内置站点失效。对于一个扩展而言，在用户访问的每个页面上都重写网络底层原语，其隐患远超出该功能本身的价值。

为防止泄漏和内存失控，拦截到的网络数据载荷均受到严格的边界限制与验证：隔离 relay 在转发给 background worker 之前会校验同帧来源（same-frame origin）及格式规范限制（1 MB 响应体上限、受限的 URL）。条目按活动标签页和顶层页面 URL 缓存在 session storage 中，防范视频 ID 不匹配，每个标签页上限 5 条（全局上限 30 条，总预算 5 MB），并在 15 分钟后自动清理。

## Agent 如何处理长视频

较短的转录文本会直接内联到 system prompt 中。当预估超过约 12k token 时则不会内联：模型将改为获得 `search_transcript` 和 `get_transcript` 工具，按需检索所需内容。这样既能控制长视频的使用成本，又无需依赖特定网关的 Prompt 缓存行为（各兼容端点之间的 Prompt 缓存实现差异很大）。

章节划分采用独立的 map-reduce 流程处理，而非占用对话轮次，因此转录文本窗口绝不会混入对话历史中。

## 状态

已支持：字幕抓取、支持高亮跟读与点击跳转的转录面板、支持工具调用的聊天、章节摘要。转录文本和设置持久化保存在 `chrome.storage.local` 中（按 LRU 策略上限保留 30 篇转录），而临时抓取数据载荷则保留在 session storage 中。

除内置的 4 个工具外，更多工具来自于用户配置的 MCP 服务器（Settings → MCP 服务器）：支持 Streamable HTTP、带有动态客户端注册和 PKCE 的 OAuth 2.1，或静态 Bearer Token。任何看似会修改数据的操作在运行前都会在聊天界面中获得确认。

对于完全没有字幕的视频，可以改用语音转录（默认关闭，详见 Settings）。支持两种方式，按顺序尝试：在 Bilibili 上，DASH 清单包含独立的纯音频轨，仅需一次请求即可下载并完成转录，远快于实时播放；在其他所有网站上，标签页音频通过 offscreen document 进行录制，以独立的约 25 秒录音保存 —— 每次录制会停止并重新开启，确保每个切片都是带有有效容器头的独立音频文件，而不是无法单独解码的流数据块。

转录切片会追踪播放器的时间线：媒体事件（进度跳转、暂停、播放倍速调整）将每个切片锚定到其在视频中的真实位置，并根据播放倍速对端点时间戳进行缩放，以确保字幕保持对齐。切片发送过程具备端到端交付确认与超时机制；停止录制时会执行带确认的清空刷新（flush），捕获最后的残余切片，排空等待中的转录请求，并在销毁 offscreen document 之前保存转录文本。两种模式均向兼容 OpenAI 的 `/audio/transcriptions` 端点发送请求，并依赖 `verbose_json` 获取时间戳。

尚未实现：实时翻译字幕覆层（live translation overlay）。
