import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { startServer } from '../index.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const OUTPUT = path.join(ROOT, 'docs', 'screenshots')
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const workspace = mkdtempSync(path.join(ROOT, '.screenshots-'))
const dataDir = path.join(workspace, 'data')
const chromeProfile = path.join(workspace, 'chrome-profile')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function writeExecutable(file, source) {
  writeFileSync(file, source, 'utf8')
  chmodSync(file, 0o755)
  return file
}

function runFfmpeg(args) {
  const result = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    encoding: 'utf8',
  })
  if (result.error || result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.error?.message || result.stderr || result.status}`)
  }
}

function thumbnail(file, title, subtitle, colors) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient></defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <circle cx="1080" cy="110" r="230" fill="#fff" opacity=".08"/>
  <circle cx="140" cy="680" r="300" fill="#fff" opacity=".06"/>
  <rect x="70" y="70" width="84" height="84" rx="24" fill="#fff" opacity=".18"/>
  <path d="M101 91v42l35-21z" fill="#fff"/>
  <text x="70" y="520" fill="#fff" font-family="system-ui,sans-serif" font-size="54" font-weight="700">${title}</text>
  <text x="70" y="590" fill="#fff" opacity=".82" font-family="system-ui,sans-serif" font-size="30">${subtitle}</text>
</svg>`
  writeFileSync(file, svg, 'utf8')
}

function prepareDemoData() {
  for (const name of ['videos', 'thumbnails', 'summaries', 'subtitles', 'tmp']) {
    mkdirSync(path.join(dataDir, name), { recursive: true })
  }
  const video = path.join(dataDir, 'videos', 'demo-video-1.mp4')
  const audio = path.join(dataDir, 'videos', 'audio-demo-1.mp3')
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video,
  ])
  runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100', '-t', '4', '-c:a', 'libmp3lame', audio])
  thumbnail(path.join(dataDir, 'thumbnails', 'demo-video-1.svg'), 'DeepSeek', 'LOCAL DEPLOYMENT GUIDE', ['#172554', '#2563eb'])
  thumbnail(path.join(dataDir, 'thumbnails', 'demo-video-2.svg'), 'Open Source', 'BILIBILI CREATOR SERIES', ['#581c87', '#c026d3'])
  thumbnail(path.join(dataDir, 'thumbnails', 'audio-demo-1.svg'), 'AI Podcast', 'SPEECH RECOGNITION', ['#064e3b', '#059669'])
  const videos = [
    {
      id: 'dub-audio-demo-1', type: 'audio', title: 'AI 播客：DeepSeek 与本地语音识别（中文配音）', channel: '技术演示频道', duration: 4,
      size: statSync(audio).size, mime: 'audio/mpeg', url: 'https://www.youtube.com/watch?v=demoAudio01',
      filename: 'videos/audio-demo-1.mp3', thumbnail: 'thumbnails/audio-demo-1.svg', createdAt: '2026-12-24T11:00:00.000Z',
    },
    {
      id: 'demo-video-2', type: 'video', title: 'B 站开源项目实践', channel: '开源演示频道', duration: 3,
      size: statSync(video).size, mime: 'video/mp4', url: 'https://www.bilibili.com/video/BV1Demo00002',
      filename: 'videos/demo-video-1.mp4', thumbnail: 'thumbnails/demo-video-2.svg', createdAt: '2026-12-24T10:00:00.000Z',
    },
    {
      id: 'audio-demo-1', type: 'audio', title: 'AI 播客：DeepSeek 与本地语音识别', channel: '技术演示频道', duration: 4,
      size: statSync(audio).size, mime: 'audio/mpeg', url: 'https://www.youtube.com/watch?v=demoAudio01',
      filename: 'videos/audio-demo-1.mp3', thumbnail: 'thumbnails/audio-demo-1.svg', createdAt: '2026-12-23T10:00:00.000Z',
    },
    {
      id: 'demo-video-1', type: 'video', title: 'DeepSeek 本地部署入门', channel: '技术演示频道', duration: 4,
      size: statSync(video).size, mime: 'video/mp4', url: 'https://www.youtube.com/watch?v=demoVideo01',
      filename: 'videos/demo-video-1.mp4', thumbnail: 'thumbnails/demo-video-1.svg', createdAt: '2026-12-22T10:00:00.000Z',
    },
  ]
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({ version: 1, videos }, null, 2), 'utf8')
  writeFileSync(path.join(dataDir, 'summaries', 'audio-demo-1.json'), JSON.stringify({
    version: 1,
    id: 'audio-demo-1',
    subtitles: [
      { start: 0, end: 1.2, text: 'DeepSeek 可以与本地语音识别服务组合使用。' },
      { start: 1.2, end: 2.4, text: '字幕识别完成后，对话模型会整理重点。' },
      { start: 2.4, end: 3.6, text: '保存结果后，搜索页也能检索这些内容。' },
    ],
    summary: '本期演示 DeepSeek 与本地 ASR 的组合流程：先识别音频字幕，再生成摘要，最后通过统一搜索查找标题、字幕和总结。',
    updatedAt: '2026-12-24T12:00:00.000Z',
    asrModel: 'demo-asr',
    chatModel: 'demo-chat',
  }, null, 2), 'utf8')
  writeFileSync(path.join(dataDir, 'summaries', 'dub-audio-demo-1.json'), JSON.stringify({
    version: 1,
    id: 'dub-audio-demo-1',
    sourceId: 'audio-demo-1',
    language: 'zh-CN',
    subtitles: [
      { start: 0, end: 1.2, text: 'DeepSeek 可以与本地语音识别服务组合使用。' },
      { start: 1.2, end: 2.4, text: '字幕识别完成后，对话模型会整理重点。' },
    ],
    summary: '',
    updatedAt: '2026-12-24T11:00:00.000Z',
  }, null, 2), 'utf8')
  writeFileSync(path.join(dataDir, 'subtitles', 'dub-audio-demo-1.zh-CN.srt'), [
    '1', '00:00:00,000 --> 00:00:01,200', 'DeepSeek 可以与本地语音识别服务组合使用。', '',
    '2', '00:00:01,200 --> 00:00:02,400', '字幕识别完成后，对话模型会整理重点。', '',
  ].join('\n'), 'utf8')
  const channels = [
    {
      key: 'youtube:handle:deepseek', name: 'DeepSeek', url: 'https://www.youtube.com/@DeepSeek',
      platform: 'youtube', createdAt: 1798150000000,
    },
    {
      key: 'bilibili:123456', name: 'B 站开源演示', url: 'https://space.bilibili.com/123456',
      platform: 'bilibili', createdAt: 1798140000000,
    },
  ]
  writeFileSync(path.join(dataDir, 'channels.json'), JSON.stringify({ version: 1, channels }, null, 2), 'utf8')
  return writeExecutable(path.join(workspace, 'fake-yt-dlp'), `#!${process.execPath}
if (process.argv.includes('--version')) process.exit(0)
process.exit(1)
`)
}

