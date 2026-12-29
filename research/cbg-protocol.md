# 梦幻西游手游 藏宝阁 (CBG) 协议逆向与采集规范

> 面向 `cbg-importer`（`electron/services/cbg/`）的工程规格文档。全部结论均基于 2026-12-26 对真实分享链接及网易官方前端脚本（`main.js` / `79.js` / `8165.js` / `game_auto_config.js` / `all_server_list.js`）的实测验证。

---

## 1. 实测结论与访问模式判定（核心发现）

### 1.1 真实样本验证
- **实测链接**：`https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ?app_share_from=share&from_shareid=2409150701728-FG5O0JGTO0PJSESV&share_price=546600&...`
- **实测角色**：`空白太黑` | **七区·佳人有约** (`serverid=832`) | **89级 勇武 女儿村（飞燕女）** | **总评分 47215**（人物评分 28653）| **分享售价 ¥5,466**（`share_price=546600` 分）
- **已落盘黄金样本**：
  - 原始官方 JSON：[fixtures/cbg-sample-raw.json](file:///Users/artxom/code/MHXY/fixtures/cbg-sample-raw.json)（115 KB，`GET /cgi/api/get_equip_desc` 实测原样）
  - 解析后 `CharacterSnapshot`：[fixtures/cbg-sample.json](file:///Users/artxom/code/MHXY/fixtures/cbg-sample.json)（严格对齐 [src/shared/types.ts](file:///Users/artxom/code/MHXY/src/shared/types.ts)）

### 1.2 接口鉴权矩阵（Direct HTTP Fetch vs Electron BrowserWindow）

| 端点 / 静态资源 | 方法 | 是否需登录 | 实测结果 | 用途 |
| :--- | :--- | :---: | :--- | :--- |
| `https://my.cbg.163.com/cgi/api/get_equip_desc?serverid={serverId}&ordersn={ordersn}` | `GET` | **否（公开直连）** | **HTTP 307** 重定向至 `https://cbg-other-desc.res.netease.com/my/static/equipdesc/{ordersn}.json`，返回完整 115 KB 角色 JSON（`version` + `equip_desc`），无 Cookie、无验证码、无风控 | **主采集通道（Tier 1）**：获取 100% 角色游戏内全量数据（属性/货币/装备/宝石/熔炼/特技/特效/器灵/星印/轮回令/法宝/召唤灵/内丹/宠物装/星石/坐骑/纹饰/修炼/技能/阵法/经脉/晶石/潜能果/仓库） |
| `https://cbg-my.res.netease.com/js/all_server_list.js` | `GET` | **否（公开 CDN）** | **HTTP 200**，声明 `var server_data = {...}` | 将 `serverid`（如 `832`）映射为 `area_name` + `server_name`（如 `七区·佳人有约`） |
| `https://cbg-my.res.netease.com/js/game_auto_config.js` | `GET` | **否（公开 CDN）** | **HTTP 200**（3.4 MB），声明 `var CBG_GAME_CONFIG = {...}` | 官方全量 ID 字典（门派/宝石/属性/特技/特效/器灵/星印/轮回令/法宝/召唤灵/技能/物品/坐骑/经脉） |
| `https://my.cbg.163.com/cgi/api/get_equip_detail` | `POST` / `GET` | **是（强制登录）** | 返回 `{"status": 2, "status_code": "SESSION_TIMEOUT", "msg": "请先登录再查看"}`（页面 `CBG_CONFIG.RestrictAnonymousBrowsing = true` 且 `RestrictWXAnonymousBrowsing = true`） | **增强/兜底通道（Tier 2）**：仅当需要实时售价（改价后与 URL `share_price` 不一致）、公示期/上架状态/收藏数/官方亮点标签，或 `get_equip_desc` 404/403 时使用 |

> **合规红线**：严禁绕过任何登录态、验证码或反爬挑战。Tier 1 仅调用公开的 `get_equip_desc` 与静态 CDN 字典；当用户需要实时挂牌价或遇到需登录场景时，**必须**在内置 Electron `BrowserWindow` 中由用户手动登录并点击「一键提取当前角色」。

---

## 2. CBG 链接格式与 URL 解析器规范

### 2.1 已知官方路由与分享链接形态
从 `main.js` 路由表与实际分享场景确认，梦幻西游手游藏宝阁存在以下链接形态：

1. **标准 H5 / App 分享链接（最常见）**
   `https://my.cbg.163.com/cgi/mweb/equip/{serverId}/{ordersn}?app_share_from=share&share_price=546600&...`
2. **H5 短路由 (`productDetail-v2`)**
   `https://my.cbg.163.com/cgi/mweb/e/{serverId}/{ordersn}?...`
3. **带查询参数的旧版 / PC / 分享文本混排**
   - 微信/QQ 复制的分享文案往往带有前后中文描述，如：`#梦幻手游藏宝阁# 发现了一个不错的宝贝！https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ?share_price=546600`
   - Query 形式：`https://my.cbg.163.com/...?...serverid=832&ordersn=202612200001716-832-SSQVRM7XQDOQ`
   - 注意：`ordersn` 本身格式为 `{timestamp}-{serverId}-{alnum12}`（如 `202612200001716-832-SSQVRM7XQDOQ`），其中第二段即为 `serverId`，可作为交叉校验或兜底提取。

### 2.2 推荐解析实现（对应 `ParsedCbgUrl`）

```ts
const URL_IN_TEXT_RE = /https?:\/\/my\.cbg\.163\.com\/[^\s"'<>，。！？）】]+/i;
const PATH_EQUIP_RE = /\/cgi\/mweb\/(?:equip|e)\/(\d+)\/([A-Za-z0-9_-]+)/i;
const ORDERSN_SERVER_RE = /^\d+-(\d+)-[A-Za-z0-9]+$/;

export function parseCbgUrl(input: string): ParsedCbgUrl {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(URL_IN_TEXT_RE);
  const rawUrl = urlMatch ? urlMatch[0] : trimmed;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { rawUrl: input, serverId: '', ordersn: '', normalizedUrl: '', isValid: false, error: '无效的 URL 格式' };
  }

  if (!/^my\.cbg\.163\.com$/i.test(url.hostname)) {
    return { rawUrl, serverId: '', ordersn: '', normalizedUrl: '', isValid: false, error: '仅支持梦幻西游手游藏宝阁 (my.cbg.163.com) 链接' };
  }

  let serverId = '';
  let ordersn = '';
  const pathMatch = url.pathname.match(PATH_EQUIP_RE);
  if (pathMatch) {
    serverId = pathMatch[1];
    ordersn = pathMatch[2];
  } else {
    ordersn = url.searchParams.get('ordersn') || url.searchParams.get('game_ordersn') || '';
    serverId = url.searchParams.get('serverid') || url.searchParams.get('serverId') || '';
    if (!serverId && ORDERSN_SERVER_RE.test(ordersn)) {
      serverId = ordersn.match(ORDERSN_SERVER_RE)![1];
    }
  }

  if (!serverId || !ordersn) {
    return { rawUrl, serverId, ordersn, normalizedUrl: '', isValid: false, error: '未能从链接中解析出 serverId 或 ordersn' };
  }

  const sharePriceRaw = url.searchParams.get('share_price');
  const sharePriceFen = sharePriceRaw && /^\d+$/.test(sharePriceRaw) ? Number(sharePriceRaw) : undefined;

  return {
    rawUrl,
    serverId,
    ordersn,
    normalizedUrl: `https://my.cbg.163.com/cgi/mweb/equip/${serverId}/${ordersn}`,
    sharePriceFen,
    isValid: true,
  };
}
```

---

## 3. Electron 双层采集架构设计

### 3.1 Tier 1：直连高速采集（首选，无需登录，< 300ms）

1. 调用 `parseCbgUrl(rawInput)` 得到 `serverId`、`ordersn`、`sharePriceFen`。
2. 发起 `GET https://my.cbg.163.com/cgi/api/get_equip_desc?serverid=${serverId}&ordersn=${ordersn}`：
   - 设置 `redirect: 'follow'`（自动跟随 307 到 `cbg-other-desc.res.netease.com/my/static/equipdesc/{ordersn}.json`）。
   - 携带常规移动端 `User-Agent` 与 `Referer: https://my.cbg.163.com/cgi/mweb/equip/${serverId}/${ordersn}`，超时 15s。
   - 校验响应为 JSON 且包含 `equip_desc` 字段（string 或 object）。
   - 若返回 HTTP 403/404 或 `status === 2`（`SESSION_TIMEOUT`）或非 JSON，立即返回 `{ ok: false, requiresBrowser: true, error: '...' }`，引导前端一键切到 Tier 2 内置浏览器。
