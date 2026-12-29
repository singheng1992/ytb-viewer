# ytb-viewer · YouTube 与 Bilibili 视频库

独立部署的视频库：粘贴 YouTube 或 Bilibili 视频链接下载、在浏览器中直接观看、按封面、标题和创建时间管理视频，并支持多选批量删除。

服务端使用 Node.js 内置模块，**没有 npm 运行时依赖**；`yt-dlp` 和 `ffmpeg` 由 Docker 镜像提供，数据保存在宿主机的 `./data` 目录中。

仓库：<https://github.com/singheng1992/ytb-viewer>

## 功能

- **常看频道**：在最左侧「常看」页收藏 YouTube 或 B 站作者频道，可随时打开原频道或取消收藏；收藏只保存在本机服务的 `channels.json`，配置云端后可手动补传。
- **频道最新视频**：已收藏频道在左侧以竖排页签展示，右侧显示当前频道最近的 10 条视频（封面、标题、发布时间、播放量），可直接下载视频或音频；无需登录平台账号。列表同时显示频道头像。
- **下载**：粘贴 YouTube 或 Bilibili 视频链接，选择「下载视频」或「下载音频」。可分别设置视频分辨率（最高 4K，按不超过所选档位下载最佳可用画质）和 MP3 音频码率（最佳 VBR 或 96–320 kbps）。音频需使用 ffmpeg 转为 MP3，同一链接的视频和音频可分别保存、播放和删除。按回车默认下载视频。有排队或进行中的下载任务时，「下载」页签会显示进行中的数量，在其他页签也能一眼看到。
- **库存**：分为「视频」和「音频」两个页签，分别按创建时间倒序展示封面、标题、时长、文件大小和创建时间；点击封面或标题即可进入只展示当前媒体的播放详情。已完成识别的音频和视频会在封面右上角标记「已识别」，中文配音音频标记「已配音」，识别过程中显示「识别中…」。
- **视频转音频**：在视频页签选中一个视频，点击「转为音频」即可提取 MP3 并复用视频封面；已有音频不会重复转换。
- **内容总结**：在库存选中一个音频或视频，使用 OpenAI 兼容 ASR 模型识别带时间戳的字幕，再通过兼容对话模型依次流式生成总结摘要、章节总结和 HTML 思维导图；字幕以 `[时:分:秒 - 时:分:秒]: 文本` 展示，总结摘要和章节总结按 Markdown 渲染，思维导图按 HTML 渲染。结果会自动保存，重新选中媒体即可查看，再次点击可重新生成。
- **视频/音频提问**：内容总结页签栏最右侧新增「视频提问」或「音频提问」页签，根据已保存的带时间戳字幕向对话模型提问，答案流式展示并支持多轮追问；提问使用独立的系统提示词，可在设置中配置。
- **播放页识别结果**：音频和视频播放页会展示已保存的内容总结，并根据播放或拖动进度自动滚动字幕，将当前字幕行高亮加粗。
- **连续播放与定时播放**：视频和音频播放页都有一块「播放控制」：可按列表顺序切到上一个或下一个，并把连播设为关闭、顺序连播、列表循环或单曲循环，播完后自动接续；勾选「定时停止」后按填写的分钟数（任意整数，上限 24 小时）到点暂停，取消勾选即关闭。想在当前媒体播完后停下，把连播设为关闭即可。连播模式和定时停止的分钟数保存在浏览器里，运行中的定时器只在当前页面有效。
- **中文配音**：在库存选中一个视频或音频，点击「中文配音」即可复用 ASR 字幕、翻译成中文，再用语音合成模型朗读译文并拼接成中文配音 MP3，自动加入音频库存；同时保存带时间戳的中文字幕 JSON 和 SRT，播放配音时可同步显示；翻译模型留空时沿用对话模型。再次配音会重新生成并替换已有结果。
- **搜索**：在「搜索」页按关键词查找视频和音频，范围覆盖标题、已识别的字幕和内容总结；多个关键词用空格分隔，可按全部、视频、音频筛选。结果会高亮命中的片段，点击字幕片段可从对应时间点开始播放。
- **模型配置**：在「模型」页集中管理语音识别、内容总结、字幕翻译和语音合成服务，可保存修改、逐项测试连接或恢复环境变量配置；内容总结下的「总结摘要」「章节总结」「思维导图」「视频/音频提问」分别配置独立的系统提示词；语音识别可选择 `whisper-large-v3-turbo` 或 `MOSS-Transcribe-Diarize` 类型并填写实际部署的模型名称，语音合成支持小米 MIMO 与 OpenAI 兼容接口，API Key 不会回显。
- **多选删除**：支持单条勾选、全选、取消全选；删除前确认，确认后同时移除视频文件、封面和库存记录。
- **独立部署**：Node.js 服务 + 静态 Web 页面，一条 `docker compose` 命令启动；`yt-dlp`、`ffmpeg` 和可选择代理都在容器内配置。
- **可选访问保护**：默认仅绑定本机 `127.0.0.1`；开启 `BASIC_AUTH_PASSWORD` 后启用 HTTP Basic Auth。
- **本地数据**：宿主机的 `./data` 挂载到容器的 `/data`，保存视频、封面、字幕、`library.json`、`channels.json` 和页面模型配置 `settings.json`。
- **主题与语言**：右上角可切换浅色/深色主题和中英文；未手动设置主题时，白天使用亮色、夜间使用暗色。语言、主题和上次选中的页签会保留在浏览器中。
- **响应式界面**：适配桌面和窄屏设备，顶部五个页签在小屏下可横向滚动。

