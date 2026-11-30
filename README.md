# Codex Statusbar

在 Codex 桌面版（ChatGPT.app）**输入框上方**常驻一条实时状态栏：生成速度、本轮/会话累计、上下文占用、今日合计。数据按当前对话严格隔离，绝不串号。

![状态栏整体形态](docs/preview.png)

支持 **macOS** 与 **Windows**。不修改 Codex 本体文件（不受 asar 完整性校验影响），只通过 CDP 注入 DOM。

## 功能

- **CDP 注入状态栏**：嵌入输入框面板内部（in-card，zcode v80 同款机制），切换对话、页面重渲染都不会丢失
- **对话隔离**：侧边栏选中线程为唯一权威信号（首页/新建对话页自动判空显示零值），fail-closed 防串号
- **实时指标**：生成速度（生成中实时估算 / 空闲精确均值双层口径）、本轮与官方线程累计双口径、缓存命中率、上下文用量、工具调用、今日合计
- **悬停明细**：鼠标停在任意格子上显示结构化拆分（输入/缓存/推理 token、折算系数、模型明细、统计时间范围）

| 生成速度 | 本轮 | 会话累计 |
| --- | --- | --- |
| ![生成速度明细](docs/tps.png) | ![本轮明细](docs/turn.png) | ![会话累计明细](docs/session.png) |
- **配置面板**：状态栏右侧 ⚙ 打开——8 项显示开关、字号 9–18px、数字格式（k/M 或 万/亿），存 localStorage 持久化
- **守护自愈**：watchdog 检测 app 无调试端口自动带参重启（带失败冷却，避免重启循环）；LaunchAgent / 计划任务保活

## 安装

### macOS

依赖：Node.js ≥ 22（内置 WebSocket/fetch，nvm 安装也可）

```bash
git clone <本仓库> codex-statusbar
cd codex-statusbar/scripts/macos
./install.sh
```

脚本做三件事：注册 LaunchAgent（`com.codex.statusbar.watchdog`，开机自启 + 进程守护）→ 若 app 已在跑但无调试端口则优雅退出 → 带参重启并拉起注入器。

卸载：

```bash
./uninstall.sh
```

### Windows

依赖：Node.js ≥ 22、PowerShell

```powershell
git clone <本仓库> codex-statusbar
cd codex-statusbar
powershell -ExecutionPolicy Bypass -File .\scripts\windows\launch-codex-debug.ps1
```

Windows 脚本来自上游 [codex-statusline](https://github.com/yexujinli/codex-statusline)（MSIX 包需 COM 激活传参），守护与自启按上游 watchdog + 计划任务方式接入。**Windows 部分未在 macOS 开发机上实测，如遇问题请参照上游 README 排查。**

## 架构

```
launch-codex-debug（带 --remote-debugging-port=9224 启动 Codex）
        │
        ▼
injector.mjs（常驻 Node 进程）
  ├─ CDP 轮询（2.5s，500ms 切片响应切换通知）
  ├─ 每页面注入 INSTALL_SCRIPT：DOM 状态栏 + React fiber 会话识别
  └─ 数据层：读 ~/.codex/sessions/**/rollout-*.jsonl
       ├─ token_count 事件 → total/last/上下文窗口（大文件只读头 4KB + 尾 512KB）
       ├─ turn_context → 实际模型名
       └─ function_call 计数（全量正则 + mtime 缓存）
```

- Codex 桌面版开启了 `EnableEmbeddedAsarIntegrityValidation`，修改 app.asar 会被拒启动，因此走 CDP 外部注入而非文件篡改
- app 自动升级不影响注入器；若升级后 DOM 结构变化导致选择器失效，需同步更新 `injector.mjs` 内的选择器

## 实现文档

- [布局机制](docs/layout-mechanism.md)——状态栏如何嵌入输入框面板内部（插入点/宽度/视觉/存活四要素与踩坑记录）

## 来源与致谢

- 注入与数据方案基于 [codex-statusline](https://github.com/yexujinli/codex-statusline)（Windows）重构
- 指标设计参考 [codex-token-statusbar](https://github.com/Lengbumo/codex-token-statusbar)（悬浮窗版）
