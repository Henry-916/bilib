# 藏书票 · 设置页 — 技术方案

侧边栏和工作区已经是「中古藏书票」皮肤（深色 + 浅色，跟随 Options 的主题设置）。
这一轮把 Options 设置页也换成同一套皮肤，深浅两版都要。

- **设计稿**：画布「vSub 侧边栏 — 4 版方向」的「设置页」页，源文件拷在 `docs/prototype/options/`：
  `O*.dc.html` 是深色，`LO*.dc.html` 是浅色。一共画了四页：模型提供商、字幕与翻译、外观、本地数据。
  其余六页没有单独出稿，用同一套控件拼（§4）。
- **分支**：`refactor/exlibris-options`（基于 `main`）。
- **令牌**：一个都不新增。浅色 / 深色 / 首帧兜底三段在 `tailwind.css` 里已经齐了，Options 只要挂上 `data-skin` 就能用。

---

## 0. 边界

**可以改**：
- `src/entrypoints/options/**`：包括测试，可以新增文件，可以删除 `categoryIcons.tsx`
- `docs/`

**不能改**：
- `src/assets/tailwind.css`、`tailwind.config.js`：令牌已经够用。确实缺令牌时停下来问我。
- `src/ui/**`（包括 `useTheme.ts`）、`src/entrypoints/sidepanel|workspace|shared/**`
- 后台、`src/core/**` 等全部非 UI 代码。`Settings` 的结构、消息类型、保存逻辑都不动。
- `oauth-callback` 页：不在这一轮。

**文案**：一律沿用现有代码里的文字，设计稿里的文案只是示意（测试会断言其中不少句子）。
只有 §3 明确写出的新文字才换。

---

## 1. 接上皮肤

- `options/main.tsx` 在 render 之前加一行 `document.documentElement.dataset.skin = 'exlibris';`，写法和侧边栏一样。
- `Options` 本来就调用了 `useTheme()`，所以挂上 `data-skin` 以后，深浅切换和首帧兜底都会自动生效。
- 组件里一律用令牌类（`bg-panel`、`text-fg-muted`、`border-input` 等），**不写 `dark:` 变体**。

---

## 2. 共用控件

`styles.ts` 重写，并新建 `controls.tsx` 放下面这些组件。侧边栏 `App.tsx` 里的 `Switch` 不要去改，
这里另写一份是有意的。

### 2.1 styles.ts

| 常量 | 新样式要点 |
|---|---|
| `inputClass` | `w-full rounded-[4px] border border-input bg-surface px-2.5 py-[7px] text-[13px] text-fg placeholder:text-fg-faint transition`；聚焦时 `focus:outline-none focus:border-[rgb(var(--vsub-accent-rgb)/0.6)] focus:ring-[3px] focus:ring-[rgb(var(--vsub-accent-rgb)/0.12)]` |
| `monoInputClass` | `inputClass` 加 `font-mono text-[12.5px]` |
| `buttonClass`（次要按钮） | `rounded-[4px] border border-accent-soft bg-transparent px-3 py-[6px] text-[12.5px] text-fg-body hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-40 transition` |
| `primaryButtonClass` | `h-8 rounded-[4px] bg-accent px-4 text-[13px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-40 transition` |
| `dangerButtonClass`（新增） | 次要按钮的形状，描边换成 `border-[rgb(var(--vsub-danger-rgb)/0.4)]`，文字 `text-danger`，悬停 `hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)]` |
| `dangerLinkClass`（新增） | `text-[12.5px] text-danger hover:underline`，用于「删除」这类文字按钮 |
| `linkButtonClass`（新增） | `text-[12px] text-accent-text hover:underline`，用于「刷新统计」「设为当前使用」 |
| `cardClass`（替换 `panelCardClass`） | `rounded-[6px] border border-subtle p-4 sm:px-[18px]`，底色透明。用于提供商卡、MCP 服务器卡、提示词卡、知识库里的分组框 |

`panelCardClass` 删掉：各分类页的正文不再套卡片。

### 2.2 controls.tsx

- **`Switch`**：方角开关，替换页面里**全部** `type="checkbox"`。
  - 必须保留一个真的 `<input type="checkbox" role="switch" className="peer sr-only">`，原来的 `id`、`name`、`checked`、`onChange` 都原样传进去，测试和无障碍都靠它。
  - 轨道 26×15，圆角 3px。开的时候背景是 `rgb(var(--vsub-accent-rgb)/0.5)`，关的时候是 `/0.14`。
  - 滑块 11×11，圆角 2px。开的时候在 `left-[13px]`、颜色 `bg-panel`；关的时候在 `left-[2px]`、颜色 `bg-fg-muted`。
  - 右边是标签（`text-[13px] text-fg-body`），可以带一行说明（`text-[11.5px] text-fg-subtle`，左边对齐标签）。
  - `peer-focus-visible` 时给轨道加 `ring-2 ring-accent-soft`。
