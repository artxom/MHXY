# 梦幻西游手游 macOS 本服摆摊空位监控工具 (`stall-monitor`)

面向 Apple Silicon Mac 上运行的《梦幻西游》手游（iOS-on-Mac 客户端 `com.netease.my`），定时无人值守巡检 **本服 → 摆摊 → 我要购买** 下的全部 **102 个目标品类**：

- **低级兽诀**（45 项）：`必杀` … `协防`
- **低级内丹**（23 项）：`迅敏` … `了然`
- **法宝精华**（34 项，位于左栏 `法宝` 分类下）：`碧玉葫芦·精华` … `清心咒·精华`（默认排除 `法宝碎片`）

当任意品类的**第一页存在空位**（即分页为 `0/0`，或分页为 `1/1` 且已占格数 `< 8`，哪怕只有 1 个空位如 `7/8` 也会命中；`1/1` 但 `8/8` 满页以及 `1/2+` 均视为已满）时，按分类汇总、标注 `[新增]` / `[持续]` 状态与价格区间，并通过多渠道推送提醒。

> **零第三方 Python 依赖**：仅使用 macOS 自带 / Python 3 标准库 + 轻量级原生 Swift Helper（Apple Vision OCR + CoreGraphics，本地自动编译，无需 `pip install`）。

---

## 一、安全保障机制

1. **硬编码禁区围栏（`FORBIDDEN_ZONES`）**：每次点击与拖拽前都会校验归一化坐标，严格拦截以下区域，命中即抛出 `SafetyViolationError` 并中止：
   - 底部 `购买`、`关注`、金币充值 `+`
   - 顶部 `我要出售`、`公示物品`
   - 右侧竖栏 `商会`、`商城`、`充值` 及弹窗右上角关闭 `×`
   - macOS 顶部标题栏与红黄绿按钮（`y < 0.05`）
2. **禁止盲点**：切回游戏后先截图识别当前画面状态（支持从 `摆摊`、`跨服`、`商会/商城`、主界面 HUD 以及 NPC 对话框安全恢复至 `本服 → 摆摊 → 我要购买`）；如处于登录页、断线、战斗或未识别界面，**立即安全中止**并发送异常告警（同类错误默认 120 分钟冷却防刷屏）。
3. **锁屏跳过与焦点恢复**：锁屏时自动跳过并记录日志；扫描结束后客户端保持在 `本服 → 摆摊 → 我要购买`，并在 `finally` 中自动切回扫描前的前台应用。
4. **弹窗抗干扰**：自动等待 `逛摊中，请稍候…` 加载完成及 `天命之弈 / 前往参与` 浮窗消失；8 格图标方差检测对右下角 `家园彩蛋` 浮窗免疫。

---

## 二、前置权限与快速开始

### 1. macOS 系统权限
在 **系统设置 → 隐私与安全性** 中，为运行终端（如 Terminal / iTerm / launchd 所属终端）或本工具开启：
- **屏幕录制（Screen Recording）**
- **辅助功能（Accessibility）**

### 2. 创建配置文件
```bash
cd /Users/artxom/code/MHXY/tools/stall-monitor
cp config.example.json config.json
```
`config.json` 已加入 `.gitignore`，不会误提交个人密钥。

### 3. 运行环境自检（只读，不点击游戏）
```bash
./stall-monitor doctor
```
首次运行如尚未编译 `bin/mhxy_helper`，工具会自动调用 `scripts/build-helper.sh` 编译 Swift 原生助手，然后输出权限状态、游戏窗口信息以及当前界面识别结果。

### 4. 测试通知通道
```bash
./stall-monitor test-notify
# 仅测试某一个渠道（例如 bark 或 pushplus）：
./stall-monitor test-notify --channel bark
```