async function waitForFile(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${file}`)
    await sleep(50)
  }
}

async function connectChrome() {
  chromeProcess = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${chromeProfile}`,
    '--window-size=1440,1000',
    'about:blank',
  ], { stdio: 'ignore' })
  const portFile = path.join(chromeProfile, 'DevToolsActivePort')
  await waitForFile(portFile)
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  let targets
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      if (targets.some(target => target.type === 'page')) break
    } catch {}
    await sleep(50)
  }
  const page = targets?.find(target => target.type === 'page')
  if (!page) throw new Error('No Chrome page target available')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (!message.id) return
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  await call('Page.enable')
  await call('Runtime.enable')
  await call('Network.enable')
  await call('Network.setCacheDisabled', { cacheDisabled: true })
  await call('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  })
  await call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  return { socket, call }
}

async function evaluate(call, expression) {
  const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Browser evaluation failed')
  return result.result.value
}

async function waitFor(call, expression, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await evaluate(call, `Boolean(${expression})`)) return
    await sleep(75)
  }
  throw new Error(`Timed out waiting for: ${expression}`)
}

async function capture(call, name, { resetScroll = true } = {}) {
  if (resetScroll) await evaluate(call, 'window.scrollTo(0, 0); document.getElementById("main-scroll").scrollTop = 0')
  await waitFor(call, 'Array.from(document.images).every(image => image.complete)')
  await sleep(150)
  const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(path.join(OUTPUT, name), Buffer.from(result.data, 'base64'))
  console.log(`captured ${name}`)
}

async function click(call, selector) {
  await evaluate(call, `document.querySelector(${JSON.stringify(selector)}).click()`)
}