- **`Field`**：结构不变。标签 `text-[12.5px] text-fg-body`，提示 `text-[11.5px] leading-relaxed text-fg-subtle`，间距 6px。
- **`SecretInput`**：替换全部 `type="password"`，一共 4 处：提供商 API 密钥、ASR 密钥、Embedding 密钥、MCP Token。
  - 右侧是一个 28×28 的眼睛按钮，切换 `password` / `text`。
  - 按钮带 `aria-label="显示密钥"` / `"隐藏密钥"` 和 `aria-pressed`。
  - `id`、`name`、`value`、`onChange`、`placeholder` 都原样透传。
- **`SegmentedRadio`**：外框 `inline-flex rounded-[5px] border border-input bg-surface p-[3px] gap-[2px]`，放在 `role="radiogroup"` 里。
  - 每一项是一个 `<button role="radio" aria-checked>`。选中项样式：`bg-accent-soft-hover text-accent-text shadow-[inset_0_0_0_1px_rgb(var(--vsub-accent-rgb)/0.35)]`。未选中项：`text-fg-muted`。
  - 支持 ←/→ 切换，采用 roving `tabIndex`（只有选中项 `tabIndex=0`）。
- **`SectionTitle`**：分类页里的小标题（原来的 `h3`）。样式 `text-[12.5px] font-semibold text-fg-muted`，**不再大写、不再加字距**。
  和上一段内容隔 36px，第一段离页头 32px。原来 `border-t` 的分隔线去掉。

---

## 3. 页面

### 3.1 整体布局（对照所有设计稿）

```
┌ 书架 232px（bg-shelf，sticky，高度 100vh） ┬ 正文（bg-panel），内容最宽 760px，左右 56px，上 36px ┐
│ ◇ EX LIBRIS 设置                          │ ┌ 粘顶条：小标签 + h1 ……………… ✓已保存  [保存设置] ┐ │
│ 模型与能力                                 │ └──────────────────────────────────────────────┘ │
│   模型提供商  ← 当前项                      │   说明文字（不粘顶）                                 │
│   …                                       │   各分类的正文                                       │
```

- **最外层**：`flex min-h-screen bg-panel text-fg-body`。原来的顶部大横条（`vS` 方块、「vSub Agent 设置控制台」）和底部保存条**都删掉**。
- **书架**：
  - 顶部字标是一个 7px 的菱形描边（`border border-accent rotate-45`），后面跟 `EX LIBRIS`（衬线，11.5px，`tracking-[0.22em] uppercase text-accent`），再跟「设置」（衬线，12px，`text-fg-subtle`）。
  - 分组名：`text-[12px] text-fg-subtle`，无衬线，**去掉大写和字距**。第一组离字标 22px，组与组之间 18px。
  - 分类项：衬线加字距（`font-serif tracking-[0.02em]`），13.5px，高 32px，圆角 4px。
    - 普通状态 `text-fg-body`，悬停时加 `hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]`。
    - 当前项 `text-fg bg-accent-soft shadow-[inset_1px_0_0_0_var(--vsub-accent)]`。浅色下这条竖线要 2px、底色更深，写法见 §3.1 末尾。
  - **去掉图标**。删除 `categoryIcons.tsx` 和 `CategoryDef.icon`。
  - `role="tablist"`、`aria-orientation`、键盘 ↑↓ Home End、`data-testid`、`data-alias`、`aria-controls` 全部保留。
- **窄屏（< 768px）**：保留原来的分类下拉框，改用 `inputClass`；书架隐藏。
- **页头**：只渲染**一份**，由 `Options` 根据当前分类渲染，不再放进每个 `section`。新建 `PAGE_META: Record<CategoryId, { description: ReactNode }>`，标题取分类名，小标签取所在分组名。
  - **粘顶条**：`sticky top-0 z-10 bg-panel`，内容是：
    - 左边：小标签 `Settings · {分组名}`（衬线，10px，`tracking-[0.22em] uppercase text-accent-label`），下面是 `h1`（衬线，26px，`font-normal text-fg`）。
    - 右边：`✓ 已保存`（`text-ok text-[12px]`，保留 `role="status"` 等属性）、`保存失败：…`（`text-danger`，`role="alert"`），再加上「保存设置」主按钮。
  - **说明**：在粘顶条下面，不粘顶。样式 `text-[13px] leading-[1.7] text-fg-muted max-w-[600px]`。文案用原来 `PanelHeader` 的 description。
    知识库检索那段说明从 `KnowledgeRetrievalPanel` 里移过来，面板自己的 `h2` 和说明块删掉。
