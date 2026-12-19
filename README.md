# ytb-viewer · YouTube 与 Bilibili 视频库

独立部署的视频库：粘贴 YouTube 或 Bilibili 视频链接下载、在浏览器中直接观看、按封面、标题和创建时间管理视频，并支持多选批量删除。

项目不再依赖 DSH：服务端使用 Node.js 内置模块，**没有 npm 运行时依赖**；`yt-dlp` 和 `ffmpeg` 由 Docker 镜像提供，数据保存在宿主机的 `./data` 目录中。

仓库：<https://github.com/singheng1992/ytb-viewer>

## 功能

- **下载**：粘贴 YouTube 或 Bilibili 视频链接，选择「下载视频」或「下载音频」。音频需使用 ffmpeg 转为 MP3，同一链接的视频和音频可分别保存、播放和删除。按回车默认下载视频。
- **库存**：按创建时间倒序展示封面、标题、时长、文件大小和创建时间；点击封面或标题即可在页面内播放。
- **多选删除**：支持单条勾选、全选、取消全选；删除前确认，确认后同时移除视频文件、封面和库存记录。
- **独立部署**：Node.js 服务 + 静态 Web 页面，一条 `docker compose` 命令启动；`yt-dlp`、`ffmpeg` 和可选择代理都在容器内配置。
- **可选访问保护**：默认仅绑定本机 `127.0.0.1`；开启 `BASIC_AUTH_PASSWORD` 后启用 HTTP Basic Auth。
- **本地数据**：宿主机的 `./data` 挂载到容器的 `/data`，保存视频、封面和 `library.json`。
- **响应式界面**：自动适配浅色/深色主题和窄屏设备。

## 快速开始

要求：Docker 与 Docker Compose v2。

```bash
git clone https://github.com/singheng1992/ytb-viewer.git
cd ytb-viewer
docker compose up -d --build
```

打开 <http://127.0.0.1:8787>。首次构建需要联网安装 `ffmpeg`、Python 和最新版 `yt-dlp`。

```bash
docker compose logs -f ytb-viewer   # 查看日志
docker compose down                 # 停止服务，保留 ./data 目录
```

从旧版升级时，原 `ytb-data` 命名卷不会自动迁移。如需保留库存，请先停止旧容器，将旧卷内容复制到 Compose 文件旁的空目录 `./data`，确保容器用户有写入权限，再启动新版。确认数据完整前请保留旧卷。

## Mac 本地下载与夸克网盘

在 Mac 上运行 Docker Desktop 或 OrbStack，在项目目录执行：

```bash
mkdir -p "$HOME/Movies/YouTube"
docker compose -f docker-compose.yml -f compose.mac.yaml up -d --build
```

此配置将 `~/Movies/YouTube` 挂载到 `/data/videos`。请使用专用目录，视频和 MP3 都会保存在这里，封面、索引和下载临时文件仍在项目的 `./data` 中。以后启动也要带上这两个 `-f` 参数。

已有库存时，先停止服务，将 `./data/videos` 中的文件复制到空的 `~/Movies/YouTube`，保留 `./data/library.json` 和封面。挂载不会自动搬迁旧文件。

在夸克网盘 Mac 客户端中，如支持文件夹自动备份，选择 `~/Movies/YouTube` 并确认删除本地文件不会同步删除云端副本。否则可手动上传该文件夹。应用本身不登录夸克，也不确认上传状态。删除库存条目会删除对应的 Mac 本地文件。

## 从库存手动上传到另一台服务器

两台机器部署同一版本，不需要切换模式。两端都可下载和播放。在两端的 Compose 环境中设置相同的 `UPLOAD_TOKEN`（可用 `openssl rand -hex 32` 生成一次，私下保存，不要提交）。仅发送端需要设置 `CLOUD_URL=https://video.example.com`，替换为接收端的 HTTPS 站点根地址。设置后重新创建容器。

在发送端库存中勾选一项或多项，点击「上传」。保持页面打开，文件按顺序发送，包含封面和标题。已存在的同一媒体 ID 会跳过，不覆盖、不删除本地文件。刷新接收端库存即可播放。未设置令牌时接收接口关闭。

公网部署务必启用 HTTPS 和访问认证。`POST /api/import` 使用独立 Bearer 令牌，反向代理必须转发 Authorization，不能再对该路径要求 Basic Auth。按需调整代理请求体限制和超时，应用单文件上限 20 GiB、最长 1 小时；大文件建议关闭代理请求缓冲。不要将令牌写进镜像或前端。

## 配置