3. 字典解析（本地缓存 + 静态兜底）：
   - 启动/首次采集时拉取并持久化到 `app.getPath('userData')/cbg-cache/`：
     - `all_server_list.js`（TTL 7 天，正则提取 `var server_data = ({...});` 后 `JSON.parse`，严禁在主进程随意 `eval` 不可信代码——提取首个 `{` 到末尾 `}` 做纯 `JSON.parse` 即可！实测 `all_server_list.js` 与 `game_auto_config.js` 的右侧赋值体均为**严格合法 JSON**！）
     - `game_auto_config.js`（TTL 24 小时，携带 `If-None-Match` / `ETag` 增量更新；同样裁剪 `var CBG_GAME_CONFIG=` 前缀与末尾 `;` 后纯 `JSON.parse`！）
   - 同时内置一份轻量离线静态兜底表（第 5 节中的门派/宝石/属性/特技/特效/部位字典），确保断网或 CDN 波动时解析仍不崩溃。
4. 售价处理：
   - 若 URL 含 `share_price`（单位：**分**），则 `priceFen = sharePriceFen`，`priceRmb = Number((sharePriceFen / 100).toFixed(2))`，并向 `completenessWarnings` 追加提示：「价格来自链接参数 `share_price`，若需核验实时改价或公示期请使用内置浏览器刷新」。
   - 若 URL 不含 `share_price`，设 `priceRmb = 0` 并写入 warning 提示用户手动填入或通过内置浏览器读取实时价。