- **正文**：每个 `section` 保留 `role="tabpanel"`、`id`、`hidden`、`aria-labelledby`。当前页的 className 换成 `space-y-…`（不要卡片），非当前页仍然是 `'hidden'`，测试断言了这一点。
  - 快捷提示词页的「+ 添加预设」、本地数据页的「刷新统计」，从原来的页头里挪到正文第一行（见下）。
- **浅色补强**（和上一轮一样的做法）：
  - 当前分类项在浅色下底色用 `bg-accent-soft-hover`，竖条 2px。
  - 可以写成 `shadow-[inset_1px_0_0_0_var(--vsub-accent)] [html:not(.dark)_&]:shadow-[inset_2px_0_0_0_var(--vsub-accent)] [html:not(.dark)_&]:bg-accent-soft-hover`，别的等价写法也行，但**不许新增令牌**。

### 3.2 模型提供商（`OProviders.dc.html`）

- **卡片**：用 `cardClass`。当前使用的那张改成 `border-[rgb(var(--vsub-accent-rgb)/0.35)] bg-[rgb(var(--vsub-accent-rgb)/0.05)]`。
- **卡片头部**：
  - 左边是提供商名称（衬线，16px，`text-fg`）。旁边：当前使用的卡显示徽标 `✦ 当前使用`（`bg-accent-soft-hover text-accent-text text-[11.5px]`，高 20px，圆角 3px）；其他卡显示 `linkButtonClass` 的「设为当前使用」，点击后 `update({ activeProviderId })`。
  - **单选圈删掉。** 名称为空时显示「未命名」。
  - 右边是「测试连接」（`buttonClass`）和「删除」（`dangerLinkClass`）。
  - 原来头部下面的 `border-b` 分隔线去掉。
- **测试结果**：
  - 成功：一行 `text-ok text-[12px]`，前面加 ✓ 图标，没有底色。
  - 失败：`rounded-[4px] bg-[rgb(var(--vsub-danger-rgb)/0.08)] px-2.5 py-2 text-[12px] text-danger`。
  - `role` 和 `aria-live` 保留。文案保留原来的。
- **字段**：布局不变，API 密钥换成 `SecretInput`，「支持视觉」换成 `Switch`。
- **空状态**：`rounded-[6px] border border-dashed border-strong p-6 text-center text-fg-subtle`。
- **快速添加**：原来的 `border-t` 去掉，改成 `mt-5`。「快速添加预设：」换成 `text-fg-subtle text-[12px]`；按钮用 `buttonClass`，文案不变。

### 3.3 字幕与翻译（`OSubtitle.dc.html`）

- 两个复选框换成 `Switch`，「默认双语字幕」的说明文字作为 Switch 的说明。
- 「语言与排版」：
  - 首选字幕语言、翻译目标语言两个下拉框放成两列。
  - **字幕字号**单独一行，下拉框换成 `SegmentedRadio`，三项是 小 / 中 / 大。每一项用衬线，字号分别是 12 / 14 / 16px。
  - 标签和提示文字沿用原来的 `Field` 文案。

### 3.4 外观（`OAppearance.dc.html`）

- 下拉框换成三张主题卡，放在 `role="radiogroup" aria-label="界面主题"` 里，三列，最宽 640px，间距 16px。
- 每张卡是 `<button role="radio" aria-checked>`，点击时照旧执行 `applyTheme(theme); update({ theme })`。支持 ←/→ 切换。
- **卡片样式**：
  - 选中：`border-[rgb(var(--vsub-accent-rgb)/0.5)] bg-[rgb(var(--vsub-accent-rgb)/0.06)]`。未选中：`border-subtle`。圆角 6px，内边距 10px。
  - 上半部分是 92px 高的缩略图。下面一行是名称（衬线，14px，`text-fg`），选中时右边加铜色 ✓。再下面是一行说明（`text-[11.5px] text-fg-subtle`）。
- **三张卡的文案**（新文字）：
  - `system`：「跟随系统」/「跟随浏览器 / 操作系统」
  - `light`：「浅色」/「暖白纸 · 墨色正文」
  - `dark`：「深色」/「暖黑 · 铜色」