### 5. 手动运行一次扫描
```bash
# 只读预检（不激活游戏、不点击）：
./stall-monitor scan-once --dry-run

# 快速活体抽测（每类扫描前 3 项，不发送通知）：
./stall-monitor scan-once --max-items 3 --no-notify

# 仅扫描指定分类或指定品名：
./stall-monitor scan-once --categories 低级兽诀,法宝精华
./stall-monitor scan-once --items 迟钝,愤恨,清心咒·精华

# 完整扫描全部 102 项并推送：
./stall-monitor scan-once

# 排障时保存全过程截图与 JSON：
./stall-monitor scan-once --max-items 2 --no-notify --debug-dir /tmp/mhxy-debug
```

---

## 三、手机 / 微信通知渠道配置指南

所有渠道相互隔离、并发发送，单个渠道失败不影响其余渠道。在 `config.json` 的 `notifications` 中将对应渠道的 `"enabled"` 改为 `true` 并填入凭据即可同时启用多个渠道。

### 1. macOS 本机系统通知（默认开启）
```json
"macos": {
  "enabled": true,
  "sound": "Glass"
}
```

### 2. iPhone / iPad：Bark 推送（推荐，原生 APNs 秒达，支持多人同时推送）
1. 在 App Store 下载安装 **Bark**。
2. 打开 Bark App，点击右上角复制你的专属推送地址，例如 `https://api.day.app/AbCdEf123456/`，其中 `AbCdEf123456` 即为 `device_key`（直接粘贴完整 Bark URL 或 `curl` 片段也可，工具会自动提取 Key）。
3. **推送给多位 iPhone 好友**：将自己和好友的 Bark Key 填入 `device_keys` 数组（与 `device_key` 同时配置时会自动按序去重）；每个好友独立发送，单个无效 Key 不会影响其他好友正常接收。
4. 如使用自建 Bark 服务，把 `server_url` 改为自建域名（或直接填完整 `push_url`）。
5. 配置示例：
```json
"bark": {
  "enabled": true,
  "server_url": "https://api.day.app",
  "device_key": "AbCdEf123456",
  "device_keys": [
    "FriendKey001",
    "FriendKey002"
  ],
  "push_url": "",
  "sound": "bell",
  "group": "梦幻摆摊",
  "level": "active"
}
```
> `level` 可选：`active`（默认亮屏）、`timeSensitive`（时效性通知，可穿透专注模式）、`passive`（静默）。单人使用时 `device_keys` 留空 `[]` 即可。

