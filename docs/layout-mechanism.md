# 状态栏嵌入输入框面板的实现机制（已验证方案，勿再踩坑）

目标形态：状态栏作为输入框面板**内部最底部一行**，与面板同宽同背景，参数行（+/完全访问/模型/发送）正下方，零遮挡零溢出。参考 zcode-token-usage-statusbar v80 的 in-card 形态。

## 核心机制（四条，缺一不可）

### 1. 插入点：grid 单元格内部末尾，绝不碰 grid 子元素序列

ChatGPT 输入区是 CSS grid（Footer 为 grid 容器）：
- `col-start-1 row-start-2` 单元格 = 左侧参数行（+/完全访问/附件数）
- `col-start-3 row-start-2` 单元格 = 右侧（上下文环形 + 模型选择 + 发送按钮）

条 append 到**左侧单元格内部末尾**（参数行之后自占一行）。**绝不能用 `insertBefore(node, row.nextSibling)` 插到 grid 容器的子元素序列里**——条会成为 grid item 插在 col1 与 col3 之间，把 col3（模型/进度）挤进隐式区域 rect 归零（实测踩坑，页面需刷新恢复）。

锚点查找用**确定性 grid 定位类名**：从"完全访问"按钮向上找第一个带 `col-start-*` 与 `row-start-*` 类的祖先。**不要按元素高度猜祖先**——布局一变就命中错误容器（曾把 24px 的条塞进 114px 小格，内容全部隐藏）。

### 2. 宽度：面板内容区实际宽度 px（JS 动态设置）

该 grid 的列宽**本就由条内容参与撑定**：
- `width:100%` + content-box → 溢出 20px 出横向滚动条（缺 `box-sizing:border-box`）
- `width:0 + min-width:100%`（零贡献）→ 轨道塌缩到 94px，参数行被压扁（模型/进度消失）

正确做法：`width = min-width = max-width = 参数行 rect.width`（即面板内容区实际宽度 px，`box-sizing:border-box`）。固定像素既撑住轨道（参数行恢复应有宽度）又正好填满不溢出。窗口/面板尺寸变化时由存活机制重设。

### 3. 视觉：全抹掉，卡片样式即条样式

```css
position: static; background: none; border: 0; border-radius: 0;
box-shadow: none; backdrop-filter: none; padding: 1px 10px 2px; width: 100%;
```

条自身不带任何视觉外壳，与面板背景无缝融合（zcode：与对话框融为一体，用户指定）。

### 4. 存活：React 删了就重插

条活在 React 管理的 DOM 里，重渲染会删它——**删了就重插**：
- MutationObserver（rAF 合并）+ 1.5s 常驻定时双保险
- 锚点快速路径：`previousSibling === 参数行` 时跳过重插，避免反复重排
- **重装脚本时必须 `clearInterval` 旧常驻定时器**（旧闭包引用旧 ensure，会持续把位置/位置改回旧逻辑，实测三次"改了没生效"皆因此）
- **每次改 INSTALL_SCRIPT 必须升 VERSION**：版本守卫在版本相同时拒绝重装，改动不生效（实测踩坑三次）

## 内容自适应（zcode v66 思路）

格子装不下时分级收缩：先隐次数/失败标（`csl-sub`/`csl-fail`），再按优先级隐整格（today → tps → session → turn）；已收状态下明显宽裕（差 60px 以上）则逐级放回——数字变小/窗口变宽自适应恢复。**首测延迟一帧**（innerHTML 写入后字体/布局未稳定，立即测 scrollWidth 会误判装不下）。溢出时右缘 26px 渐隐（mask-image）。分隔点与格子同 key，隐藏格时同步隐藏避免空洞。

## 宽度获取方式

- 面板全宽（含内边距）：`composerCard().getBoundingClientRect().width`（圆角 ≥18 的可见祖先，即 ComposerLayoutRoot）
- **内容区宽（条应该用的）**：参数行单元格 `rect.width`（= 面板全宽 - 左右内边距）
- 二者都在 `ensure()` 内实时读取，随窗口变化由存活机制刷新