- **缩略图**画的是那个主题本身，**不能随页面主题变色**。
  - 颜色放在新建的 `themePreview.ts`，写成常量。这是全目录**唯一**允许写死颜色的文件：
    深色 `{ bg: '#161514', bar: '#c49a6c', line: '#3a3631' }`，浅色 `{ bg: '#f9f7f3', bar: '#a0703f', line: '#d9d3c8' }`。
  - 画法：顶部一条 22×2 的色条，下面三根 4px 高、宽度分别为 80% / 60% / 70% 的圆角线条。
  - 「跟随系统」那张左半画深色、右半画浅色。

### 3.5 本地数据（`OStorage.dc.html`）

- **正文第一行**：左边是 `SectionTitle`「占用」，右边是「刷新统计」（`linkButtonClass`，前面加一个刷新图标）。
- **数字格**：
  - 四列，间距 12px。每格 `rounded-[6px] border border-subtle bg-surface px-4 py-3.5`。
  - 上面是标签（`text-[12px] text-fg-subtle`，文案不变），下面是数字（等宽，22px，`text-fg`）加单位（`text-[12px] text-fg-subtle`）。
  - 单位依次是：个、段、条。知识库那格的单位写成 `个 · {chunks} 片`。
- **估计占用**：写成 `估计占用 18.4 MB`，数字部分用等宽 `text-fg-body`。小于 1 MB 时显示整数 KB，否则显示保留一位小数的 MB。
- **清理**：`SectionTitle`「清理」下面是四行。每行左边是标题 + 一行说明，右边是按钮。整行悬停时加 `hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]`。
  **按钮文案保持原样**，测试靠它找按钮。标题和说明是新文字：

  | 标题 | 说明 | 按钮 |
  |---|---|---|
  | 字幕缓存 | 已抓取的字幕会删除，下次打开视频时重新抓取。 | 清空字幕缓存 |
  | 历史会话 | 侧边栏和工作区里的全部对话记录。项目和来源保留。 | 清空历史会话 |
  | 个人知识库 | 删除所有来源的切片与向量索引，之后要重新建立索引。 | 清空个人知识库 |
  | 全部本地数据（标题用 `text-danger`） | 以上三项一起清空。设置、API 密钥和 MCP 配置不受影响。 | 清空全部本地数据（`dangerButtonClass`） |

  这几句说明我已经对照 `background.ts` 的 `clearStorageData` 核实过。「全部」**不会**删项目，所以别写「外加项目」。
- **原地确认**，替换原来的 `window.confirm`（这是行为变更）：
  - 点击按钮后，按钮原地变成：「不能撤销，确定吗？」+「确认清空」（`dangerButtonClass`，底色 `/0.1`）+「取消」（`text-fg-muted` 的文字按钮）。
  - 同一时间最多只有一行处于确认状态。确认条出现时焦点移到「取消」；取消后焦点回到原来的按钮。
  - 点「确认清空」才发送 `CLEAR_STORAGE_DATA`。请求进行中四个按钮都禁用。
  - 删除 `window.confirm` 的调用。
- **结果**：
  - 失败：`role="alert"` 的 `rounded-[4px] bg-[rgb(var(--vsub-danger-rgb)/0.08)] px-3 py-2 text-danger`，文案不变。
  - 成功：`role="status"` 的一行 `text-ok`，文案不变。

---

## 4. 没出稿的六页：用同一套控件拼

| 分类 | 做法 |
|---|---|
| 语音识别 | 「启用」换成 `Switch`；密钥用 `SecretInput`；其余照 `Field` / `inputClass` |
| MCP 工具（`McpPanel.tsx`） | 每个服务器一张 `cardClass`；「启用」换成 `Switch`；Token 用 `SecretInput`；「删除」用 `dangerLinkClass`；小按钮（连接 / 测试 / 断开等）用 `buttonClass`；工具清单里每个工具的勾选框也换成 `Switch`（保留原来的 `id` 和 `label` 关联） |
| 允许的网站（`SiteList`） | 每个站点一行：`rounded-[4px] border border-subtle bg-surface`，站点名用等宽 `text-fg`，匹配规则用等宽 `text-fg-subtle`，「删除」用 `dangerLinkClass`；非法提示用 `text-danger` |
| 知识库检索 | 分组框用 `cardClass`；自动建索引换成 `Switch`；**检索方式的单选圈保留为原生 radio**，加 `accent-accent`；密钥用 `SecretInput` |
| 快捷提示词 | 正文第一行右侧放「+ 添加预设」（`buttonClass`）；每条一张 `cardClass`；「启用」换成 `Switch`；名称和范围用 `inputClass`；指令内容用 `monoInputClass`（textarea）；「删除」用 `dangerLinkClass` |
| 会话与导出 | 三个复选框换成 `Switch`；两段之间用 `SectionTitle`，不画分隔线 |

