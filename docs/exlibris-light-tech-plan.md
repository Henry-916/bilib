# 藏书票 · 浅色模式 — 技术方案

侧边栏和工作区都已经是「中古藏书票」深色皮肤。这一轮加上浅色（「暖白纸」），
并跟随 Options 页已有的主题设置（跟随系统 / 浅色 / 深色）切换。

- **设计稿**：画布「vSub 侧边栏 — 4 版方向」的「浅色」页，源文件拷在
  `docs/prototype/light/*.dc.html`（侧边栏对话态、字幕态、工作区阅读页）。
  其余页面没有单独画浅色稿，按 §2 的令牌表推导，**令牌表就是浅色版的定义**。
- **工作区深色稿也更新了**（列表文字改衬线，§4），在 `docs/prototype/workspace/`。
- **分支**：`refactor/exlibris-light`（基于 `main`）。

---

## 0. 边界

**可以改**：
- `src/assets/tailwind.css`、`tailwind.config.js`
- `src/entrypoints/sidepanel/**`、`src/entrypoints/workspace/**`、`src/entrypoints/shared/**`
- `src/ui/components/PlateCard.tsx`、`CitationPill.tsx`、`EmptyStateCard.tsx`：
  这三个文件里有写死的颜色，只允许把颜色换成令牌
- 以上路径下的测试

**不能改**：
- 后台、`src/core/**`、`src/llm/**` 等全部非 UI 代码
- `src/entrypoints/options/**`
- `src/ui/useTheme.ts`：只调用，不修改
- `:root` / `html.dark` 下已有令牌的**值**：Options 页和没有皮肤的页面在用它们。可以在这两处**新增**令牌。

---

## 1. 主题怎么接上

现状：
- 侧边栏只设了 `data-skin`，从来不调 `useTheme`。
- 工作区在 `main.tsx` 里强制加了 `dark` 类。
- 两边都是永远深色。

改法：
1. `sidepanel/App.tsx` 和 `workspace/Workspace.tsx` 在组件顶部各调用一次 `useTheme()`，只取值，不渲染切换按钮。
   主题统一在 Options 页设置，默认值是 `system`。
2. 删掉 `workspace/main.tsx` 里的 `document.documentElement.classList.add('dark')`。
3. `tailwind.css` 里藏书票块拆成三段，**顺序不能变**：

   ```css
   /* 浅色（默认） */
   html[data-skin='exlibris'] { …浅色值…; color-scheme: light; }
   /* 深色：选择器更具体，所以压过浅色 */
   html[data-skin='exlibris'].dark { …深色值（即现在的值）…; color-scheme: dark; }
   /* 主题还没读出来的第一帧：跟随系统，避免深色用户先闪一下白 */
   @media (prefers-color-scheme: dark) {
     html[data-skin='exlibris']:not([data-theme-ready]) { …深色值…; color-scheme: dark; }
   }
   ```
   这三段都放在现有 `html.dark` 块之后。

**验收**：
- Options 切到「浅色」，已经打开的侧边栏和工作区**不刷新**就变浅；切回「深色」同理。
- 选「跟随系统」时，跟着系统深浅走。

---

## 2. 令牌表

原则：**深色值就是现在代码里的值**，所以收拢以后深色版看起来不变（只有表里写明「合并」的几处会有极小差别）；浅色值取自设计稿。

### 2.1 已有令牌：补上浅色值

| 令牌 | 深色（现值） | 浅色 |
|---|---|---|
| `--vsub-panel` | `#161514` | `#f9f7f3` |
| `--vsub-surface` | `#1b1a18` | `#ffffff` |
| `--vsub-surface-hover` | `#1f1d1b` | `#eeeae3` |
| `--vsub-surface-strong` | `#252220` | `#e8e3da` |
| `--vsub-raised` | `rgba(25,24,22,.7)` | `rgba(255,255,255,.92)` |
| `--vsub-border` | `rgba(196,154,108,.12)` | `rgba(160,112,63,.12)` |
| `--vsub-border-strong` | `rgba(196,154,108,.2)` | `rgba(160,112,63,.2)` |
| `--vsub-accent` | `#c49a6c` | `#a0703f` |
| `--vsub-accent-hover` | `#ddb98e` | `#8a5f33` |
| `--vsub-accent-fg` | `#161514` | `#ffffff` |
| `--vsub-accent-soft` | `rgba(196,154,108,.08)` | `rgba(160,112,63,.08)` |
| `--vsub-accent-soft-hover` | `rgba(196,154,108,.12)` | `rgba(160,112,63,.12)` |
| `--vsub-accent-border` | `rgba(196,154,108,.22)` | `rgba(160,112,63,.22)` |
| `--vsub-accent-text` | `#d3a978` | `#7a4f25` |
| `--vsub-fg` | `#f0e9df` | `#2b2620` |
| `--vsub-fg-body` | `#d6cec2` | `#3d362e` |
| `--vsub-fg-muted` | `#a29889` | `#5f564a` |
| `--vsub-fg-subtle` | `#8a8073` | `#6d6356` |
| `--vsub-cue-bg` | `rgba(196,154,108,.07)` | `rgba(160,112,63,.14)` |
| `--vsub-cue-border` | `rgba(196,154,108,.35)` | `rgba(160,112,63,.7)` |
| `--vsub-cue-text` | `#f0e9df` | `#2b2620` |
| `--vsub-ok` | `#9aae84` | `#546d3d` |
| `--vsub-warn` | `#d0a45a` | `#7d5410` |
| `--vsub-danger` | `#cf8472` | `#a8452f` |