## 界面截图与操作说明

以下截图使用隔离的演示数据，仅用于展示界面，不会影响本地库存。

### 1. 下载界面

打开应用后默认进入「下载」。左侧以竖排页签区分「本地下载」和「第三方下载」，窄屏下自动改为横排。本地下载中粘贴 YouTube 或 Bilibili 视频链接，按需选择视频分辨率和音频音质，点击「下载视频」保留画面和原声，或点击「下载音频」单独保存 MP3；按回车默认下载视频。分辨率选项表示可下载的上限，源站没有该档位时会选择较低的可用画质；高音频码率不会提升低质量音源。下载期间，任务进度和失败信息也显示在此页面；有排队或进行中的任务时，「下载」页签上会显示数量角标。

下载页面只负责下载。需要字幕和内容总结时，到「库存 → 视频」或「库存 → 音频」选中一项后点击「内容总结」（见第 5 节）。下图中「下载」页签上的 2 表示有两个任务正在进行（排队或下载中，失败的不计入），在库存等其他页签也能看到；失败的任务会显示原因，可「重试」或「忽略」。

![下载界面](docs/screenshots/01-download.png)

### 2. 视频库存

库存左侧以竖排页签区分「视频」和「音频」。进入「视频」后可按封面、标题、时长、文件大小和创建时间浏览已下载内容。点击封面或标题后进入只显示当前视频的详情页，播放器在上、内容页签在下；勾选一个视频后可「转为音频」「内容总结」或「中文配音」，勾选一项或多项后可上传或批量删除。

![视频库存](docs/screenshots/02-library-videos.png)

### 3. 音频库存

进入库存左侧的「音频」页签查看 MP3，标题带有「MP3」前缀。已完成识别的音频在封面右上角标有「已识别」，中文配音音频标有「已配音」，识别过程中显示「识别中…」，尚未识别的不加标识。点击封面或标题后进入只显示当前音频的详情页，不再展示封面，音频播放器位于上方，详情信息中显示可在新标签页打开的原视频链接；勾选一个音频后可使用「内容总结」和「中文配音」，上传和批量删除操作与视频库存一致。

![音频库存](docs/screenshots/03-library-audio.png)

### 4. 视频播放界面

在视频库存中点击封面或标题，即可进入单媒体详情页播放视频。播放器支持浏览器原生播放、进度拖动、音量和全屏控制；点击「返回库存」可返回列表并保留列表位置。播放器下方的「播放控制」提供「上一个 / 下一个」（按库存列表顺序，首尾不环绕）、连播模式（关闭 / 顺序连播 / 列表循环 / 单曲循环）、和「定时停止」（勾选后才开启，按填写的任意分钟数到点暂停；到点或取消勾选后复选框自动清空，分钟数保留）。连播关闭时每个媒体播完即停；想在某一项之后停下，把连播切到关闭即可。播放队列就是进入播放页前所在的列表：从库存进入是当前页签的全部媒体，从搜索进入是当前搜索结果。

![视频播放界面](docs/screenshots/04-video-player.png)

### 5. 内容总结界面

在库存中勾选一个音频或视频，点击「内容总结」。识别面板与播放详情页一样提供「时间戳字幕」「总结摘要」「章节总结」「思维导图」以及「视频提问 / 音频提问」页签，默认展示时间戳字幕，可在处理过程中随时切换；字幕识别完成后，总结摘要、章节总结和思维导图依次流式输出，其中前两者支持 Markdown 展示，思维导图支持 HTML 展示。结果自动保存，之后重新选中该媒体即可查看，无需再次调用模型。已识别的媒体也可再次点击「内容总结」重新识别并替换结果。提问页签根据已保存的时间戳字幕回答输入的问题，支持多轮追问，回答以流式方式展示。