// Served in place of /api/jobs for the first screenshots, so the download page shows its
// progress list, a failure, and the tab badge without downloading anything.
const demoJobs = [
  {
    id: 'demo-job-1', videoId: 'demoVideo03', type: 'video', url: 'https://www.youtube.com/watch?v=demoVideo03',
    status: 'running', phase: 'downloading', progress: 46, title: 'DeepSeek 本地部署进阶：GPU 推理配置',
    error: null, createdAt: '2026-12-25T08:00:00.000Z', updatedAt: '2026-12-25T08:00:40.000Z',
  },
  {
    id: 'demo-job-2', videoId: 'demoVideo04', type: 'audio', url: 'https://www.bilibili.com/video/BV1Demo00004',
    status: 'queued', phase: 'queued', progress: 0, title: null,
    error: null, createdAt: '2026-12-25T08:01:00.000Z', updatedAt: null,
  },
  {
    id: 'demo-job-3', videoId: 'demoVideo05', type: 'video', url: 'https://www.youtube.com/watch?v=demoVideo05',
    status: 'error', phase: 'error', progress: 0, title: 'Open Source · Bilibili Creator Series',
    error: { code: 'download_failed', detail: null }, createdAt: '2026-12-25T07:50:00.000Z', updatedAt: '2026-12-25T07:50:12.000Z',
  },
]

const demoDubEvents = [
  { type: 'status', phase: 'transcribing' },
  { type: 'subtitle', start: 0, end: 1.2, text: 'DeepSeek can be combined with a local speech recognition service.' },
  { type: 'subtitle', start: 1.2, end: 2.4, text: 'After the subtitles are transcribed, the chat model organizes the key points.' },
  { type: 'subtitle', start: 2.4, end: 3.6, text: 'Once saved, the search page can also find this content.' },
  { type: 'status', phase: 'translating' },
  { type: 'translation', index: 0, text: 'DeepSeek 可以与本地语音识别服务组合使用。' },
  { type: 'translation', index: 1, text: '字幕识别完成后，对话模型会整理重点。' },
  { type: 'translation', index: 2, text: '保存结果后，搜索页也能检索这些内容。' },
  { type: 'status', phase: 'synthesizing', total: 3 },
  { type: 'speech', done: 1, total: 3 },
]

