# MHXY 藏宝阁五开分析与低成本提升顾问

> **MHXY CBG Squad Analyzer** — 面向《梦幻西游手游》玩家的 Windows 桌面端工具（Electron + React + TypeScript + 本地 SQLite WASM），基于**纯藏宝阁链接解析** + **确定性数值/性价比计算引擎** + **双槽位 OpenAI 兼容大模型（DeepSeek 等）工具调用与长期记忆账本**，专为五开 / 固定队协同、单号深度体检与藏宝阁选号对比打造。

---

## 核心功能亮点

1. **纯藏宝阁链接双通道导入（无需截图 OCR）**
   - **Tier 1 零登录直连解析**：粘贴任意藏宝阁分享链接或含杂字的微信分享文案，自动提取 `serverid` / `ordersn` / 分享售价，直连拉取完整角色数据（属性面板、6件装备含**双独立宝石孔**、熔炼、特技/特效、器灵、万象星盘/星印、轮回令、法宝两仪四象、召唤灵资质/技能/内丹/宠装/纹饰、8项修炼、经脉、潜能果、货币）。
   - **Tier 2 内置浏览器一键提取**：内置独立持久化会话窗口（`persist:cbg`），可在窗口内正常登录藏宝阁、浏览商品页获取实时挂牌价与亮点，并点击「一键提取当前角色」（绝不绕过任何验证码或登录墙）。
   - **本地 JSON 导入 & 历史快照对比**：支持导入原始 JSON / 样本档案，同一角色多次导入自动保留历史版本并生成 Diff 变化报告。

2. **客观确定性数值与最低成本引擎（拒绝模型口算幻觉）**
   - **双币种分离计算（银币 vs 金币 `100:1`）**：严格区分「**零金币·纯闲置银币立升**」（低级双孔宝石不对称补孔、未满修炼、法宝升级）与「**高性价比金币方案**」。
   - **精确宝石与修炼公式**：严格按每件装备 **2 个独立宝石孔** 与 `2^(n-1)` 合成公式、等级段上限（精锐 69 / 勇武 89 / 神威 115）和区服物价计算每点属性成本与 ROI 排序。
   - **五开协同诊断**：
     - **配速链与防乱敏检测**：按 `封系 → 辅助 → 物理 → 法系 → 龟速` + 配速血宠排序，按 `±5%` 战斗波动校验相邻单位 `≥10%` 安全速度差，优先给出免费「加点微调（1敏=1.5速）」方案。
     - **全队特技覆盖矩阵**：检测罗汉/晶清/玉清/笑里/野兽/放下/冰清/破血/慈航覆盖与愤怒腰带配置，标出缺口与冗余。
     - **召唤灵池体检**：检查首发攻/群法/配速/龟速/驱鬼感知覆盖及空宠装、低层内丹、缺纹饰问题。
   - **藏宝阁候选号 PK 对比**：自动折算标价 + 必补硬伤修复成本（扣除号上闲置银币/金币），给出落地总成本与胜出结论。

3. **双槽位 LLM 策略顾问 + 3 层上下文 + 长期记忆账本**
   - **双槽位独立配置**：`主推理模型 (reasoning)`（如 DeepSeek-Reasoner / DeepSeek-Pro / GPT-4.1）负责深度问答与实时 **Tool Calling** 调用确定性引擎；`轻量整理模型 (fast)`（如 DeepSeek-Chat / Flash）负责战后记忆提炼与会话命名。两槽均支持独立 `Base URL`、`API Key`、`Model`、可选 `HTTP/HTTPS 代理` 与连通性测试。
   - **3 层上下文注入**：
     1. **Layer 1（常驻事实）**：当前队伍/角色最新快照 + 确定性引擎预检摘要 + 已生效长期记忆账本。
     2. **Layer 2（中文 BM25 召回）**：内置纯 TypeScript 中文双字（CJK Bigram）BM25 检索引擎，毫秒级检索历史问答、历史计算日志与 `sync-workspace/knowledge/*.md`。
     3. **Layer 3（实时工具调用）**：对话中实时调用 10 个确定性计算工具，前端透明展示思考过程与工具入参/出参，并自动写入 `calculation_logs`。
   - **战后记忆提炼（人机确认）**：每轮对话后自动提炼预算约束、配速目标、待购清单等记忆提案，用户确认或编辑后写入长期记忆并同步为纯文本 Markdown。

4. **双轨存储 & Antigravity `sync-workspace/` 热加载协作**
   - 本地 `sql.js`（纯 WebAssembly SQLite，零原生 C++ 编译痛点，原子写盘）存储结构化数据与历史记录。
   - 可配置的纯文本 `sync-workspace/` 目录由 `chokidar` 实时监听热重载，包含区服物价表、规则配置、中文攻略知识库与记忆账本，方便在 macOS 上配合 Antigravity / Gemini 持续迭代并同步至 Windows。

---

## 本地开发与运行（macOS / Windows）