![内容总结界面](docs/screenshots/05-audio-recognition.png)

### 6. 音频播放与同步字幕

在音频库存中点击封面或标题即可直接播放。播放器下方提供「时间戳字幕」「总结摘要」「章节总结」「思维导图」「音频提问」（视频详情页为「视频提问」）页签，默认展示时间戳字幕：字幕随播放进度高亮并可点击跳转；总结摘要、章节总结和思维导图分别由同一聊天模型使用独立系统提示词生成，前两者按 Markdown 渲染，思维导图按 HTML 渲染。提问页签基于带时间戳的字幕回答用户问题，支持多轮追问。视频详情页使用相同布局。

![音频播放与同步字幕](docs/screenshots/06-audio-player.png)

### 7. 删除确认

勾选库存项目后点击「删除所选」，页面会要求再次确认。确认后同时删除媒体文件、封面、库存记录和对应的识别结果，且无法撤销；点击「取消」或按 Esc 可放弃删除。

![删除确认](docs/screenshots/07-delete-confirmation.png)

### 8. 搜索

进入顶部的「搜索」，输入关键词即可在所有视频和音频的标题、字幕与内容总结中查找，输入过程中会自动搜索，按回车可立即搜索。结果把标题命中的排在前面，其余按创建时间倒序；每个字段只展示前几处命中，并标注还有多少处未显示。点击字幕片段会打开播放页并从对应时间开始播放，点击总结片段会打开播放页并滚动到内容总结；点击「返回搜索结果」回到原来的列表位置。

![搜索](docs/screenshots/08-search.png)

字幕和内容总结来自已完成的「内容总结」，尚未识别的音频或视频只能按标题搜到。

### 9. 常看频道收藏

进入顶部最左侧的「常看」，只需粘贴频道链接即可收藏，服务端会自动获取频道名称，无需填写名称或 YouTube Data API Key。支持常见 YouTube 频道链接和 `space.bilibili.com/UID`；名称优先由 `yt-dlp` 读取首个频道的元数据（不下载媒体，复用 `YTDLP_ARGS` 中的代理/cookies 配置），B 站扁平列表没有频道名时改用公开的名片接口和最新视频的作者。已收藏频道显示为左侧竖排页签，右侧展示当前频道视频；点击「打开频道」会在新标签页访问原频道，也可以随时取消收藏。收藏保存在本机服务的 `data/channels.json`，右上角显示云端配置和同步状态。

频道头像和最新视频都**不需要登录**任何平台账号：

- **头像**：服务端在后台读取频道公开页面的头像并保存到 `channels.json`，首次加载后几秒内显示；加载失败时显示名称首字。
- **最新视频**：点击左侧频道页签，右侧显示最近 10 条视频。YouTube 使用频道公开的 Atom 订阅源（`youtube.com/feeds/videos.xml?channel_id=…`，@handle 会先解析成频道 ID），B 站使用公开的投稿列表接口（`api.bilibili.com/x/series/recArchivesByKeywords`）。两者都无需 API Key。
- **兜底**：公开接口被限流或网络不通时，自动改用 `yt-dlp` 读取频道列表（B 站再逐条补全标题），因此 `YTDLP_ARGS` 中的代理和 cookies 同样生效；B 站持续触发风控时可在 `YTDLP_ARGS` 中配置 `--cookies`。`yt-dlp` 的 YouTube 列表不带发布时间，所以服务端会拿它解析出的频道 ID 再读一次 Atom 订阅源补全时间；订阅源也读不到时，列表照常显示，只是不显示日期。
- **B 站 412**：投稿列表接口对匿名请求会随机返回 412，服务端先重试最多 5 次（间隔不到 1 秒），再回退到 `yt-dlp`；两条路径都失败时页面会显示原因和「重试」按钮。
- **缓存与操作**：列表在服务端缓存 10 分钟，「刷新」可强制更新；每条视频可直接「下载视频」或「下载音频」，已在库存或正在下载的视频会显示状态。

![常看频道收藏](docs/screenshots/09-channels.png)

### 10. 英文与深色模式

右上角的语言按钮可在中文和英文之间即时切换，主题按钮可手动切换亮色和暗色；两项选择都会保存，刷新后仍然生效。

![英文深色模式](docs/screenshots/10-english-dark.png)

### 11. 中文配音