### 3.2 Tier 2：内置 Electron `BrowserWindow` 会话拦截与手动提取（兜底 / 实时挂牌价）

用于：(a) 用户想获取实时售价/公示状态/官方亮点标签；(b) `get_equip_desc` 不可用或账号已下架但浏览器仍可查看；(c) 用户直接浏览藏宝阁挑号并随时点击「一键提取当前角色」。

1. **窗口与持久会话**：
   - 使用独立持久化分区 `session.fromPartition('persist:cbg')`（登录一次后 Cookie 持久保留，无需重复登录）。
   - 使用普通桌面/移动端 Chrome UA，窗口可见，用户可正常扫码/短信登录并自主完成任何页面交互。
2. **网络响应无侵入捕获（推荐 `webContents.debugger`）**：
   - 附加 CDP `webContents.debugger.attach('1.3')`，执行 `Network.enable`。
   - 监听 `Network.responseReceived` 与 `Network.loadingFinished`：
     - **目标 A**：URL 匹配 `/cgi/api/get_equip_detail` -> 调用 `Network.getResponseBody` 解析 JSON：
       - 若 `body.status === 1 && body.equip`：缓存 `detailEnvelope = body.equip`（含实时 `price` [分]、`serverid`、`server_name`、`ordersn`、`equip_name`、`highlights`、`status`、`fair_show_end_time`、`equip_desc`）。
       - 注意：部分版本 `body.equip.equip_desc` 直接内联 JSON 字符串；若为空或外链，前端会紧接着触发目标 B。
     - **目标 B**：URL 匹配 `/cgi/api/get_equip_desc` 或 `/static/equipdesc/*.json` -> 调用 `Network.getResponseBody` 缓存 `equipDescPayload`。
   - 只要缓存中已拿到 `equip_desc`（来自目标 A 或目标 B），向渲染进程广播 `CbgBrowserEvent`：`{ type: 'ready_to_extract', state: { canExtract: true, statusText: '已捕获角色数据，可一键提取', detectedServerId, detectedOrdersn, ... } }`。
3. **合并提取**：
   - 用户点击「一键提取当前角色」时：
     - 若已有 `detailEnvelope` + `equip_desc`：以 `detailEnvelope.price`（分）覆盖 `share_price`，以 `detailEnvelope.highlights` 补充标签，`sourceType = 'cbg_browser'`。
     - 若仅捕获了 `detailEnvelope` 而未捕获 `equip_desc`：自动用 `serverId + ordersn` 补调一次 Tier 1 `get_equip_desc`。
     - 若网络未拦截到（如 SPA 从内存缓存切回）：可提示用户刷新页面，或作为最后兜底使用 `webContents.executeJavaScript` 读取当前 URL 后走 Tier 1。

---

## 4. CBG 原始 JSON → `CharacterSnapshot` 完整字段映射规范

> **顶层结构**：`get_equip_desc` 返回 `{ version: string, equip_desc: string }`，将 `equip_desc` 做 `JSON.parse()` 后得到 8 个顶级域：
> `basic`、`item_equip`、`summon_child`、`fabao`、`skill`、`jingmai`、`mount`、`other`。
>
> **通用 KV 字符串格式**：装备/星印/轮回令/宠物装/坐骑纹饰中大量使用 `"k1:v1|k2:v2"`（如 `"4:74|2:490"` 或 `"1:40|1:40|1:40|1:40|1:40"`）。需按 `|` 切分并过滤空串与 ID=`0`，再按 `:` 拆分为 `[key, val]`。
> - **同名属性必须累加 (`+=`)**：坐骑纹饰 `badgeList.cProp` 常重复出现相同 `propId`（如 5 条 `1:40` = 气血 `+200`），严禁覆盖赋值！
> - **官方 `47307` 兼容重映射**：若出现旧属性键值 `13:100 → 17:100`、`16:100 → 18:100`、`12:50 → 19:100`、`15:50 → 20:100`，需按网易 `79.js` 先行映射再查表。
> - **百分比属性判定**：若 `propId` 在 `CBG_GAME_CONFIG.info_PropPercentList` 中（ID `11..20`，如物暴/法暴/抗暴/忽视），数值需 `Number((raw / 100).toFixed(1))`（单位 `%`）。

### 4.1 基础信息 (`basic` + `get_equip_detail.equip` → `CharacterBasicInfo`)

