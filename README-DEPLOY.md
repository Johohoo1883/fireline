# FIRELINE 部署指南

目标：得到一个任何人都能打开的正式网址，例如 `https://fireline.onrender.com`。

需要上传到仓库的文件（都在本目录）：

```
server.js                ← 服务器
fireline-online.html     ← 游戏页面
package.json
Dockerfile
.dockerignore
render.yaml              ← Render 一键配置（可选）
fly.toml                 ← Fly.io 配置（可选）
```

---

## 方案 A：Render（推荐，免费、不用信用卡）

### 1. 把文件放到 GitHub

1. 打开 https://github.com/new ，仓库名填 `fireline`，选 **Public**，Create
2. 页面点 **uploading an existing file**
3. 把上面 6 个文件拖进去（`README-DEPLOY.md` 可不传）
4. Commit changes

### 2. 在 Render 部署

1. 打开 https://dashboard.render.com/register ，用 GitHub 账号登录
2. 点 **New → Blueprint**
3. 选刚才的 `fireline` 仓库 → **Apply**
4. 等 2–3 分钟，状态变 **Live**，顶部就是你的网址：
   `https://fireline-xxxx.onrender.com`

> 没有 `render.yaml` 也可以：New → **Web Service** → 选仓库 →
> Runtime 选 **Docker** → 其余默认 → Create。

### 3. 免费版的两个限制（重要）

| 限制 | 说明 | 影响 |
|---|---|---|
| **休眠** | 15 分钟没人访问就睡，下次打开要等 20–40 秒 | 同学第一次进会“转圈”，等一会就好 |
| **磁盘不持久** | 免费版没有持久盘，重新部署会重建容器 | `accounts.json` 里的账号会**丢失** |

想保住账号：Render 加一个 **Persistent Disk**（付费 $1/月起），挂到 `/data`，
`DATA_DIR=/data` 已经写进 `render.yaml`，挂上就生效。

---

## 方案 B：Fly.io（免费额度，需要绑卡）

```bash
# 一次性：安装 CLI
curl -L https://fly.io/install.sh | sh

# 部署（在本目录执行）
fly auth signup        # 或用 fly auth login
fly launch --now       # 读 fly.toml，自动构建
fly open               # 打开你的网址
```

账号持久化：

```bash
fly volumes create fireline_data --size 1 --region hkg
# 然后在 fly.toml 里加：
# [mounts]
#   source = "fireline_data"
#   destination = "/data"
fly deploy
```

---

## 方案 C：自己的服务器 / 宝塔

```bash
# 有 Docker
docker build -t fireline .
docker run -d --name fireline -p 80:8080 -v fireline_data:/data fireline

# 没有 Docker，直接跑（需要 node >= 18）
PORT=8080 DATA_DIR=/data node server.js
```

---

## 部署后要改的地方

1. **游戏里的登录说明**：现在写的是“账号存在本机服务器”，
   上线后可以改成你的域名。
2. **HTTPS**：Render / Fly 自动给证书，不用管。
3. **端口**：代码已读 `process.env.PORT`，云平台会自动注入。

---

## 本地验证（部署前）

```bash
cd ~/Documents/deepseek-harness/default-workspace/ctf
PORT=8137 node server.js
# 浏览器打开 http://127.0.0.1:8137/
```

检查三件事：
- [ ] 首页能开，PLAY 能进
- [ ] 注册两个账号，互相挑战能开局
- [ ] 刷新页面后账号还在