### 环境要求
- Node.js 22 LTS（或 Node 26）与 npm 10+

### 常用命令

```bash
# 1. 安装依赖（国内网络可加 npmmirror 与 ELECTRON_MIRROR 加速）
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" npm install --registry=https://registry.npmmirror.com

# 2. 启动桌面端开发模式（Vite 热更新 + Electron 主进程）
npm run dev

# 3. 严格 TypeScript 类型检查（渲染进程 + Electron 主进程）
npm run typecheck

# 4. 运行全部 Vitest 单元测试与端到端集成测试
npm test

# 5. 构建生产产物（dist/ + dist-electron/）
npm run build
```

---

## Windows `.exe` 打包指南

### 方式一：GitHub Actions 自动构建（推荐，macOS 开发者零门槛出包）
仓库已内置 [`.github/workflows/build-windows.yml`](./.github/workflows/build-windows.yml)，推送到 `main`、打 `v*` 标签或在 GitHub Actions 页面点击 **Run workflow** 即可在 `windows-latest` 上自动执行：
1. `npm ci` + `npm run typecheck` + `npm test`
2. `npm run package:win`
3. 自动上传两个 Windows x64 产物供直接下载：
   - **NSIS 安装包**：`MHXY-CBG-Squad-Analyzer-<version>-win-x64-setup.exe`
   - **绿色免安装便携版**：`MHXY-CBG-Squad-Analyzer-<version>-win-x64-portable.exe`

### 方式二：Windows 本机直接打包

```powershell
npm ci
npm run package:win
```
打包产物位于 `release/<version>/` 目录。内置 `sync-workspace/` 规则与默认物价会随 `extraResources` 自动打包，首次启动时自动初始化到用户数据目录。

---

## 使用 Antigravity 维护知识库与跨机同步 (`sync-workspace/`)

`sync-workspace/` 是完全可读的纯文本目录，支持在应用 **「区服物价与知识库」→「切换同步目录」** 中指向你的 Git 仓库或网盘同步目录（OneDrive / iCloud / 坚果云 / Syncthing）：

```text
sync-workspace/
├── rules/
│   ├── level-brackets.json     # 69/89/115 上限、修炼经验曲线与 PVE/PVP 面板基线
│   ├── gems.json               # 9种宝石槽位、属性收益、2^(n-1) 与宝石锤公式
│   ├── sects.json              # 14大门派定位、配速优先级与属性换算公式
│   ├── fabao.json              # 19种法宝两仪/四象与门派推荐
│   └── stunts-and-squad.json   # 16种特技愤怒、防乱敏配速阈值与五开宝宝池
├── prices/
│   └── default-server.json     # 可编辑区服物价表（1级宝石银币、兽决/内丹/器灵/星印金币）
├── knowledge/
│   ├── 01-lowest-cost-upgrade-priority.md
│   ├── 02-squad-speed-and-synergy.md
│   ├── 03-currency-and-cbg-valuation.md
│   └── 04-qiling-xingyin-lunhui-2026.md
└── memory/
    ├── README.md               # 记忆账本格式规范
    └── squad-*.md / global.md  # 应用自动导出的长期记忆 Markdown
```

**推荐跨机工作流**：
1. 在 macOS 上用 Antigravity 更新 `sync-workspace/knowledge/*.md`、版本规则 `rules/*.json` 或区服物价 `prices/*.json`。
2. 通过 `git push` 或网盘同步到 Windows 电脑。
3. Windows 桌面端运行中通过 `chokidar` **自动热重载（300ms 防抖）** 并刷新中文检索索引，无需重启应用；若某 JSON 文件改错格式，界面会温和提示具体文件名与错误行，绝不崩溃。

---

## 在线实时看板（GitHub Pages + `live-data` 数据桥梁）

本项目支持将本地采集到的**本服摆摊行情（含全量 90+ 品类价格与第一页空位）**及**五开仓库库存**脱敏同步至独立数据分支 `live-data`，由 GitHub Pages 提供互联网实时访问页面：

- **在线访问地址**：`https://artxom.github.io/MHXY/`（由 [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml) 自动构建部署）
- **数据同步机制**：
  - 本地采集完成（`scan-once` / 定时轮询）或客户端修改五开库存后，自动将精简脱敏后的 `snapshot.json` 单提交覆盖推送到独立孤儿分支 `live-data`，**不污染 `main` 提交记录、不触发 CI 打包、绝不同步 `config.json` / Bark Key / 本地数据库**。
  - Bark 手机推送支持自动附带在线看板 URL，点击通知即可在手机浏览器查看可出货清单、空位看板、五开库存与全量行情表。
- **手动命令行同步**：
  ```bash
  cd tools/stall-monitor
  ./stall-monitor sync-github
  ```

---

## 架构文档

完整模块边界、SQLite 表结构、冻结 IPC 契约与服务接口详见 [`DESIGN.md`](./DESIGN.md)。