| 目标字段 | 原始来源 | 转换规则 / 边界说明 |
| :--- | :--- | :--- |
| `name` | `basic.cName` | 角色名（如 `"空白太黑"`） |
| `serverId` | URL 或 `equip.serverid` | 字符串（如 `"832"`） |
| `serverName` | `equip.server_name` 或 `all_server_list.js` | 查表拼接 `${area_name}·${server_name}`（如 `"七区·佳人有约"`） |
| `ordersn` | URL 或 `equip.ordersn` | 如 `"202612200001716-832-SSQVRM7XQDOQ"` |
| `sect` | `basic.iSchool` | 查 `CBG_GAME_CONFIG.info_school`（如 `11 → "女儿村"`） |
| `race` / `role` | 由 `basic.iSchool` 派生 | 见第 5.1 节门派映射表（`11 → race:"human", role:"seal"`） |
| `level` | `basic.iGrade` | 整数（如 `89`） |
| `bracket` | 由 `level` 派生 | `<=69 → 69`，`<=89 → 89`，其余 `→ 115` |
| `score` | `basic.iTotalScore` | **注意**：`iTotalScore`（如 `47215`）= 综合总评分（`iScore` 人物评分 `28653` + `iBeastScore` 召唤灵评分 `18562`）。另有细分分：`iEquipScore`、`iFabaoScore`、`iXiuScore`、`iSkillScore`、`iGradeScore`、`iLineupScore`、`iPtfruitScore` |
| `priceFen` | `equip.price` 或 URL `share_price` | **单位：分**（整数，如 `546600`） |
| `priceRmb` | `priceFen / 100` | **单位：人民币元**（如 `5466`） |
| `gender` | `basic.iSex` | `1 → "男"`，`2 → "女"`（造型角色名：`basic.iIcon` 查 `info_roletypes`，如 `10 → "飞燕女"`） |

### 4.2 货币与经验 (`basic` → `CharacterCurrency`)

| 目标字段 | 原始字段 | 公式与注意事项 |
| :--- | :--- | :--- |
| `silver` | `basic.iSilver`, `basic.iSilverHi` | **高 32 位按 10 亿进位（非 `2^32`！）**：`1e9 * (basic.iSilverHi \|\| 0) + basic.iSilver`（官方 `79.js` 已验证） |
| `gold` | `basic.iGold` | 整数（金币） |
| `xianyu` | `basic.iXianYu` | 整数（仙玉） |
| `bangGong` | `basic.orgsc` | 整数（当前帮贡；所属帮派在 `basic.cOrg`） |
| `wuXun` | `basic.wuxun` | 整数（武勋） |
| `jingYan` | `basic.iUpExp`, `basic.iUpExpHi` | 当前可用升级经验：`1e9 * (basic.iUpExpHi \|\| 0) + basic.iUpExp`（总历史经验为 `1e9 * iExpAllHi + iExpAll`） |

### 4.3 人物属性与战斗面板 (`basic` → `CharacterPanelStats`)

| 目标字段 | 原始公式（已按 `79.js` 验证） | 说明 |
| :--- | :--- | :--- |
| `constitution` | `pCor + pCorExtra + ptfruit_pCor + pCorXingPan` | 体质总点（含星盘平衡之力等 `p*XingPan` 加成） |
| `magic` | `pMag + pMagExtra + ptfruit_pMag + pMagXingPan` | 魔力总点 |
| `strength` | `pStr + pStrExtra + ptfruit_pStr + pStrXingPan` | 力量总点 |
| `endurance` | `pRes + pResExtra + ptfruit_pRes + pResXingPan` | 耐力总点 |
| `agility` | `pDex + pDexExtra + ptfruit_pDex + pDexXingPan` | 敏捷总点 |
| `unassignedPoints` | `basic.iPointFree` | 未分配潜力点 |
| `hp` / `mp` | `iHp_Max` / `iMp_Max` | 气血 / 魔法上限 |
| `physAtk` / `physDef` | `iDamage` / `iDefense` | 物理伤害 / 物理防御 |
| `magicAtk` / `magicDef` | `iMagDam` / `iMagDef` | 法术伤害 / 法术防御 |
| `speed` / `healPower` | `iSpeed` / `iHeal` | 速度 / 治疗强度 |
| `sealHit` / `sealResist` | `iFengAttack` / `iFengDodge` | 封印命中 / 抵抗封印（**原样整数展示，不除系数**，实测 `1957` / `1800`） |
| `physCrit` / `magicCrit` | `iCritical / 30` / `iMagCritical / 30` | **暴击率需除以 30**（结果单位 `%`） |
| `physCritResist` / `magicCritResist` | `iReCritical / 30` / `iReMagCritical / 30` | **抗暴率需除以 30**（结果单位 `%`） |

### 4.4 装备与双孔宝石、熔炼、特技、特效、器灵 (`item_equip.equip_list` & `ware_equip_list` → `EquipmentItem[]` & `QilingSetSummary`)