### 3. 微信推送：PushPlus（微信公众号直推）
1. 访问 [pushplus.plus](https://www.pushplus.plus/) 并微信扫码登录，关注「pushplus 推送加」公众号。
2. 在「一对一推送」页面复制你的 `token`（如需发给多人/群组，可在「一对多」创建群组并填写 `topic`）。
3. 配置示例：
```json
"pushplus": {
  "enabled": true,
  "token": "你的_PUSHPLUS_TOKEN",
  "template": "txt",
  "topic": "",
  "channel": "wechat"
}
```

### 4. 微信推送：Server酱（Turbo / Server酱³）
1. 访问 [sct.ftqq.com](https://sct.ftqq.com/)（Turbo 版）或 Server酱³ App，绑定微信后获取 `SendKey`（Turbo 版以 `SCT` 开头，Server酱³ 以 `sctp` 开头，工具均会自动识别对应接口地址）。
2. 如需自定义完整接口地址，可直接填写 `url`。
3. 配置示例：
```json
"serverchan": {
  "enabled": true,
  "sendkey": "SCTxxxxxxxxxxxx",
  "url": ""
}
```

### 5. 微信推送：WxPusher
1. 访问 [wxpusher.zjiecode.com](https://wxpusher.zjiecode.com/) 创建应用获取 `appToken`（以 `AT_` 开头）。
2. 使用微信扫描该应用二维码关注后，在「用户列表」或公众号消息中复制个人 `UID`（以 `UID_` 开头）。
3. 配置示例：
```json
"wxpusher": {
  "enabled": true,
  "app_token": "AT_xxxxxxxxxxxx",
  "uids": [
    "UID_xxxxxxxxxxxx"
  ]
}
```

### 6. 企业微信群机器人 Webhook（WeCom）
1. 在企业微信群右上角 → **群机器人 → 添加机器人**，复制生成的 Webhook 地址。
2. 配置示例：
```json
"wecom_webhook": {
  "enabled": true,
  "webhook_url": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=你的KEY",
  "msgtype": "text"
}
```
> 个人微信绑定企业微信后，也可直接在微信中接收企业微信消息提醒。

### 7. 自定义 Webhook (`custom_webhook`)
发送标准 JSON POST（含 `event`、`title`、`subtitle`、`body`、`timestamp`、`data`），方便对接飞书、钉钉中转或自建服务：
```json
"custom_webhook": {
  "enabled": true,
  "url": "https://your-server.example.com/hook",
  "headers": {
    "Authorization": "Bearer YOUR_TOKEN"
  }
}
```

---

## 四、30 分钟定时后台运行（`launchd` 与 `daemon`）

### 方式 A：推荐 — macOS `launchd` LaunchAgent（开机登录自启、每 30 分钟执行）
```bash
# 安装并启动（默认 StartInterval = 1800 秒，写入 ~/Library/LaunchAgents/com.mhxy.stall-monitor.plist）
./stall-monitor launchd install

# 自定义间隔（例如 20 分钟）并在安装时立即触发一次：
./stall-monitor launchd install --interval 1200 --run-at-load

# 查看运行状态与日志路径：
./stall-monitor launchd status

# 卸载并移除定时任务：
./stall-monitor launchd uninstall
```
运行日志位于：
- `tools/stall-monitor/logs/launchd.stdout.log`
- `tools/stall-monitor/logs/launchd.stderr.log`

> **提示**：如使用 `launchd` 定时任务，若遇到提示缺少屏幕录制/辅助功能权限，请确认系统设置中已授权运行 `stall-monitor` 的 `python3` / `bash` 或改用前台 `daemon` 模式在已授权终端中运行。

### 方式 B：前台常驻循环（`daemon`）
```bash
# 默认每 1800 秒（30 分钟）扫描一轮，Ctrl+C 优雅退出
./stall-monitor daemon

# 自定义间隔（单位：秒）
./stall-monitor daemon --interval 1800
```

---

## 五、筛选监控范围与输出状态

在 `config.json` 的 `scan` 中可灵活配置：
- `enabled_categories`：启用分类列表（默认 `["低级兽诀", "低级内丹", "法宝"]`，兼容别名 `"法宝精华"`、`"低级兽决"`）。
- `include_items`：白名单（为空时扫描启用分类下全部 102 项；填写后仅扫描白名单内品名，如 `["迟钝", "愤恨", "清心咒·精华"]`）。
- `exclude_items`：排除名单（默认 `["法宝碎片"]`）。
- `notify_on_empty`：无空位时是否也发送通知（默认 `false`，0 空位静默）。

本地状态文件（位于 `tools/stall-monitor/state/`，均已 gitignore）：
- `state/latest.json`：最近一次扫描完整结果与空位列表，用于下轮 `[新增]` / `[持续]` 对比。
- `state/inventory.json`：五开仓库库存记录。
- `state/github_sync_state.json`：最近一次同步至 GitHub `live-data` 分支的状态记录。
- `state/alert_state.json`：各类异常告警的最近发送时间，用于 120 分钟冷却去重。

---

## 六、GitHub 实时看板桥梁同步 (`github_sync`)

在 `config.json` 中启用 `github_sync` 后，每次 `scan-once` 扫描完成（以及桌面端修改五开库存后）会自动将脱敏精简后的 `snapshot.json` 单提交覆盖推送至独立分支 `live-data`，供 GitHub Pages 网页（如 `https://artxom.github.io/MHXY/`）秒级拉取展示；同时 Bark 推送默认附带该看板链接，手机点通知即可直达详情页。

```bash
# 仅构建并校检快照大小，不推送
./stall-monitor sync-github --dry-run

# 立即将当前最新采集结果与五开库存同步到 GitHub live-data 分支
./stall-monitor sync-github
```