在库存中勾选一个视频或音频，点击「中文配音」。面板按步骤显示进度：识别带时间戳的字幕 → 翻译成中文（字幕下方逐行出现译文）→ 合成中文语音（进度条）→ 拼接音频并加入库存。完成后提示「已生成中文配音」，新的 MP3 出现在「库存 → 音频」最上方，标题带「（中文配音）」后缀；同时保存带时间戳的中文字幕，播放配音时可同步查看。已识别或已配音的媒体也可再次执行，新的配音和中文字幕会替换旧结果，不会新增重复库存记录。点击「关闭」可中途中止。需要先在服务端配置语音合成模型，翻译模型可选，留空时沿用对话模型。

![中文配音](docs/screenshots/11-chinese-dubbing.png)

### 12. 模型设置

进入顶部的「设置」，可集中配置语音识别、内容总结、字幕翻译和语音合成。内容总结下的「总结摘要」「章节总结」「思维导图」「视频/音频提问」分为四个提示词分组，各自配置独立的系统提示词。标题栏与「保存更改」按钮会吸顶，长页面编辑时也能随时保存；语音识别先选模型类型（`whisper-large-v3-turbo` 或 `MOSS-Transcribe-Diarize`）再填实际部署的模型名称，语音合成可选择小米 MIMO 或 OpenAI 兼容接口，MIMO 支持内置音色和朗读风格。

![模型设置](docs/screenshots/12-model-settings.png)

需要更新配图时，在本机安装 Chrome 和 ffmpeg 后运行以下命令。脚本使用隔离的演示数据重新生成全部 12 张截图，不会修改正式库存，也不会访问真实云服务；下载页截图里的任务列表和中文配音面板的进度由脚本模拟的接口响应提供，不会真的下载或调用模型。可通过 `CHROME_PATH` 和 `FFMPEG_PATH` 指定程序位置。

```bash
node docs/capture-screenshots.mjs
```

## GitHub Pages 静态演示

仓库包含 `.github/workflows/pages.yml`，把 `public/` 原样发布为静态网站，不需要 Node.js 构建步骤。将代码合并到 `main` 后，在 GitHub 仓库的 **Settings → Pages → Build and deployment** 中将 **Source** 设为 **GitHub Actions**。

`public/demo.js` 在 `*.github.io` 上自动启用，也可用 `?demo=1` 手动开启。它提供本地示例数据，保留页签、主题、语言和搜索等展示交互；下载、播放、删除和保存设置等操作不会请求真实后端。正式 Node 服务默认不受影响。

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

## 从库存手动上传到另一台服务器

两台机器部署同一版本，不需要切换模式。两端都可下载和播放。在两端的 Compose 环境中设置相同的 `UPLOAD_TOKEN`（可用 `openssl rand -hex 32` 生成一次，私下保存，不要提交）。仅发送端需要设置 `CLOUD_URL=https://video.example.com`，替换为接收端的 HTTPS 站点根地址。设置后重新创建容器。

在发送端库存中勾选一项或多项，点击「同步云端」。保持页面打开，文件按顺序发送，包含封面、标题，以及已识别保存的字幕、总结摘要、章节总结、思维导图（若有中文字幕 SRT 也一并带上）。若云端已有同一媒体 ID，媒体文件、封面和库存记录不覆盖、不重复添加，但会补传或更新发送端当前的识别结果；发送端尚未识别的项目不会清空云端已有的识别结果。识别结果随请求体尾部传输（单项目上限 64 MiB），不放进请求头，刷新接收端库存即可播放和查看字幕摘要。未设置令牌时接收接口关闭。

「常看」页的频道收藏也会使用同一云端配置。**收藏和取消收藏都只改本地，不会主动同步云端**；点击「同步云端」才会把本地收藏补传到云端，已有频道会跳过，补传不会删除云端额外项目。因此取消收藏后云端可能仍保留该频道，需要时在云端处理。云端失败不影响本地收藏，可稍后重试。

公网部署务必启用 HTTPS 和访问认证。`POST /api/import` 使用独立 Bearer 令牌，反向代理必须转发 Authorization，不能再对该路径要求 Basic Auth。按需调整代理请求体限制和超时，应用单文件上限 20 GiB、最长 1 小时；大文件建议关闭代理请求缓冲。不要将令牌写进镜像或前端。

## 配置

顶部「设置」页左侧以竖排页签区分「下载设置」和「模型设置」。下载设置可配置自动重试次数、最大并发下载数、元数据超时，以及 **下载完成后自动同步到云端**。自动重试默认 3 次，指首次失败后的额外重试，设为 0 可关闭；仅元数据读取或媒体下载失败会重试，配置错误不会重复执行。配置保存在 `data/settings.json` 的 `download` 中，与模型设置共用「保存更改」和「恢复默认」操作。额外 `yt-dlp` 参数不在页面展示，仍通过 `YTDLP_ARGS` 环境变量配置。