- **身上与背包装备**：`item_equip.equip_list` **同时包含穿戴装备与背包未穿戴装备**！必须以 **`iWear === 1`** 判定穿戴状态（`iWear === 0` 为背包未穿戴装备，`equipped: false`），严禁将整个 `equip_list` 视为已穿戴（官方 `79.js`：`1 === S.iWear`）！
- **仓库备用装备**：`item_equip.ware_equip_list`（`equipped: false`）
- **未镶嵌器灵/未穿戴星印与轮回令**：可分布在 `item_equip.item_list` 与 `item_equip.ware_item_list` 中（器灵 `ytype === 'equip_spirit'`，通过 `iType - 40000` 查 `infoitem` 推断部位；星印 `ytype` 匹配 `/(?:raw_)?yin[1-6]/`；轮回令 `iType` `43801..43818`/`43919..43972`）。
- 每个元素的结构为 `{ iType, iWear, iAmount, exinfo: { ... } }`：

| 目标字段 | 原始字段 | 解析规则 |
| :--- | :--- | :--- |
| `id` | `exinfo.cNewGblKey` | 全局唯一 ID |
| `slot` | `exinfo.iPos` | **`1: helmet`, `2: necklace`, `3: weapon`, `4: armor`, `5: belt`, `6: boots`**（缺失时按 `infoitem[iType].useKind` 兜底：`clothes→armor`, `shoe→boots`） |
| `name` | `infoitem[iType].cName` | 装备名称（如 `3108 → "魔女发冠"`） |
| `level` | `exinfo.iLevel` | 装备等级（60/70/80/90/100） |
| `score` | `exinfo.iScore` | 单件评分（`iKaifeng === 1` 表示已附灵） |
| `baseStats` | `exinfo.cProp` | `"propId:val\|..."`，查 `info_prop[propId]` |
| `greenStats` | `exinfo.AddPoint` | `"attrId:val\|..."`，查 `info_yskind2point[attrId]`（`1体质 2魔力 3力量 4耐力 5敏捷`） |
| `meltStats` | `exinfo.cExProp` + `exinfo.cExAddPoint` | 熔炼白字（查 `info_prop`）+ 熔炼绿字（查 `info_yskind2point`）；**可能为负数**（如 `3:-12`）！熔炼上限在 `PropSmeltRange` / `AddPointSmeltRange` |
| `gems` | `exinfo.Gem` | `"gemId:lv\|gemId:lv"`（如 `"3:11\|5:11"` = 月亮石11 + 翡翠石11）。**严格输出 2 元素元组 `[GemSlot, GemSlot]`**，未镶嵌孔位填 `{ slotIndex: 1\|2, gemType: null, level: 0 }`。查 `info_gem[gemId]` 得 `[名称, 属性名, 各等级数值数组]` |
| `stunts` | `exinfo.Special` | `"specialId\|"`，查 `infoequip_special[id].cName`（如 `20022 → "罗汉金钟"`） |
| `specialEffects` | `exinfo.Effect` | `"effectId\|"`，查 `info_yseffect[id]` 或 `infotexiao[id].cName`（如 `8 → "简易"`, `9 → "愤怒"`, `6 → "抵抗封印+1%"`）。同步置位 `isSimple` / `hasAngry` |
| `qiling` | `exinfo.iRefineSuit`, `exinfo.cRefineReal \|\| cRefineProp` | `infoequipspiritsuit[iRefineSuit]` 得 `{ cName, cDesc, suit_level }`（`suit_level`: `"1"=2件套`, `"2"=4件套`, `"3"=6件套`）；属性取 `cRefineReal`（缺省回退 `cRefineProp`）查 `info_prop` |
| `durability` | `exinfo.iLast` | 耐久度；`exinfo.ifail` 为修理失败次数（0~3） |

- **全局激活器灵套装 (`QilingSetSummary`)**：
  - `activePieceCount`: `basic.iEquipSpiritSuitLevel` 映射 `1→2`, `2→4`, `3→6`（`0` 表示未激活套装）。
  - `activeSetName`: **仅当 `activePieceCount > 0` 时**，由 `basic.iWeaponSpiritSuit` 查 `infoequipspiritsuit[id].cName`；若 `iEquipSpiritSuitLevel === 0` 则为 `null`（即使武器嵌有器灵也不得误标为已激活套装）。

### 4.5 万象星盘与星印 (`item_equip.xingyin_list` + `basic.iXingPan*` → `StarChartSummary`)

| 目标字段 | 原始字段 | 解析规则 |
| :--- | :--- | :--- |
| `activeSkillName` / `activeSkillEffect` | `basic.iXingPanSkill` | 查 `infoxingyinskill[id]` 得 `{ cName, cDesc }`（如 `1121 → "锁千秋"`） |
| `activeBonus` | `basic.iXingPanEnhance` | `1 → "寻星踪"`, `2 → "登星阶"`, `3 → "揽星海"`, `0 → undefined` |
| `xingyins[].name` / `shape` | `infoitem[iType]` | `cName`（如 `环蛇印`/`卧虎印`/`游龙印`/`斗牛印`）；`ytype === "方印" ? "square" : "round"` |
| `xingyins[].mainStat` | `exinfo.cProp` | 查 `info_prop`（注意百分比属性 `/100`） |
| `xingyins[].extraStats` | `exinfo.cAddProp` | 查 `info_prop`（常见 2~3 条附加属性） |
| `xingyins[].specialEffect` | `exinfo.Effect` | 查 `CBG_GAME_CONFIG.xingyin[id]`（星印特效，如示弱/凌强/平衡/后发等） |