在 `docker-compose.yml` 的 `environment` 中修改：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATA_DIR` | `/data` | 数据目录，保存 `videos/`、`thumbnails/`、`tmp/` 和 `library.json` |
| `HOST` | `0.0.0.0` | 容器内监听地址 |
| `PORT` | `3000` | 容器内监听端口 |
| `MAX_CONCURRENT` | `2` | 同时进行的下载任务数，范围 1–4 |
| `METADATA_TIMEOUT_MS` | `60000` | 读取视频信息的最长等待时间，范围 1000–600000 毫秒 |
| `YTDLP_PATH` | `yt-dlp` | `yt-dlp` 命令或可执行文件路径 |
| `FFMPEG_PATH` | `ffmpeg` | `ffmpeg` 命令或可执行文件路径 |
| `YTDLP_ARGS` | 空 | 追加给 `yt-dlp` 的 JSON 字符串数组 |
| `BASIC_AUTH_USER` | `admin` | Basic Auth 用户名 |
| `BASIC_AUTH_PASSWORD` | 空 | 设置后启用 Basic Auth；为空表示关闭 |

示例：启用认证、调整并发数、使用宿主机代理：

```yaml
environment:
  DATA_DIR: /data
  BASIC_AUTH_USER: admin
  BASIC_AUTH_PASSWORD: change-me
  MAX_CONCURRENT: "2"
  YTDLP_ARGS: '["--proxy","http://host.docker.internal:7890"]'
```

`docker-compose.yml` 已经加入 `host.docker.internal:host-gateway`，容器内可以访问宿主机上的代理端口。

如果需要登录态或 cookies，可以把 cookies 文件挂载进容器，再通过参数指定：

```yaml
services:
  ytb-viewer:
    volumes:
      - ./data:/data
      - ./cookies.txt:/run/secrets/yt-dlp-cookies.txt:ro
    environment:
      YTDLP_ARGS: '["--cookies","/run/secrets/yt-dlp-cookies.txt"]'
```

## 网络与限制

- 服务端需要能访问对应的视频平台；封面优先使用 `yt-dlp` 在下载时写出的缩略图，因此也会走 `YTDLP_ARGS` 中的代理/cookies 配置。缩略图获取失败时，界面会显示本地占位图。
- 服务端默认给 `yt-dlp` 传入 `--js-runtimes node`，使用镜像内的 Node.js 运行时处理 YouTube 的 JavaScript 挑战；Dockerfile 安装的是 `yt-dlp[default]`。
- 如果当前网络无法访问 YouTube，下载会失败并在页面显示 `yt-dlp` 的错误信息。中国大陆等网络环境建议配置 `YTDLP_ARGS` 代理，或使用可访问 YouTube 的部署机器。
- 支持单个 YouTube 视频和 Bilibili 的 BV、av 视频页链接，不下载播放列表。B 站分 P 视频可用 `?p=2` 指定第二集，默认下载第一集。
- Docker 镜像包含 `ffmpeg`，默认下载最佳视频流和音频流并合并为 MP4；本地不使用 Docker 且没有 `ffmpeg` 时，只下载音视频合一的渐进格式（通常最高 720p）。
- 下载任务队列只保存在内存中，服务重启后未完成的任务会丢失；启动时会清理临时目录。已完成的视频不受影响。
- 请以单实例方式运行，不要多个容器同时挂载同一个 `DATA_DIR`。
- 默认只绑定 `127.0.0.1:8787`。如需通过局域网或公网访问，请修改端口映射并在反向代理层启用 HTTPS，或者至少设置 `BASIC_AUTH_PASSWORD`。

## 本地开发（不用 Docker）

需要 Node.js 20+、较新的 `yt-dlp`（支持 `--js-runtimes`，建议安装 `yt-dlp[default]`）、`ffmpeg`。项目没有 npm 依赖，直接启动即可：

```bash
npm start
# 或 node index.js
```

服务默认监听 `http://localhost:3000`，数据目录默认为当前目录下的 `data/`。可通过环境变量覆盖配置，例如：

```bash
DATA_DIR=/srv/ytb-data PORT=8787 BASIC_AUTH_PASSWORD=dev-secret npm start
```

运行测试：

```bash
npm test
```

## 目录结构

```text
.
├── index.js               # HTTP 服务、下载任务、库存、Range 播放、静态页面
├── public/
│   ├── index.html         # 页面壳、Tab、持久 live region
│   ├── app.js             # 页面逻辑（原生 JavaScript）
│   ├── styles.css         # 响应式浅色/深色样式
│   └── favicon.svg
├── test/
│   └── server.test.mjs    # 使用假的 yt-dlp 验证完整 HTTP 流程
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## API

服务端提供以下接口，供页面使用：

- `GET /api/health`
- `GET /api/videos`
- `POST /api/download`（`{ "url": "..." }`）
- `GET /api/jobs`
- `POST /api/jobs/:id/dismiss`
- `POST /api/delete`（`{ "ids": ["..."] }`）
- `GET /api/videos/:id/thumbnail`
- `GET /api/videos/:id/stream`（支持 `Range`）

## 测试

`npm test` 使用假的 `yt-dlp` 验证下载任务、库存、封面、Range 播放、批量删除、失败处理、超时和 Basic Auth，不访问真实 YouTube。真实下载能力取决于部署环境能否访问 YouTube，以及 `yt-dlp` 的当前可用性。
