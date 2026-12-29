# MHXY Cloud Bridge Worker (`workers/mhxy-bridge`)

为 GitHub Pages 在线实时看板提供零成本、国内自有域名直连的云端桥梁服务：

- **免密读取加速**（`GET /api/bootstrap` / `/api/inventory` / `/api/templates`）：代理拉取 `live-data/snapshot.json` 与 `inventory-data/inventory.json`，合并计算实时可出货列表，彻底绕开 GitHub 匿名 60 次/小时 API 限流与 Raw CDN 延迟。
- **短口令写回保护**（`POST /api/inventory/mutate` / `/api/templates/learn`）：验证 `X-MHXY-Passcode` 后以乐观 SHA 并发重试机制写回独立分支 `inventory-data`，绝不污染 `main` 或与 Mac 的 `live-data` 推送冲突。
- **可选视觉大模型（VLM）代理**（`POST /api/vlm/recognize`）：将 OpenAI 兼容视觉模型 Key 藏在 Worker 服务端，解决浏览器跨域（CORS）问题，Windows / iPhone / 好友输同一个口令即可一键 AI 补认模糊截图。

---

## 一、部署步骤（约 3 分钟）

### 1. 生成仅限单仓库的 GitHub Fine-grained PAT
在 GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**：
- **Repository access**：Only select repositories → 选择 `artxom/MHXY`
- **Repository permissions**：`Contents` → **Read and write**（其余全保持 No access）

### 2. 安装依赖并登录 Cloudflare Wrangler
```bash
cd workers/mhxy-bridge
npm install
npx wrangler login
```

### 3. 绑定自有域名（推荐，国内 Windows / iPhone 免代理直连）
编辑 `wrangler.toml`，取消注释并改为你在 Cloudflare 托管的域名：
```toml
routes = [
  { pattern = "mhxy-api.yourdomain.com", custom_domain = true }
]
```
> 也可以部署后再在 Cloudflare Dashboard → **Workers & Pages → mhxy-bridge → Settings → Domains & Routes** 中添加 Custom Domain。

### 4. 配置密钥（Secrets）
```bash
# 必需：上面生成的 GitHub PAT
npx wrangler secret put GITHUB_TOKEN

# 必需：你自设的简短口令（例如 8 位密码，Windows/iPhone 浏览器只需输一次）
npx wrangler secret put WRITE_PASSCODE

# 可选：视觉大模型按需兜底（任选 OpenAI 兼容视觉接口，如通义千问 Qwen-VL / Gemini / GPT-4o / 豆包）
npx wrangler secret put VLM_BASE_URL
npx wrangler secret put VLM_API_KEY
npx wrangler secret put VLM_MODEL
```

常见 `VLM_BASE_URL` / `VLM_MODEL` 参考：
- **通义千问（国内直连）**：`https://dashscope.aliyuncs.com/compatible-mode/v1` + `qwen-vl-max` 或 `qwen2.5-vl-72b-instruct`
- **Google Gemini**：`https://generativelanguage.googleapis.com/v1beta/openai` + `gemini-2.5-flash`
- **OpenAI**：`https://api.openai.com/v1` + `gpt-4o-mini`

### 5. 部署 Worker
```bash
npx wrangler deploy
```

部署后访问 `https://mhxy-api.yourdomain.com/api/health`，看到 `"ok": true` 即上线成功！

---

## 二、关联到 GitHub Pages 与 Mac 摆摊扫描器

1. **GitHub Pages 自动默认接入**（推荐）：
   在 GitHub 仓库 → **Settings → Secrets and variables → Actions → Variables** 新增一个公开变量：
   - Name: `MHXY_BRIDGE_URL`
   - Value: `https://mhxy-api.yourdomain.com`
   重新运行一次 `Deploy Live Dashboard to GitHub Pages` 后，所有设备打开 `https://artxom.github.io/MHXY/` 都会自动连上该域名（也可以在网页右上角设置按钮中手动填写/切换）。

2. **首次迁移 Mac 现有库存与自定义模板上云**：
   ```bash
   cd tools/stall-monitor
   ./stall-monitor migrate-cloud-inventory
   ```

3. **Mac 端自动拉取云端库存（已默认开启）**：
   在 `tools/stall-monitor/config.json` 的 `github_sync` 中可可选配置 `"bridge_url": "https://mhxy-api.yourdomain.com"`（不填也会自动通过 Git 拉取 `inventory-data` 分支）。此后每次 `scan-once` 都会先拉取最新云端库存再匹配空位并发送 Bark 提醒。