let app
let socket
let chromeProcess
try {
  const ytDlpPath = prepareDemoData()
  console.log('demo data ready')
  app = await startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    ytDlpPath,
    cloudUrl: 'https://cloud.example.com',
    uploadToken: 'demo-only-token',
    logger: { info() {}, warn() {} },
  })
  console.log(`demo server ready at ${app.url}`)
  const chrome = await connectChrome()
  socket = chrome.socket
  const call = chrome.call
  console.log('headless Chrome connected')
  let activeDemoJobs = demoJobs
  // The dubbing endpoint answers with a partial progress stream, so the panel stays mid-way for its screenshot.
  const demoDubBody = demoDubEvents.map(event => `${JSON.stringify(event)}\n`).join('')
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method !== 'Fetch.requestPaused') return
    const isDub = /\/api\/videos\/[^/]+\/dub(?:\?.*)?$/.test(message.params.request.url)
    void call('Fetch.fulfillRequest', {
      requestId: message.params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: isDub ? 'application/x-ndjson; charset=utf-8' : 'application/json' }],
      body: Buffer.from(isDub ? demoDubBody : JSON.stringify({ jobs: activeDemoJobs })).toString('base64'),
    })
  })
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/jobs' }, { urlPattern: '*/api/videos/*/dub*' }] })
  await call('Page.navigate', { url: app.url })
  await waitFor(call, 'document.readyState === "complete" && window.YtbI18n && document.getElementById("download-form")')
  await evaluate(call, `
    localStorage.setItem('ytb-viewer-language', 'zh')
    localStorage.setItem('ytb-viewer-theme', 'light')
    localStorage.setItem('ytb-viewer-tabs', JSON.stringify({ tab: 'download', libraryType: 'video', searchType: 'all' }))
  `)
  await call('Page.reload', { ignoreCache: true })
  await waitFor(call, 'document.getElementById("download-form") && document.querySelectorAll(".channel-item").length === 0')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 0 && document.querySelector("#tab-download").getAttribute("aria-selected") === "true"')
  await waitFor(call, 'document.querySelectorAll(".job").length === 2 && document.querySelector(".error-card") && !document.getElementById("download-count").hidden')
  await capture(call, '01-download.png')

  await click(call, '#tab-library')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 2')
  await capture(call, '02-library-videos.png')

  activeDemoJobs = []
  await waitFor(call, 'document.getElementById("download-count").hidden')

  await click(call, '[data-action="library-type"][data-library-type="audio"]')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 2')
  await waitFor(call, 'document.querySelector(".cover-badge-dubbed")?.textContent === "已配音"')
  await capture(call, '03-library-audio.png')

  await click(call, '.card-check[data-video-id="audio-demo-1"]')
  await waitFor(call, 'document.getElementById("summary-output")?.textContent.includes("DeepSeek")')
  await capture(call, '05-audio-recognition.png')

  await click(call, '[data-action="play"][data-video-id="audio-demo-1"]')
  await waitFor(call, 'document.getElementById("player-video") && document.getElementById("player-subtitle-output")?.textContent.includes("DeepSeek")')
  await capture(call, '06-audio-player.png')

  await click(call, '#tab-library')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 2')
  // The item is still selected from the recognition step; only check it when it is not.
  await evaluate(call, `document.querySelector('[data-action="close-summary"]')?.click()`)
  await evaluate(call, `const box = document.querySelector('.card-check[data-video-id="audio-demo-1"]'); if (!box.checked) box.click()`)
  await waitFor(call, '!document.querySelector("[data-action=dub-selected]")?.disabled')
  await click(call, '[data-action="dub-selected"]')
  await waitFor(call, 'document.getElementById("dub-progress")?.value === 33')
  await sleep(200)
  await capture(call, '11-chinese-dubbing.png')
  await click(call, '[data-action="close-dub"]')

  await click(call, '#tab-library')
  await click(call, '[data-action="library-type"][data-library-type="video"]')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 2')
  await click(call, '[data-action="play"][data-video-id="demo-video-1"]')
  await waitFor(call, 'document.getElementById("player-video") && document.querySelector(".player-title")?.textContent.includes("DeepSeek")')
  await capture(call, '04-video-player.png')

  await click(call, '#tab-library')
  await waitFor(call, 'document.querySelectorAll(".video-card").length === 2')
  await click(call, '.card-check[data-video-id="demo-video-1"]')
  await click(call, '[data-action="delete-selected"]')
  await waitFor(call, 'document.querySelector(".confirm")')
  await capture(call, '07-delete-confirmation.png')

  await click(call, '#tab-search')
  await waitFor(call, 'document.getElementById("search-input")')
  await evaluate(call, `
    const input = document.getElementById('search-input')
    input.value = 'DeepSeek'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  `)
  await waitFor(call, 'document.querySelectorAll(".search-result").length > 0 && !document.querySelector("#search-results")?.getAttribute("aria-busy")?.includes("true")')
  await capture(call, '08-search.png')

  await click(call, '#tab-channels')
  await waitFor(call, 'document.querySelectorAll(".channel-item").length === 2 && document.querySelector("[data-action=sync-channels]")')
  await capture(call, '09-channels.png')

  await click(call, '#tab-settings')
  await waitFor(call, 'document.getElementById("settings-form")')
  await evaluate(call, `
    const provider = document.getElementById('settings-tts-provider')
    provider.value = 'mimo'
    provider.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await waitFor(call, 'document.getElementById("settings-tts-provider").value === "mimo" && !document.querySelector(".settings-save").disabled')
  await evaluate(call, `
    const scroller = document.getElementById('main-scroll')
    const card = document.querySelector('[aria-labelledby="settings-tts-title"]')
    scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 112
  `)
  await sleep(200)
  await capture(call, '12-model-settings.png', { resetScroll: false })

  await click(call, '#language-toggle')
  await click(call, '#theme-toggle')
  await waitFor(call, 'document.documentElement.lang === "en" && document.documentElement.dataset.theme === "dark"')
  await capture(call, '10-english-dark.png')
} finally {
  if (socket) socket.close()
  if (chromeProcess) {
    chromeProcess.kill()
    await new Promise(resolve => {
      if (chromeProcess.exitCode !== null) resolve()
      else chromeProcess.once('exit', resolve)
    })
  }
  if (app) await app.close()
  rmSync(workspace, { recursive: true, force: true })
}