### 2.2 新增令牌（藏书票块的浅色、深色两段都要写）

| 令牌 | 深色 | 浅色 | 替换哪些写死的值 |
|---|---|---|---|
| `--vsub-accent-rgb` | `196 154 108` | `160 112 63` | **所有** `rgba(196,154,108,A)`，写成 `rgb(var(--vsub-accent-rgb) / A)`，**A 原样保留** |
| `--vsub-danger-rgb` | `207 132 114` | `168 69 47` | 所有 `rgba(207,132,114,A)`；工作区里残留的 `rgba(220,38,38,A)` 也换成它（见 §5） |
| `--vsub-warn-rgb` | `208 164 90` | `125 84 16` | 所有 `rgba(208,164,90,A)` |
| `--vsub-shelf` | `#121110` | `#f0ede7` | 工作区左栏底色 |
| `--vsub-rail` | `#1a1917` | `#f4f1ec` | 工作区右栏底色 |
| `--vsub-popover` | `rgba(28,26,24,.96)` | `rgba(255,255,255,.98)` | 悬停浮层、菜单（`.94` 和 `.96` 两处合并成 `.96`） |
| `--vsub-fg-strong` | `#e3d8c8` | `#3a332b` | `#e3d8c8`、`#e3dbd0`、`#eee5d9`、`#efe6d9`（合并） |
| `--vsub-fg-quiet` | `#b9b0a4` | `#544b40` | `#b9b0a4`、`#cdc4b8`、`#b5a893`、`#c9bba6`（合并；都是逐字稿里非当前行的正文和译文） |
| `--vsub-fg-faint` | `#6e655a` | `#786d60` | `#6e655a` |
| `--vsub-fg-disabled` | `#5a5249` | `#b0a697` | `#5a5249` |
| `--vsub-accent-label` | `#a08558` | `#6e5431` | `#a08558`、`#b8905f`、`#a3937c`（合并；英文大写小标签） |
| `--vsub-highlight` | `#e8c79c` | `#7a4f25` | 搜索命中词 |
| `--vsub-input-border` | `rgba(196,154,108,.2)` | `rgba(110,84,49,.32)` | 输入坞、搜索框的描边（浅色下要更实） |
| `--vsub-cue-bar` | `transparent` | `#a0703f` | 当前字幕行 / 当前引用行，写成 `box-shadow: inset 2px 0 0 0 var(--vsub-cue-bar)`，只有浅色下才看得见 |
| `--vsub-shadow-pop` | `0 14px 34px rgba(0,0,0,.55)` | `0 14px 34px rgba(74,56,30,.14)` | 浮层、菜单、刻度条提示的阴影（`0 8px 20px rgba(0,0,0,.5)` 也换成它） |
| `--vsub-shadow-plate` | `0 18px 40px rgba(0,0,0,.45)` | `0 12px 28px rgba(74,56,30,.10)` | 印记卡阴影 |
| `--vsub-shadow-dock` | `none` | `0 1px 3px rgba(74,56,30,.06)` | 输入坞 |

零散的灰色按最接近的合并：`#948a7e` 并入 `fg-muted`；`#8f8578`、`#8c8275` 并入 `fg-subtle`；
`#c9a577` 并入 `accent-text`。

两条优先级规则（回答 opencode 的提问）：
- **输入框描边一律用 `--vsub-input-border`**，不走「rgba 原样保留」那条。范围包括侧边栏输入坞、侧边栏字幕搜索框、
  工作区顶部搜索框、工作区阅读页的逐字稿搜索框、项目概览的输入坞、对话区输入坞。
  深色下原来 `.18` 和 `.2` 两种透明度统一成 `.2`，属于合并。