自动同步复用下文的 `CLOUD_URL` 和 `UPLOAD_TOKEN`，仅处理开启后新完成的视频或音频下载，不会重复处理云端接收的媒体，也不会自动上传视频转音频或中文配音生成的衍生媒体。同步期间任务显示「正在同步云端」；同步失败会单独提示，但下载任务仍算完成，本地媒体正常保留，可在库存中再次手动「同步云端」。模块会显示当前云端接收端是否已配置。

可直接在「模型设置」页签修改模型服务，保存后立即生效，无需重启。页面配置写入 `data/settings.json` 并逐字段覆盖下表的环境变量；密钥不会回显，留空表示保留已有关键。点击「测试连接」可用当前表单内容发起一次真实的最小请求，不会保存表单；点击「恢复默认」可删除页面覆盖项和页面保存的密钥。

也可以先复制样例文件，再按需修改 `.env` 作为默认配置。Docker Compose 会自动读取该文件；`.env` 已被 Git 忽略，不要提交真实密钥。

```bash
cp .env.example .env
```

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATA_DIR` | `/data` | 数据目录，保存 `videos/`、`thumbnails/`、`summaries/`、`subtitles/`、`tmp/`、`library.json`、`channels.json` 和 `settings.json` |
| `HOST` | `0.0.0.0` | 容器内监听地址 |
| `PORT` | `3000` | 容器内监听端口 |
| `DOWNLOAD_RETRIES` | `3` | 下载任务失败后的额外自动重试次数，范围 0–10；0 表示关闭 |
| `MAX_CONCURRENT` | `2` | 同时进行的下载任务数，范围 1–4 |
| `METADATA_TIMEOUT_MS` | `60000` | 读取视频信息的最长等待时间，范围 1000–600000 毫秒 |
| `YTDLP_PATH` | `yt-dlp` | `yt-dlp` 命令或可执行文件路径 |
| `FFMPEG_PATH` | `ffmpeg` | `ffmpeg` 命令或可执行文件路径 |
| `YTDLP_ARGS` | 空 | 追加给 `yt-dlp` 的 JSON 字符串数组，视频下载和频道名称获取共用 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 空 | 仅在不用 Docker 直接运行时生效：频道公开接口的 HTTP 代理，`YTDLP_ARGS` 中的 `--proxy` 优先。容器部署请在 `YTDLP_ARGS` 中配置代理；SOCKS 代理也只通过 `YTDLP_ARGS` 配置 |
| `BASIC_AUTH_USER` | `admin` | Basic Auth 用户名 |
| `BASIC_AUTH_PASSWORD` | 空 | 设置后启用 Basic Auth；为空表示关闭 |
| `ASR_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容 ASR 服务的基础地址，需包含 `/v1` |
| `ASR_API_KEY` | 空 | ASR API 密钥；本地服务不要求认证时可留空 |
| `ASR_TYPE` | `whisper-large-v3-turbo` | ASR 模型类型：`whisper-large-v3-turbo` 或 `MOSS-Transcribe-Diarize`，决定默认响应格式 |
| `ASR_MODEL` | `whisper-1` | 用于 `POST /v1/audio/transcriptions` 的语音识别模型 |
| `ASR_RESPONSE_FORMAT` | 自动 | ASR 响应格式；按类型自动选择：`whisper-large-v3-turbo` 默认 `verbose_json`（`gpt-4o*` 默认 `json`），`MOSS-Transcribe-Diarize` 默认 `json`，可手动覆盖 |
| `ASR_PROMPT` | 空 | 可选 ASR 提示词，用于提供音频上下文、专有名词或术语 |
| `CHAT_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容对话服务的基础地址，需包含 `/v1` |
| `CHAT_API_KEY` | 空 | 对话模型 API 密钥；本地服务不要求认证时可留空 |
| `CHAT_MODEL` | `gpt-4o-mini` | 用于 `POST /v1/chat/completions` 的总结摘要、章节总结和思维导图模型 |
| `CHAT_SYSTEM_PROMPT` | 见 `.env.example` | 总结摘要系统提示词；留空时不发送 system 消息 |
| `CHAT_CHAPTER_SYSTEM_PROMPT` | 见 `.env.example` | 章节总结独立系统提示词，复用同一聊天模型；留空时不发送 system 消息 |
| `CHAT_MINDMAP_SYSTEM_PROMPT` | 见 `.env.example` | 思维导图独立系统提示词，要求模型输出 HTML 片段；留空时不发送 system 消息 |
| `CHAT_QUESTION_SYSTEM_PROMPT` | 见 `.env.example` | 视频/音频提问独立系统提示词，基于带时间戳字幕回答；留空时不发送 system 消息 |
| `CHAT_USER_PROMPT` | 见 `.env.example` | 用户提示词模板，必须包含 `{{transcript}}`，可选 `{{title}}` |
| `TRANSLATE_BASE_URL` | 空 | OpenAI 兼容翻译服务的基础地址，需包含 `/v1`；留空时使用 `CHAT_BASE_URL` |
| `TRANSLATE_API_KEY` | 空 | 翻译模型 API 密钥；留空时使用 `CHAT_API_KEY` |
| `TRANSLATE_MODEL` | 空 | 用于 `POST /v1/chat/completions` 的翻译模型；留空时使用 `CHAT_MODEL` |
| `TRANSLATE_SYSTEM_PROMPT` | 见 `.env.example` | 翻译系统提示词，默认要求保留编号并逐行译为简体中文；留空时不发送 system 消息 |
| `TTS_PROVIDER` | `openai` | 语音合成接口类型：`openai` 或 `mimo`；页面下拉顺序为小米 MIMO、OpenAI 兼容 |
| `TTS_BASE_URL` | 空 | 语音合成服务基础地址；OpenAI 兼容模式必填，MIMO 默认 `https://api.xiaomimimo.com/v1` |
| `TTS_API_KEY` | 空 | 语音合成 API 密钥；本地服务不要求认证时可留空 |
| `TTS_MODEL` | 空 | OpenAI 兼容模式使用 `POST /v1/audio/speech`，模型必填；MIMO 使用 `POST /v1/chat/completions`，默认 `mimo-v2.5-tts` |
| `TTS_VOICE` | 自动 | 语音合成音色；OpenAI 兼容模式默认 `alloy`，MIMO 默认 `Chloe`，内置音色为 `mimo_default`、冰糖、茉莉、苏打、白桦、`Mia`、`Chloe`、`Milo`、`Dean` |
| `TTS_STYLE_PROMPT` | `自然、清晰、稳定地朗读。` | MIMO 的朗读风格，作为 user 消息；待朗读文本作为 assistant 消息，返回的 `audio.data` Base64 会解码为 WAV |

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