### 4.6 轮回令 (`item_equip.rune_list` → `LunhuiItem[]`)

> 2026 核心新系统：6 个部位槽位 `iPos` 为 **`832=头部(冲冠令), 833=项链(万法令), 834=武器(衍兵令), 835=衣服(镇甲令), 836=腰带(归元令), 837=鞋子(追风令)`**。左组 `[832, 834, 836]` 与右组 `[833, 835, 837]` 各自凑齐 3 件同套装时，分别激活 `basic.iLRuneSuit` / `basic.iRRuneSuit` 套装技能！

| 目标字段 | 原始字段 | 精确公式（`79.js` 已验证） |
| :--- | :--- | :--- |
| `name` / `level` / `score` | `infoitem[iType].cName`, `exinfo.iLevel`, `exinfo.iScore` | `iGood === 1` 表示珍品 |
| 器灵增幅白字 (`cPercentProp` + `cExPercentProp`) | `exinfo.cPercentProp`、`exinfo.cExPercentProp` | 先按同 `propId` 数值相加（`79.js` `k()`），再查 `whiteCfg = info_rune_white[iSeason][iPos][infoequip_rune[iType]?.iLv ?? iLevel]`，实际百分比 = **`sumRaw * whiteCfg.mxPercentRange1[1] / 10000`**（单位 `%`） |
| 绿字附加 (`cAddProp` + `cExAddProp`) | `exinfo.cAddProp`、`exinfo.cExAddProp` | 先按同 `propId` 数值相加，再查 `info_prop[propId]`，实际数值 = **`sumRaw / 100`**（如 `37:1700 → 法伤结果减免 +17`） |
| 轮回令特效 (`cValEffect`) | `exinfo.cValEffect` (`"texiaoId:raw"`) | 查 `tx = infotexiao[texiaoId]`（如 `94=丹心, 95=通灵, 96=辟邪, 109=御人, 112=乘风, 123=造极`），实际值 = **`Math.round(raw / tx.calcParams[0] * tx.calcParams[1] * 100) / 100`**，当 `tx.iParamType === 2` 时拼 `%`，替换 `tx.cEffect` 中的 `%s` |
| 赛季套装 (`iSuit`) | `exinfo.iSeason`, `exinfo.iSuit` | 查 `info_rune_season[iSeason].names[iSuit - 1]`（第 1 赛季：`1=开洞天, 2=承天命, 3=显神通, 4=取西经`）；左右激活看 `basic.iLRuneSuit` / `basic.iRRuneSuit` |

### 4.7 法宝 (`fabao.fabao_list` + `fabao.sch_fabao_list` → `FabaoItem[]`)

> ⚠️ **极易写反的编码坑（已按 `8165.js` 验证）**：
> - **`iAttr`：`1 = 阴 (yin)`，`2 = 阳 (yang)`**！
> - **`iFourAttr`：`0 = none`, `1 = 少阳 (shaoyang)`, `2 = 少阴 (shaoyin)`, `3 = 太阴 (taiyin)`, `4 = 太阳 (taiyang)`**！

| 目标字段 | 原始字段 | 解析规则 |
| :--- | :--- | :--- |
| `id` / `name` | `fb.iId` → `info_fb_basic_info[iId].name` | 含被动、主动及门派法宝（如 `8203 → 沁香花藤`） |
| `category` | `info_fb_basic_info[iId].iGroup` | `1 → 'active'`（主动法宝），`2`（被动法宝）与 `3`（门派法宝）→ `'passive'` |
| `level` / `equipped` | `fb.iGrade` / `fb.iWear > 0` | `iWear` 为佩戴槽位（1~5，门派法宝为 10） |
| 当前激活方案 | `fb.iStageScheme` | `2` 时取 `stage2` 与 `iFourAttr2`，否则取 `stage` 与 `iFourAttr` |
| `orbs`（两仪） | `stage[]`（按 `iStageIdx` 1/2/3 排序） | `polarity = st.iAttr === 1 ? 'yin' : 'yang'`；`valuePercent = ({0:40, 1:60, 2:80, 3:100})[st.iAttrLev]`（缺失 `iAttrLev` 时回退 `Math.round(iAttrVal / maxVal * 100)`） |
| `sixiang` / `sixiangEffect` | `iFourAttr` | `1→cSYangEffect`, `2→cSYinEffect`, `3→cTYinEffect`, `4→cTYangEffect` |