- **浮层一律用 `--vsub-popover` + `--vsub-shadow-pop`**，包括 `ProjectMenu`。它原来的 `#1f1d1b` 和阴影
  `rgba(0,0,0,.5)` 与这两个令牌的深色值只差 1–3 个色阶，属于合并。

另外两个要看用途：
- `#161514`：当底色用时换成 `panel`；当铜色填充上的文字或图标色用时（比如发送键），换成 `accent-fg`。
- `rgba(211,169,120,.6)`（时间锚点上 × 的颜色）：换成 `rgb(var(--vsub-accent-rgb) / .7)`，属于合并。

`tailwind.config.js` 给新令牌加上类名（`bg-shelf`、`bg-rail`、`bg-popover`、`text-fg-strong`、
`text-fg-quiet`、`text-fg-faint`、`text-fg-disabled`、`text-accent-label`、`text-highlight` 等）。
阴影用 `shadow-[var(--vsub-shadow-pop)]` 这种写法即可。

**对比度**（已按 WCAG 公式验算）：浅色下所有文字令牌在 `panel` / `rail` / `shelf` / `surface` 四种底色上都 ≥ 4.5:1。
只有两个例外：`fg-faint` 约 4.0–5.0，只用在非当前行的时间码；`fg-disabled` 用于禁用态，不要求对比度。

---

## 3. 收拢写死的颜色

在 `src/entrypoints/sidepanel`、`workspace`、`shared` 和 `src/ui/components` 这几处的非测试代码里，
大约有 290 处 `#xxxxxx` / `rgba(…)`。逐个按 §2 替换成令牌。

- 不要新增 §2 以外的令牌。碰到表里没有的颜色，**先停下来问我**。
- `style={{…}}` 里的颜色同样改成 `var(--vsub-…)`，比如 `HitScaleRail.tsx`、`WorkspaceSearchResults.tsx`。
- 测试里断言写死颜色类名的（比如 `text-[#a08558]`），改成断言对应的令牌类。

**验收**：下面这条命令的输出为空。

```bash
grep -rnE "#[0-9a-fA-F]{6}\b|rgba?\(\s*[0-9]" src/entrypoints/sidepanel src/entrypoints/workspace src/entrypoints/shared src/ui/components --include=*.tsx | grep -v "\.test\."
```

SVG 里的 `currentColor` 不算写死，可以保留。

---

## 4. 字体：列表文字改衬线（深浅都改）

用户在 Windows 上对比了三种字体（雅黑常规 / 雅黑 Light / 衬线），选了衬线，也就是中文显示为宋体。
这一轮在工作区落地：

- **左栏（`NavTree.tsx`）**：字标旁的「工作区」、「项目」和「最近」两个小标题、项目名、会话名、「新会话」、「设置」。
- **右栏来源列表**：来源标题。
- **项目概览**：「最近对话」里每条会话的首句摘要。
- **搜索结果**：来源行的标题、知识命中上方的来源名。

写法是 `font-serif` 再加 `tracking-[0.02em]`。除了上面点名的这些，按钮文字、「可检索」「建立失败」这类状态小字、说明文字、
输入框的占位提示**保持无衬线**。左栏里的「新会话」「设置」虽然是按钮，但属于导航列表的一部分，**按点名清单改衬线**。

参照 `docs/prototype/workspace/*.dc.html` 里带 `uiserif` 类的元素。

---

## 5. 顺带修的遗留问题

工作区有两处错误提示还在用 Tailwind 的红色，不符合上一轮方案 §2.2：
- `ContextRail.tsx:523`：`border-[rgba(220,38,38,0.3)] bg-[rgba(220,38,38,0.08)] text-[#f87171]`
- `TranscriptViewTabs.tsx:188`：`bg-[rgba(220,38,38,0.1)] text-[#f87171]`

统一改成：`text-danger` 文字，底色 `rgb(var(--vsub-danger-rgb) / .08)`，不加描边。

---

## 6. 验收

```bash
npm run compile && npm test && npm run build
# §3 的 grep：输出为空
```

新增测试：
- `tailwind.css` 里藏书票三段的顺序和选择器正确（可以读 CSS 文本做断言）。
- 侧边栏和工作区挂载时会调用 `useTheme`；工作区的 `main.tsx` 不再强制加 `dark` 类。
- 左栏、来源标题等 §4 列出的元素带 `font-serif`。

浏览器手测（写明结果；**没做就写「未执行」**）：
- Options 分别切到浅色、深色、跟随系统，侧边栏和工作区是否实时跟着变。
- 浅色下的字幕态：当前行左侧是否有铜色竖条。
- 深色下和改动前对比截图：除 §2.2 写明「合并」的几处外，应当看不出差别。