### 字幕识别与内容总结

配置 ASR 和对话模型后重新创建容器。例如在 Compose 文件旁的 `.env` 中设置（不要提交真实密钥）：

```dotenv
ASR_BASE_URL=https://api.openai.com/v1
ASR_API_KEY=your-asr-api-key
ASR_TYPE=whisper-large-v3-turbo
ASR_MODEL=whisper-1
CHAT_BASE_URL=https://api.openai.com/v1
CHAT_API_KEY=your-chat-api-key
CHAT_MODEL=gpt-4o-mini
CHAT_SYSTEM_PROMPT=你是视频内容总结助手。只依据用户提供的字幕，用简体中文输出准确、结构清晰的总结。
CHAT_CHAPTER_SYSTEM_PROMPT=你是视频章节总结助手。只依据字幕按内容脉络划分章节并概括每章要点。
CHAT_MINDMAP_SYSTEM_PROMPT=你是视频思维导图助手。只依据字幕输出 HTML 思维导图片段。
CHAT_QUESTION_SYSTEM_PROMPT=你是视频与音频内容问答助手。只依据带时间戳字幕回答问题。
CHAT_USER_PROMPT=视频标题：{{title}}\n\n字幕内容：\n{{transcript}}
```

ASR 与对话服务可以使用不同供应商。基础地址不要重复添加接口路径；服务端分别请求 `${ASR_BASE_URL}/audio/transcriptions` 和 `${CHAT_BASE_URL}/chat/completions`。ASR 使用非流式请求（OpenAI 兼容的 multipart 表单：`file`、`model`、`response_format`，可选 `prompt`），识别完成后页面集中展示带时间戳的字幕分段；总结摘要、章节总结和思维导图分别调用一次同一聊天模型，地址、密钥、模型名和用户提示词模板相同，系统提示词独立，三个请求都启用 `stream: true`，结果以 NDJSON 增量传递。

语音识别设置里先选「模型类型」，再填写实际部署的模型名称（名称由部署方决定，例如 `whisper-large-v3-turbo` 或 `MOSS-Transcribe-Diarize`）。目前支持两种类型的 OpenAI 兼容接口：

| 类型 | 默认响应格式 | 说明 |
| --- | --- | --- |
| `whisper-large-v3-turbo` | `verbose_json`（`gpt-4o*` 为 `json`） | Whisper 系列，`segments[]` 只含 `start` / `end` / `text` |
| `MOSS-Transcribe-Diarize` | `json` | 带说话人分离，`segments[]` 额外带 `speaker_id`，每行文本以 `[S01]` 这类标签开头 |

