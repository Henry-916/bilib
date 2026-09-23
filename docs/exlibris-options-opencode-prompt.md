# 交给 opencode 的任务：设置页换藏书票皮肤

你在 vSub Agent 仓库里工作，这是一个 WXT + React 的 Chrome MV3 扩展，TypeScript strict。请在分支 `refactor/exlibris-options` 上做。

侧边栏和工作区已经是「中古藏书票」皮肤，深浅两版都有，跟随 Options 页的主题设置。
这一轮把 Options 设置页也换成同一套皮肤。

## 先读

1. `docs/exlibris-options-tech-plan.md`：**这就是需求本身，逐条照做。** 和它冲突的地方以它为准。
2. `docs/prototype/options/*.dc.html`：设计稿，`O*` 是深色，`LO*` 是浅色。这些是标注稿，不能在浏览器里直接打开，只看结构和样式值。
3. `AGENTS.md`
4. 参考已经做完的部分：
   - `src/assets/tailwind.css` 里的藏书票三段令牌，以及 `tailwind.config.js` 里的类名
   - 侧边栏 `App.tsx` 里的 `Switch`，看它的样子，**不要改它**
   - `src/entrypoints/sidepanel/main.test.ts`，看 `data-skin` 是怎么测的

## 硬性约束

- 只改方案 §0 允许的路径。**不新增令牌，不改 `tailwind.css`、`tailwind.config.js`。** 遇到表里没有的颜色，停下来问我。
- 文案沿用现有代码里的文字，只有方案里明确写出的新文字才换。设计稿里的文案只是示意。
- `Settings` 的结构、消息类型和保存逻辑都不动。
- 本地数据页的清理从 `window.confirm` 改成原地确认，这是这一轮**唯一**的行为变更。另外新加三个小交互：提供商卡的「设为当前使用」、密钥的显示 / 隐藏、主题卡与字号的单选。除此之外不许加功能。
- 不许为了让测试通过而 `.skip`、放宽断言，或删掉仍然有效的测试。

## 建议的提交顺序

每个 commit 单独检出，都要能通过 `npm run compile` 和 `npm test`。

1. `main.tsx` 挂上 `data-skin`，重写 `styles.ts`，新增 `controls.tsx`（§1、§2）
2. 整体布局：书架导航、页头与保存、去掉图标和上下两条保存栏（§3.1）
3. 四个出稿页：模型提供商、字幕与翻译、外观、本地数据（§3.2–3.5）
4. 其余六页，包括 `McpPanel.tsx` 和 `KnowledgeRetrievalPanel.tsx`（§4）
5. 收尾：跑 §6 的 grep 直到输出为空，补齐 §5 的测试

## 交付报告

1. commit 列表，每条写 hash 和标题
2. `npm run compile && npm test && npm run build` 的结果，以及 §6 那条 grep 的**原样输出**
3. 颜色和样式里凡是你拿不准的，逐条列出：原来的类 → 用了什么 → 为什么
4. 测试改动清单：文件:行号 → 改了什么 → 为什么；并说明它测的是「行为不变、只换找法」还是「行为变了」
5. 浏览器手测：按方案 §6 逐项写「通过 / 有问题 / 未执行」。**没亲手做过的就写「未执行」，不要推测结果。**

遇到方案没覆盖、又会影响观感或行为的问题，停下来问我。