### 4.8 召唤灵 (`summon_child.summon_list` → `PetItem[]`)

| 目标字段 | 原始字段 | 解析规则 / 边界说明 |
| :--- | :--- | :--- |
| `id` / `name` / `species` | `cNewGblKey \|\| cGblKey`, `cName`, `infobeast[iType].name` | 若 `bianyi === 1` 物种名前缀 `"变异"` |
| `level` / `score` | `iGrade` / `mark` | `life === 999999` 表示永生；`supersum`/`precioussum`/`confinesum` 表示神兽/珍兽/限定 |
| `stats` | `iHp_Max`, `iMp_Max`, `iDamage`, `iDefense`, `iMagDam`, `iMagDef`, `iSpeed` | 直接整数面板 |
| `aptitudes` | `qDam`, `qDef`, `qCor`, `qMagDam`, `qSpe`, **`growup / 1000`** | **成长必须除以 1000**（如 `1300 → 1.300`） |
| `skills` | `skill: [{ id }]` + `lockskill` + `pendant_skill` + `fashion_id` | 查 `infobeastskill[id]`；`isBound = (id === lockskill)`（认证技能）；普通单/群法 `521..528`（雷击～地狱烈火）**不是**特殊技能；`isSpecial = (iSkillType === 6 \|\| (id >= 500 && !(id >= 521 && id <= 528)))`；`isAdvanced = (!isSpecial && ((id >= 400 && id < 500) \|\| name.startsWith('高级')))`；追加 `pendant_skill` 与 `info_preciousbeast_fashioninfo[fashion_id].skill_id` |
| `neidan` / `exclusiveNeidan` | `drugskill: [{ id, iLevel, iHight, gongmingIds }]` | 名称查 `infoitem[id].cName`。**`iHight === 0` 低级内丹，`1` 高级内丹（`gongmingIds` 为共鸣低级内丹 ID 列表），`2` 专属内丹** |
| `equipments` | `equip[]` | `pos`: `1=bracer(护腕), 2=collar(项圈), 3=armor(铠甲)`；名称查 `infopetequipitem[iType]`；白字 `cProp` + 绿字 `AddPoint`；套装 `Special` 查 `infobeast[id].name`；**星石**在 `eq.beast_gem`（`level`, `type→infoitem`, `base_prop→info_prop`, `base_val`, `suit→infobeastgemskill`） |
| 坐骑统御技能 | `mount_skill_id` | 查 `infobeastskill[mount_skill_id].cName`（如 `701=共患, 703=不屈`）。**重要边界**：藏宝阁上架预操作会清空坐骑的 `warebeastList`，但宠物侧仍保留 `mount_skill_id`！ |

### 4.9 修炼、技能、经脉、潜能果、坐骑与仓库

| 子系统 | 原始路径 | 映射要点 |
| :--- | :--- | :--- |
| **人物/宠物修炼** | `skill.iAttackXiu`, `iPhyDefXiu`, `iMagDefXiu`, `iReFengXiu`, `iBBAttackXiu`, `iBBPhyDefXiu`, `iBBMagDefXiu`, `iBBReFengXiu` | 上限按等级段：`69→12`, `89→20`, `115→25` |
| **门派/帮派技能 & 阵法** | `skill.sch_skill_list`, `skill.org_skill_list`, `skill.lineup_list` | **注意字段名差异**：门派技能查 `infoskill[skill_id].name`（**不是** `cName`）；帮派技能查 `infoorgskill[skill_id].cName`；阵法查 `info_formation[id]` |
| **奇经八脉与乾坤一脉** | `jingmai.jingmai` | 按 `cur_scheme_no` 匹配 `jm_scheme_list`；节点合并 `active_info` (`jm_no`) + `ren_active_info` (`ren_no`) + `du_active_info` (`du_no`)，查 `info_meridian[basic.iSchool][nodeNo].name`；星辰晶石查 `infoitem[xc_stone_itemtype].cName`，有效比例为 `xcs_self_effect_ratio`%，耐久 `xc_stone_last` |
| **潜能果** | `basic.fruit_num`, `ptfruit_pCor/Mag/Str/Res/Dex` | 颗数上限：`69→12`, `89→26`, `115→36`。**注意**：CBG 不导出潜能果棋盘坐标与天象/四时阵型，`patterns` 留空并记入 `completenessWarnings` |
| **坐骑与纹饰** | `mount.mount_list[]` | 过滤 `info.iExpire === 0`（永久坐骑）；名称查 `infomount[info.iType].cName`；技能查 `infobeastskill[info.iSkill].cName`；纹饰在 `info.badgeList[]`（`infoitem[iType].cName` + `cProp` 属性 + `iLast` 耐久） |
| **背包与仓库亮点** | `item_equip.item_list`, `item_equip.ware_item_list` | 查 `infoitem[iType]`（`cName`, `ytype`）按名称聚合 `iAmount` |

---

## 5. 核心离线静态字典速查（零网络依赖兜底）