两种类型的识别结果都会统一重建为 `[起始秒 - 结束秒]: 文本`（秒数最多保留两位小数，例如 `[0.06 - 3.04]: [S01] 大家好`），再交给对话模型总结；MOSS 服务自己拼出的整段 `text`（夹杂 `[0.06][S01]` 标记）不会被使用。说话人标签会保留在字幕里用于展示和搜索，但「中文配音」翻译和朗读前会去掉。响应格式可在「响应格式」里手动覆盖；服务未返回时间分段时，页面只能显示完整识别文本，需要保留时间戳时应选择支持分段时间的 ASR 服务。

提示词均可通过 `.env` 修改。`CHAT_USER_PROMPT` 中的 `{{title}}` 会替换为媒体标题，`{{transcript}}` 会替换为完整字幕；模板必须保留 `{{transcript}}`。提示词中的 `\n` 会转换为换行，`ASR_PROMPT` 留空时不会发送该字段。

在库存的「音频」或「视频」页签中只选择一项，点击「同步云端」右侧的「内容总结」。已有 MP3 会直接发送给 ASR 服务；处理视频时，会先由 ffmpeg 提取并压缩为 16 kHz 单声道 MP3。识别期间按钮显示「识别中…」，随后依次显示「总结中…」「章节总结中…」「思维导图中…」；字幕在识别完成后集中展示，总结摘要、章节总结和思维导图均流式展示。模型上下文长度、音频大小限制及可用模型由所选供应商决定。

识别成功的字幕、总结摘要、独立章节总结和思维导图 HTML 保存在 `DATA_DIR/summaries/<媒体ID>.json`，服务重启后仍然保留。选中带有已保存结果的音频或视频时会自动加载，无需重新调用模型；再次点击「内容总结」可重新生成并替换三类结果。旧版本保存的结果没有独立章节或思维导图字段，仍可按原来的内容摘要拆分展示，重新生成后升级为独立章节总结和思维导图。删除媒体时，对应的识别结果也会删除。

### 中文配音（翻译 + 语音合成）

「中文配音」把一个视频或音频变成一段中文语音 MP3：先复用 ASR 模式识别带时间戳的字幕（已有保存的字幕时直接复用，不再调用 ASR），再由翻译模型逐条译成中文，最后用语音合成模型朗读译文，各段语音之间加入 0.3 秒停顿，拼接成新的 MP3 加入「库存 → 音频」，标题带「（中文配音）」后缀并复用原封面。中文字幕同时保存到 `summaries/<配音ID>.json`（用于播放页同步显示和搜索）与 `subtitles/<配音ID>.zh-CN.srt`，删除配音时一并清理。翻译模型不是必填：`TRANSLATE_*` 三项分别留空时自动改用对话模型的地址、密钥和模型。语音合成模型必须配置，否则点击「中文配音」会直接提示未配置。

```dotenv
TRANSLATE_BASE_URL=https://api.example.com/v1
TRANSLATE_API_KEY=your-translate-api-key
TRANSLATE_MODEL=gpt-4o-mini
TTS_BASE_URL=https://api.example.com/v1
TTS_API_KEY=your-tts-api-key
TTS_MODEL=tts-1
TTS_VOICE=alloy
```

服务端请求 `${TRANSLATE_BASE_URL}/chat/completions`（非流式，字幕按 40 条或 3000 字符分批，模型漏译的行会退回原文朗读）和 `${TTS_BASE_URL}/audio/speech`（`response_format: mp3`，最多 3 个并发请求，超过 900 字的段落按句切分）。页面以 NDJSON 展示进度：识别字幕 → 翻译 → 合成语音（显示进度条）→ 拼接入库；完成后自动刷新库存。页面再次点击「中文配音」会请求 `POST /api/videos/<媒体ID>/dub?refresh=1`，重新生成并替换同一个配音记录及文件；不带 `refresh=1` 的接口调用仍会在已有配音时直接返回原结果。配音期间可以关闭面板中止，已生成的临时文件会被清理。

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
- 频道头像和最新视频的公开接口由服务端直接请求（YouTube 订阅源、B 站投稿列表和名片接口），复用 `YTDLP_ARGS` 中的 `--proxy`（不用 Docker 直接运行时也读取 `HTTPS_PROXY` / `HTTP_PROXY`）；请求失败或被限流时回退到 `yt-dlp`。这些接口只读取公开数据，不需要登录。B 站投稿列表接口会对匿名请求随机返回 412（部分网络下约一半），服务端会自动重试几次，仍失败才回退到 `yt-dlp`；列表缓存 10 分钟，不必频繁刷新。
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
├── index.js               # HTTP 服务、下载任务、库存、搜索、Range 播放、静态页面
├── channel-feed.js        # 频道公开接口（头像、名称、最新视频）的抓取与解析，可选 HTTP 代理
├── public/
│   ├── index.html         # 页面壳、Tab、持久 live region
│   ├── app.js             # 页面逻辑（原生 JavaScript）
│   ├── channels.js        # 频道链接解析、规范化与防重
│   ├── i18n.js            # 中英文消息与语言偏好
│   ├── theme.js           # 主题初始化与时间配色
│   ├── styles.css         # 响应式浅色/深色样式
│   └── favicon.svg
├── docs/
│   ├── capture-screenshots.mjs # 使用隔离数据重新生成文档截图
│   └── screenshots/       # 界面截图与操作说明配图
├── test/
│   ├── server.test.mjs    # 使用假的 yt-dlp 验证完整 HTTP 流程
│   └── channel-feed.test.mjs # 频道公开接口解析、代理隧道、头像回填和视频列表
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## API