**状态色的统一换法**（全目录适用）：

| 原来 | 换成 |
|---|---|
| 绿色文字 / 绿底框 | `text-ok`，**不加底色** |
| 红色文字 | `text-danger` |
| 红底框 | `bg-[rgb(var(--vsub-danger-rgb)/0.08)] text-danger`，不加描边 |
| 琥珀提示框（Hybrid 说明、MCP 警告） | `rounded-[4px] bg-[rgb(var(--vsub-warn-rgb)/0.08)] text-warn`，不加描边 |
| 琥珀小徽标（MCP 写操作） | `rounded-[3px] bg-[rgb(var(--vsub-warn-rgb)/0.12)] px-1 text-warn` |
| 蓝色状态文字 / 链接 | `text-accent-text` |

**中性色的换法**：

| 原来 | 换成 |
|---|---|
| `text-neutral-900/100`、`text-white` | `text-fg` |
| `text-neutral-700/600/300` | `text-fg-body` |
| `text-neutral-500/400` 的说明 | `text-fg-muted` |
| 更淡的提示 | `text-fg-subtle` |
| 描边 `neutral-200/800` | `border-subtle` |
| 输入框描边 | `border-input` |
| `bg-white` / `bg-neutral-50` 的面 | `bg-surface`，或者去掉底色 |

---

## 5. 测试

改测试的原则：**测的行为不变的，只改找元素的方式；行为真变了的，改断言并在交付报告里说明。**
不许 `.skip`，不许放宽断言。

- **清理**：原来那个 stub `window.confirm` 的用例改成原地确认：
  - 点「清空字幕缓存」后不发送消息，并出现「确认清空」。
  - 点「取消」后不发送消息，确认条消失。
  - 再点一次按钮、再点「确认清空」，这时才发送 `target: 'transcripts'`。
  - 失败时显示 alert，文案断言不变。
  - 断言整个流程中 `window.confirm` 没有被调用。
- **主题**：找外观面板里 `role="radio"` 且 `aria-checked` 的按钮，替换原来 `findByType("select")` 的写法。
  断言默认是 `system`；点「深色」后 `UPDATE_SETTINGS` 的 patch 是 `theme: 'dark'`，保存时 `theme` 是 `dark`。
- **字号**：用 `SegmentedRadio` 的「大」替换原来的下拉框，保存后 `subtitle.fontSize === 'lg'`。
- **新增用例**：
  - `main.tsx` 会设置 `data-skin="exlibris"`，照侧边栏或工作区已有的写法测。
  - `Switch` 渲染出 `input[type=checkbox][role=switch]`，并且带着原来的 `id`。
  - `SecretInput` 点眼睛以后 `type` 在 `password` 和 `text` 之间切换，`aria-pressed` 跟着变。
  - 提供商卡：非当前卡点「设为当前使用」后，`activeProviderId` 变成它的 id，保存时带上。
  - 页头只有一个「保存设置」按钮。

---

## 6. 验收

```bash
npm run compile && npm test && npm run build
```

颜色 grep，**输出必须为空**：

```bash
grep -rnE "#[0-9a-fA-F]{6}\b|rgba?\(\s*[0-9]|\b(neutral|blue|green|red|amber|slate|gray|zinc|indigo|emerald)-[0-9]|\b(bg|text|border)-(white|black)\b|dark:" src/entrypoints/options --include=*.ts --include=*.tsx | grep -v "\.test\." | grep -v "themePreview\.ts"
```

浏览器手测（逐项写结果，**没做就写「未执行」**）：
- 深色、浅色分别打开四个出稿页，和设计稿对照。
- 在外观页切换主题，本页、已打开的侧边栏和工作区都实时跟着变。
- 模型提供商：设为当前使用、测试连接的成功和失败、眼睛按钮。
- 本地数据：原地确认、取消、确认后统计刷新。
- 窗口窄于 768px 时，分类下拉框可用，页面不出现横向滚动。
- 键盘：分类导航的 ↑↓，主题卡和字号的 ←/→，Tab 能走到每个开关。