### 5.1 门派表 (`info_school`)
| `iSchool` | 门派 | 种族 (`race`) | 定位 (`role`) | `iSchool` | 门派 | 种族 (`race`) | 定位 (`role`) |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| `1` | 大唐官府 | `human` | `physical` | `8` | 化生寺 | `human` | `support` |
| `2` | 方寸山 | `human` | `seal` | `9` | 月宫 | `immortal` | `physical` |
| `3` | 龙宫 | `immortal` | `magic` | `11` | 女儿村 | `human` | `seal` |
| `4` | 普陀山 | `immortal` | `support` | `12` | 小雷音 | `demon` | `magic` |
| `5` | 阴曹地府 | `demon` | `support` | `13` | 花果山 | `immortal` | `physical` |
| `6` | 狮驼岭 | `demon` | `physical` | `14` | 须弥海 | `immortal` | `magic` |
| `7` | 魔王寨 | `demon` | `magic` | `15` | 盘丝洞 | `demon` | `seal` |

### 5.2 宝石表 (`info_gem`)
| `gemId` | 宝石 | 属性 | 每级增益 | 部位 (`iPos`) |
| :---: | :--- | :--- | :---: | :--- |
| `1` | 光芒石 | 气血 | +40 | 4(衣), 5(腰) |
| `2` | 太阳石 | 物理伤害 | +8 | 1(头), 3(武) |
| `3` | 月亮石 | 物理防御 | +12 | 1(头), 4(衣) |
| `4` | 舍利子 | 法术伤害 | +6 | 2(链), 3(武) |
| `5` | 翡翠石 | 法术防御 | +8 | 2(链), 4(衣) |
| `6` | 黑宝石 | 速度 | +8 | 5(腰), 6(鞋) |
| `7` | 红纹石 | 封印命中 | +6 | 3(武) |
| `8` | 神秘石 | 抵抗封印 | +4 | 5(腰), 6(鞋) |
| `9` | 昆仑玉 | 治疗强度 | +8 | 3(武), 4(衣) |

### 5.3 关键属性 ID (`info_prop`) 与特效/绿字 ID
- **基础属性 (`info_prop`)**：`1=气血, 2=魔法, 3=物理伤害, 4=物理防御, 5=法术伤害, 6=法术防御, 7=速度, 8=封印命中, 9=抵抗封印, 10=治疗强度, 11=物理暴击(%), 12=物理抗暴(%), 13=忽视物防(%), 14=法术暴击(%), 15=法术抗暴(%), 16=忽视法防(%), 24=物理抵抗, 25=法术抵抗, 36=物伤结果减免, 37=法伤结果减免, 38=物理伤害结果, 39=法术伤害结果, 42=物暴结果减免, 43=法暴结果减免`。
- **绿字附加 (`info_yskind2point`)**：`1=体质, 2=魔力, 3=力量, 4=耐力, 5=敏捷, 6=灵性`。
- **常用装备特效 (`info_yseffect` / `infotexiao`)**：`1=物理暴击+1%, 2=物理抗暴+2%, 3=法术暴击+1%, 4=法术抗暴+2%, 5=封印命中+1%, 6=抵抗封印+1%, 7=神佑, 8=简易, 9=愤怒, 10=神农, 11=绝杀, 12=专注, 13=暴怒, 14=再生, 15=忽视物防+2%, 16=忽视法防+2%, 17=法术连击+2%`。
- **常用特技示例 (`infoequip_special`)**：`20008=四海升平, 20011=慈航普度, 20012=水清诀, 20013=冰清诀, 20014=玉清诀, 20015=晶清诀, 20016=破血狂攻, 20017=弱点击破, 20019=笑里藏刀, 20022=罗汉金钟`（完整 38 项以 `game_auto_config.js` 为准）。

---

## 6. 给 `cbg-importer` 的自检清单
1. 使用 [fixtures/cbg-sample-raw.json](file:///Users/artxom/code/MHXY/fixtures/cbg-sample-raw.json) 作为单元测试黄金输入，断言解析输出与 [fixtures/cbg-sample.json](file:///Users/artxom/code/MHXY/fixtures/cbg-sample.json) 在基础面板、6+1 件装备（含双孔宝石、熔炼、特技/特效、器灵）、4 件星印 + `锁千秋`、6 件轮回令、33 件法宝（含阴阳/四象）、10 只召唤灵（含内丹/星石）、修炼、16 经脉点 + 7 星辰晶石、潜能果、13 坐骑等关键字段上完全一致。
2. 严禁对 `game_auto_config.js` / `all_server_list.js` 使用 `eval()` / `vm`，剥离赋值前缀后直接 `JSON.parse()`，安全且兼容打包后的 Electron 环境。
3. 所有数值解析必须对 `undefined` / 空串 / 未知新版本 ID 降级保底（如 `未知物品#${id}`），并记录到 `completenessWarnings`，切勿因新增道具/新门派 ID 导致整个角色导入失败。