服务端提供以下接口，供页面使用：

- `GET /api/health`
- `GET /api/videos`
- `GET /api/search?q=关键词&type=all`（按标题、字幕和内容总结检索库存；`type` 可选 `all`、`video`、`audio`）
- `POST /api/download`（`{ "url": "..." }`）
- `GET /api/jobs`
- `POST /api/jobs/:id/dismiss`
- `POST /api/delete`（`{ "ids": ["..."] }`）
- `GET /api/videos/:id/thumbnail`
- `GET /api/videos/:id/stream`（支持 `Range`）
- `POST /api/videos/:id/audio`（将库存视频转换为 MP3，返回音频库存记录）
- `GET /api/videos/:id/summary`（读取已保存的字幕、总结摘要、章节总结、思维导图、模型名称和保存时间）
- `POST /api/videos/:id/summary`（NDJSON 流式返回字幕分段、总结摘要/章节总结/思维导图增量、状态和错误）
- `POST /api/videos/:id/question`（`{ "question": "…", "history": [{ "question": "…", "answer": "…" }] }`，根据已保存的时间戳字幕流式返回 NDJSON 回答增量）
- `GET /api/channels`（读取本机频道收藏和云端配置状态；`avatarsPending` 表示头像仍在后台获取）
- `POST /api/channels`（传入 `{ "url": "..." }` 新增本机收藏，服务端自动获取名称，不请求云端；已有规范化频道键会跳过，兼容包含完整名称和键的旧记录。`cloud.status` 为 `manual` 表示云端已配置但需手动补传）
- `GET /api/channels/:key/videos`（已收藏频道最近的 10 条视频，`?refresh=1` 跳过缓存；返回 `source`、`fetchedAt` 和每条视频的 `libraryId`）
- `GET /api/channel-thumbnail?url=…`（代理 YouTube、B 站频道头像和视频封面，仅允许 `ytimg.com`、`hdslb.com`、`ggpht.com`、`googleusercontent.com` 的 HTTPS 图片）
- `DELETE /api/channels/:key`（取消本机收藏，不请求云端）
- `POST /api/channels/sync`（把本机收藏补传到云端，不删除云端额外项目）
- `POST /api/upload`（`{ "id": "…" }`，把库存媒体、封面及已保存的识别结果同步到 `CLOUD_URL`，返回 `{ existing, recognitionUpdated }`）
- `POST /api/channel-import`、`DELETE /api/channel-import`（云端接收端，使用独立 Bearer `UPLOAD_TOKEN`）
- `POST /api/import`（云端媒体与识别结果接收端，使用独立 Bearer `UPLOAD_TOKEN`；`x-media` 头携带元数据与 `recognitionSize`，请求体依次为封面、媒体、识别结果 JSON）

搜索接口忽略大小写，`q` 中用空格分隔的多个关键词需全部命中，最多 100 个字符、8 个关键词，一次最多返回 50 条；每条结果带有各字段的命中次数、高亮区间，以及字幕片段所属的时间点。关键词为空或超出限制时返回 `invalid_query`，`type` 不合法时返回 `invalid_type`。

## 测试

`npm test` 使用假的 `yt-dlp` 和本地模拟 OpenAI 兼容服务，验证下载任务、库存、搜索、封面、Range 播放、批量删除、字幕与总结流式输出、中断清理、失败处理、超时和 Basic Auth；频道头像、名称和最新视频的公开接口通过注入的抓取函数模拟，不访问真实 YouTube、B 站或模型服务。真实下载能力取决于部署环境能否访问 YouTube，以及 `yt-dlp` 的当前可用性。
