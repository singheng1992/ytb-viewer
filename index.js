/**
 * Standalone YouTube and Bilibili library server.
 *
 * The process owns one HTTP port and the `/data` directory:
 *
 * - static web UI in `public/`
 * - `GET    /api/health`
 * - `GET    /api/channels` (local favorite channels)
 * - `POST   /api/channels` (add locally only; URL-only additions fetch their name)
 * - `DELETE /api/channels/:key` (delete locally only)
 * - `POST   /api/channels/sync` (additive cloud backfill)
 * - `POST   /api/channel-import` (Bearer-authenticated cloud channel receiver)
 * - `DELETE /api/channel-import` (Bearer-authenticated cloud channel deletion)
 * - `GET    /api/channels/:key/videos` (latest uploads of a favorite channel)
 * - `GET    /api/channel-thumbnail?url=…` (proxied channel cover image)
 * - `GET    /api/videos`
 * - `GET    /api/search` (title, subtitle, and summary matches)
 * - `POST   /api/download`
 * - `GET    /api/jobs`
 * - `POST   /api/jobs/:id/dismiss`
 * - `POST   /api/delete`
 * - `GET    /api/videos/:id/thumbnail`
 * - `GET    /api/videos/:id/stream` (HTTP Range supported)
 * - `POST   /api/videos/:id/audio` (convert a library video to MP3)
 * - `POST   /api/videos/:id/summary` (NDJSON transcript and summary stream)
 * - `GET    /api/settings` (effective download and model settings for the web form)
 * - `PUT    /api/settings` (save download and model overrides to data/settings.json)
 * - `DELETE /api/settings` (drop page overrides and restore defaults)
 * - `POST   /api/settings/test` (test a model provider with unsaved form values)
 *
 * yt-dlp and ffmpeg are installed in the container image instead of being
 * downloaded at runtime. The server has no npm dependencies; Node's built-in
 * HTTP, stream, and process APIs are sufficient.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync, openAsBlob,
} from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { copyFile } from 'node:fs/promises'
import { createWriteStream, mkdtempSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'

import {
  CHANNEL_FEED_LIMIT, fetchBilibiliChannelVideos, fetchBilibiliOwnerProfile, fetchBilibiliVideoDetails,
  fetchChannelProfile, fetchChannelThumbnail, fetchYouTubeChannelVideos, fetchYouTubeFeedVideos,
  isAllowedThumbnailUrl, isYouTubeChannelId, mergeBilibiliDetails, parseProxyUrl, parseYtDlpEntries,
} from './channel-feed.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(HERE, 'public')
const API_PREFIX = '/api/'
const DEFAULT_YTDLP_ARGS = ['--js-runtimes', 'node']
const VIDEO_RESOLUTIONS = new Set(['best', '2160', '1440', '1080', '720', '480', '360'])
const AUDIO_QUALITIES = new Set(['0', '320K', '256K', '192K', '128K', '96K'])
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MIMO_BASE_URL = 'https://api.xiaomimimo.com/v1'
const DEFAULT_MIMO_MODEL = 'mimo-v2.5-tts'
const DEFAULT_MIMO_STYLE_PROMPT = '自然、清晰、稳定地朗读。'
const TTS_PROVIDERS = new Set(['mimo', 'openai'])
const DEFAULT_CHAT_SYSTEM_PROMPT = '你是视频内容总结助手。只依据用户提供的字幕，用简体中文输出准确、结构清晰的总结。先概括主题，再列出核心要点；不要编造字幕中没有的信息。'
const DEFAULT_CHAT_CHAPTER_SYSTEM_PROMPT = '你是视频章节总结助手。只依据用户提供的字幕，用简体中文按内容脉络划分章节并概括每章要点。每章以“## 章节标题”开头，标题下用简洁的一段文字总结；不要输出前言、结语或总摘要，不要编造字幕中没有的信息。'
const DEFAULT_CHAT_MINDMAP_SYSTEM_PROMPT = '你是视频思维导图助手。只依据用户提供的字幕，用简体中文把内容整理成层级清晰的思维导图，并只输出可直接渲染的 HTML 片段。输出结构：<div class="mind-map-root"><strong>中心主题</strong></div><ul class="mind-map-branches"><li><strong>一级分支</strong><ul><li>二级要点</li></ul></li></ul>。使用 ul、li、strong、span、p 等语义化标签，最多三层；不要输出 Markdown、解释、代码围栏、<script>、<style>、外链资源或内联事件属性，不要编造字幕中没有的信息。'
const DEFAULT_CHAT_QUESTION_SYSTEM_PROMPT = '你是视频与音频内容问答助手。只依据用户提供的带时间戳字幕回答问题，用简体中文简洁作答；能引用出处时标注对应时间戳；字幕中没有的信息要明确说明无法从字幕确认，不要编造。'
const DEFAULT_CHAT_USER_PROMPT = '视频标题：{{title}}\\n\\n字幕内容：\\n{{transcript}}'
const DEFAULT_TRANSLATE_SYSTEM_PROMPT = '你是专业的字幕翻译。把用户给出的字幕逐条翻译成简体中文：严格保留 [编号] 开头的行格式和行数，每行只输出对应编号的译文；不要解释，不要合并或拆分行，不要添加引号或 Markdown。专有名词和产品名保留原文。'
// The two supported OpenAI-compatible ASR families. The type picks the default
// response format; the deployed model name is entered by the user.
const ASR_TYPES = Object.freeze(['whisper-large-v3-turbo', 'MOSS-Transcribe-Diarize'])
const DEFAULT_ASR_TYPE = ASR_TYPES[0]
const ASR_DIARIZE_TYPE = ASR_TYPES[1]
// Model settings saved from the web page override environment variables field by field.
const MODEL_SETTING_FIELDS = Object.freeze({
  asr: ['type', 'baseUrl', 'apiKey', 'model', 'responseFormat', 'prompt'],
  chat: ['baseUrl', 'apiKey', 'model', 'systemPrompt', 'chapterSystemPrompt', 'mindmapSystemPrompt', 'questionSystemPrompt', 'userPrompt'],
  translate: ['baseUrl', 'apiKey', 'model', 'systemPrompt'],
  tts: ['provider', 'baseUrl', 'apiKey', 'model', 'voice', 'stylePrompt'],
})
const MODEL_SETTING_LIMITS = {
  provider: 32, type: 64, baseUrl: 2048, apiKey: 4096, model: 256, voice: 128, responseFormat: 64,
  prompt: 8192, systemPrompt: 8192, chapterSystemPrompt: 8192, mindmapSystemPrompt: 8192, questionSystemPrompt: 8192, userPrompt: 8192,
  stylePrompt: 8192,
}
const PROMPT_FIELDS = new Set(['prompt', 'systemPrompt', 'chapterSystemPrompt', 'mindmapSystemPrompt', 'questionSystemPrompt'])
const DOWNLOAD_SETTING_FIELDS = Object.freeze(['autoSync', 'retries', 'maxConcurrent', 'metadataTimeoutMs', 'ytDlpArgs'])
const DOWNLOAD_SETTING_LIMITS = Object.freeze({
  retries: [0, 10],
  maxConcurrent: [1, 4],
  metadataTimeoutMs: [1000, 600000],
})
const DOWNLOAD_YTDLP_ARGS_LIMIT = 16384
const MODEL_TEST_TIMEOUT_MS = 30_000
const SETTINGS_BODY_LIMIT = 256 * 1024
// Long transcripts are translated in batches and synthesized in limited parallel requests.
const TRANSLATE_BATCH_SEGMENTS = 40
const TRANSLATE_BATCH_CHARS = 3000
const SPEECH_CHUNK_CHARS = 900
const SPEECH_CONCURRENCY = 3
const SPEECH_GAP_SECONDS = 0.3
const MEDIA_PROCESS_TIMEOUT_MS = 3600000
const QUESTION_MAX_LENGTH = 2000
const QUESTION_ANSWER_MAX_LENGTH = 12000
const QUESTION_HISTORY_MAX_TURNS = 20
const QUESTION_HISTORY_MAX_CHARS = 24000
const SEARCH_MAX_QUERY_LENGTH = 100
const SEARCH_MAX_TERMS = 8
const SEARCH_MAX_RESULTS = 50
const SEARCH_SNIPPET_CONTEXT = 30
const SEARCH_TITLE_RANGE_LIMIT = 20
const SEARCH_MATCH_LIMITS = { subtitle: 3, summary: 2 }
const SEARCH_CACHE_MAX_CHARS = 8 * 1024 * 1024
const CHANNEL_NAME_MAX_LENGTH = 200
const CHANNEL_URL_MAX_LENGTH = 2048
const CHANNELS_MAX = 500
const CHANNEL_MAX_FUTURE_MS = 5 * 60 * 1000
const CHANNEL_CLOUD_TIMEOUT_MS = 15000
const CHANNEL_FEED_TTL_MS = 10 * 60 * 1000
const CHANNEL_FEED_COOLDOWN_MS = 5 * 60 * 1000
const CHANNEL_FEED_TIMEOUT_MS = 10_000
const CHANNEL_AVATAR_RETRY_MS = 10 * 60 * 1000
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = new Set(['youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com'])
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')
const MIME_BY_EXTENSION = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mkv', 'video/x-matroska'],
  ['.mov', 'video/quicktime'],
  ['.3gp', 'video/3gpp'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.txt', 'text/plain; charset=utf-8'],
])
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])
// Subtitles + summaries for long videos can reach tens of MB, so they travel in
// the request body rather than the x-media header (Node/proxies cap headers near 16 KB).
const MAX_RECOGNITION_UPLOAD_BYTES = 64 * 1024 * 1024
let atomicWriteSequence = 0

class AppError extends Error {
  constructor(code, detail = null, status = 400) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'AppError'
    this.code = code
    this.detail = detail
    this.status = status
  }
}

function isYouTubeHost(hostname) {
  return YOUTUBE_HOSTS.has(hostname)
    || hostname.endsWith('.youtube.com')
    || hostname.endsWith('.youtube-nocookie.com')
}

function parseVideoUrl(input) {
  if (typeof input !== 'string') throw new AppError('invalid_url')
  let text = input.trim().replace(/^<+|>+$/g, '')
  if (text.length === 0) throw new AppError('invalid_url')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (/^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com|bilibili\.com)\//i.test(text)) {
      text = `https://${text}`
    }
  }
  let url
  try {
    url = new URL(text)
  } catch {
    throw new AppError('invalid_url')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AppError('invalid_url')
  return url
}

export function parseYouTubeVideoId(input) {
  return youtubeId(parseVideoUrl(input))
}

function youtubeId(url) {
  const host = url.hostname.toLowerCase()
  if (!isYouTubeHost(host)) throw new AppError('invalid_url')
  const parts = url.pathname.split('/').filter(Boolean)
  let id = null
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = parts[0] ?? null
  } else if (parts[0] === 'watch') {
    id = url.searchParams.get('v')
  } else if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v') {
    id = parts[1] ?? null
  }
  if (typeof id !== 'string' || !VIDEO_ID.test(id)) throw new AppError('invalid_url')
  return id
}

function parseVideo(input) {
  const url = parseVideoUrl(input)
  if (['www.bilibili.com', 'm.bilibili.com', 'bilibili.com'].includes(url.hostname)) {
    const match = /^\/video\/(BV[A-Za-z0-9]{10}|av[1-9]\d{0,18})\/?$/.exec(url.pathname)
    const page = url.searchParams.get('p') ?? '1'
    if (!match || !/^[1-9]\d{0,5}$/.test(page)) throw new AppError('invalid_url')
    const id = match[1]
    return {
      videoId: `bilibili-${id}${page === '1' ? '' : `-p${page}`}`,
      url: `https://www.bilibili.com/video/${id}${page === '1' ? '' : `?p=${page}`}`,
      platform: 'Bilibili',
    }
  }
  const videoId = youtubeId(url)
  return { videoId, url: canonicalVideoUrl(videoId), platform: 'YouTube' }
}

function parseFavoriteChannelUrl(input) {
  const originalUrl = typeof input === 'string' ? input.trim() : ''
  if (originalUrl.length === 0) throw new AppError('channel_url_required')
  if (originalUrl.length > CHANNEL_URL_MAX_LENGTH) throw new AppError('channel_invalid_url')
  let url
  try { url = new URL(originalUrl) } catch { throw new AppError('channel_invalid_url') }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new AppError('channel_invalid_url')
  }
  const decode = segment => {
    try {
      const value = decodeURIComponent(segment)
      return value.length > 0 && !/[\s/\\?#]/.test(value) ? value : ''
    } catch {
      return ''
    }
  }
  const host = url.hostname.toLowerCase()
  const segments = url.pathname.split('/').filter(Boolean)
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
    if (segments.length === 1 && segments[0].startsWith('@')) {
      const handle = decode(segments[0].slice(1))
      if (handle) return { platform: 'youtube', url: originalUrl, key: `youtube:handle:${handle.toLowerCase()}` }
    }
    if (segments.length === 2 && ['channel', 'c', 'user'].includes(segments[0])) {
      const name = decode(segments[1])
      if (name) {
        const kind = segments[0]
        return { platform: 'youtube', url: originalUrl, key: `youtube:${kind}:${kind === 'channel' ? name : name.toLowerCase()}` }
      }
    }
    throw new AppError('channel_unsupported')
  }
  if (host === 'space.bilibili.com' && segments.length === 1 && /^[1-9]\d{0,19}$/.test(segments[0])) {
    return { platform: 'bilibili', url: originalUrl, key: `bilibili:${segments[0]}` }
  }
  throw new AppError('channel_unsupported')
}

function validateChannelRecord(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('channel_invalid')
  if (typeof input.name !== 'string' || input.name.trim().length === 0) throw new AppError('channel_name_required')
  if (input.name.length > CHANNEL_NAME_MAX_LENGTH) throw new AppError('channel_name_too_long')
  const parsed = parseFavoriteChannelUrl(input.url)
  if (input.platform !== parsed.platform || input.key !== parsed.key) throw new AppError('channel_invalid')
  if (!Number.isSafeInteger(input.createdAt) || input.createdAt < 0
    || input.createdAt > Date.now() + CHANNEL_MAX_FUTURE_MS) throw new AppError('channel_invalid')
  const record = {
    key: parsed.key,
    name: input.name.trim(),
    url: parsed.url,
    platform: parsed.platform,
    createdAt: input.createdAt,
  }
  // A missing avatar means "not looked up yet"; `null` means the platform has none.
  if (input.avatar !== undefined) {
    if (input.avatar !== null && (typeof input.avatar !== 'string'
      || input.avatar.length > CHANNEL_URL_MAX_LENGTH || !isAllowedThumbnailUrl(input.avatar))) {
      throw new AppError('channel_invalid')
    }
    record.avatar = input.avatar
  }
  return record
}

function canonicalVideoUrl(id) {
  return `https://www.youtube.com/watch?v=${id}`
}

function clampNumber(value, fallback, minimum, maximum) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.trunc(number)))
}

function resolveExecutable(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  const trimmed = value.trim()
  return trimmed.includes('/') || trimmed.includes('\\') ? path.resolve(trimmed) : trimmed
}

function normalizeArgs(override, environmentValue) {
  if (Array.isArray(override)) return override.filter(argument => typeof argument === 'string')
  if (typeof environmentValue === 'string' && environmentValue.trim() !== '') {
    try {
      const parsed = JSON.parse(environmentValue)
      if (Array.isArray(parsed)) return parsed.filter(argument => typeof argument === 'string')
    } catch {
      // An invalid optional value should not prevent the service from starting.
    }
  }
  return []
}

function resolveOptions(overrides = {}) {
  const env = process.env
  const rawPort = overrides.port ?? env.PORT ?? 3000
  const port = Number.isInteger(Number(rawPort)) && Number(rawPort) >= 0 && Number(rawPort) <= 65535
    ? Number(rawPort)
    : 3000
  const ttsProvider = overrides.ttsProvider ?? env.TTS_PROVIDER ?? 'openai'
  return {
    dataDir: path.resolve(overrides.dataDir ?? env.DATA_DIR ?? './data'),
    host: overrides.host ?? env.HOST ?? '0.0.0.0',
    port,
    ytDlpPath: resolveExecutable(overrides.ytDlpPath ?? env.YTDLP_PATH ?? 'yt-dlp') || 'yt-dlp',
    ffmpegPath: resolveExecutable(overrides.ffmpegPath ?? env.FFMPEG_PATH ?? 'ffmpeg') || 'ffmpeg',
    ytDlpArgs: normalizeArgs(overrides.ytDlpArgs, env.YTDLP_ARGS),
    downloadRetries: clampNumber(overrides.downloadRetries ?? env.DOWNLOAD_RETRIES, 3, 0, 10),
    maxConcurrent: clampNumber(overrides.maxConcurrent ?? env.MAX_CONCURRENT, 2, 1, 4),
    metadataTimeoutMs: clampNumber(overrides.metadataTimeoutMs ?? env.METADATA_TIMEOUT_MS, 60_000, 1_000, 600_000),
    basicAuthUser: overrides.basicAuthUser ?? env.BASIC_AUTH_USER ?? 'admin',
    basicAuthPassword: overrides.basicAuthPassword ?? env.BASIC_AUTH_PASSWORD ?? '',
    cloudUrl: overrides.cloudUrl ?? env.CLOUD_URL ?? '',
    uploadToken: overrides.uploadToken ?? env.UPLOAD_TOKEN ?? '',
    downloadAutoSync: overrides.downloadAutoSync === true,
    httpProxy: overrides.httpProxy ?? env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy ?? '',
    // Test seams for the channel feed; production uses the module's own fetchers.
    feedFetchText: overrides.feedFetchText ?? null,
    feedFetchResource: overrides.feedFetchResource ?? null,
    asrType: resolveAsrType(overrides.asrType ?? env.ASR_TYPE),
    asrBaseUrl: overrides.asrBaseUrl ?? env.ASR_BASE_URL ?? DEFAULT_OPENAI_BASE_URL,
    asrApiKey: overrides.asrApiKey ?? env.ASR_API_KEY ?? '',
    asrModel: overrides.asrModel ?? env.ASR_MODEL ?? 'whisper-1',
    asrResponseFormat: overrides.asrResponseFormat ?? env.ASR_RESPONSE_FORMAT ?? '',
    asrPrompt: overrides.asrPrompt ?? env.ASR_PROMPT ?? '',
    chatBaseUrl: overrides.chatBaseUrl ?? env.CHAT_BASE_URL ?? DEFAULT_OPENAI_BASE_URL,
    chatApiKey: overrides.chatApiKey ?? env.CHAT_API_KEY ?? '',
    chatModel: overrides.chatModel ?? env.CHAT_MODEL ?? 'gpt-4o-mini',
    chatSystemPrompt: overrides.chatSystemPrompt ?? env.CHAT_SYSTEM_PROMPT ?? DEFAULT_CHAT_SYSTEM_PROMPT,
    chatChapterSystemPrompt: overrides.chatChapterSystemPrompt ?? env.CHAT_CHAPTER_SYSTEM_PROMPT ?? DEFAULT_CHAT_CHAPTER_SYSTEM_PROMPT,
    chatMindmapSystemPrompt: overrides.chatMindmapSystemPrompt ?? env.CHAT_MINDMAP_SYSTEM_PROMPT ?? DEFAULT_CHAT_MINDMAP_SYSTEM_PROMPT,
    chatQuestionSystemPrompt: overrides.chatQuestionSystemPrompt ?? env.CHAT_QUESTION_SYSTEM_PROMPT ?? DEFAULT_CHAT_QUESTION_SYSTEM_PROMPT,
    chatUserPrompt: overrides.chatUserPrompt ?? env.CHAT_USER_PROMPT ?? DEFAULT_CHAT_USER_PROMPT,
    // Translation falls back to the chat model per field; speech synthesis must be configured explicitly.
    translateBaseUrl: overrides.translateBaseUrl ?? env.TRANSLATE_BASE_URL ?? '',
    translateApiKey: overrides.translateApiKey ?? env.TRANSLATE_API_KEY ?? '',
    translateModel: overrides.translateModel ?? env.TRANSLATE_MODEL ?? '',
    translateSystemPrompt: overrides.translateSystemPrompt ?? env.TRANSLATE_SYSTEM_PROMPT ?? DEFAULT_TRANSLATE_SYSTEM_PROMPT,
    ttsProvider,
    ttsBaseUrl: overrides.ttsBaseUrl ?? env.TTS_BASE_URL ?? '',
    ttsApiKey: overrides.ttsApiKey ?? env.TTS_API_KEY ?? '',
    ttsModel: overrides.ttsModel ?? env.TTS_MODEL ?? '',
    ttsVoice: overrides.ttsVoice ?? env.TTS_VOICE ?? '',
    ttsStylePrompt: overrides.ttsStylePrompt ?? env.TTS_STYLE_PROMPT ?? DEFAULT_MIMO_STYLE_PROMPT,
    logger: overrides.logger ?? console,
  }
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function cleanDetail(value) {
  const text = String(value ?? '').replace(/\u001b\[[0-9;]*m/g, '').trim()
  if (text.length === 0) return null
  const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0)
  return lines.slice(-6).join('\n').slice(-1500)
}

function openAIEndpoint(baseUrl, pathname, configCode) {
  try {
    if (typeof baseUrl !== 'string' || baseUrl.trim() === '') throw new Error('missing base URL')
    const endpoint = new URL(baseUrl)
    if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') throw new Error('unsupported protocol')
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}${pathname}`
    endpoint.search = ''
    endpoint.hash = ''
    return endpoint
  } catch {
    throw new AppError(configCode)
  }
}

async function providerError(response, code) {
  const raw = (await response.text()).slice(0, 6000)
  let detail = raw
  try {
    const body = JSON.parse(raw)
    detail = body?.error?.message ?? body?.message ?? raw
  } catch {
    // Compatible providers do not always return JSON errors.
  }
  return new AppError(code, cleanDetail(detail) || `provider returned HTTP ${response.status}`, 502)
}

function decodePrompt(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\r/g, '\n')
}

function renderUserPrompt(template, values) {
  return decodePrompt(template).replace(/\{\{(title|transcript)\}\}/g, (match, key) => values[key])
}

// A short silent WAV used by the settings page to check the ASR provider without ffmpeg.
function silentWavBuffer(seconds = 0.3) {
  const sampleRate = 8000
  const samples = Math.max(1, Math.round(sampleRate * seconds))
  const dataSize = samples * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  return buffer
}

function asrResponseFormat(type, model, configured) {
  const format = typeof configured === 'string' ? configured.trim() : ''
  if (format) return format
  // Diarization models answer with json; OpenAI's gpt-4o-transcribe family only supports json.
  if (type === ASR_DIARIZE_TYPE || model.startsWith('gpt-4o')) return 'json'
  return 'verbose_json'
}

function resolveAsrType(value) {
  const type = typeof value === 'string' ? value.trim() : ''
  return ASR_TYPES.includes(type) ? type : DEFAULT_ASR_TYPE
}

// Seconds with at most two decimals, matching the ASR services' own output ("0", "3.52", "0.06").
function formatTimestamp(seconds) {
  return String(Number(Math.max(0, seconds).toFixed(2)))
}

// Every ASR family is rendered as "[start - end]: text" so the transcript
// handed to the chat model does not depend on the provider's own text layout.
function transcriptLine(segment) {
  const text = typeof segment?.text === 'string' ? segment.text.trim() : ''
  if (!Number.isFinite(segment?.start) || !Number.isFinite(segment?.end)) return text
  return `[${formatTimestamp(segment.start)} - ${formatTimestamp(segment.end)}]: ${text}`
}

function buildTranscriptText(segments, fallback) {
  return segments.length > 0 ? segments.map(transcriptLine).join('\n') : fallback
}

// Diarization models prefix each line with a speaker label such as "[S01]";
// the label stays in the transcript but must not be translated or spoken.
function stripSpeakerLabel(text) {
  return String(text ?? '').replace(/^\s*\[(?:S|SPEAKER_?|说话人)\s*\d+\]\s*/i, '').trim()
}

function modelOptionKey(model, field) {
  return `${model}${field[0].toUpperCase()}${field.slice(1)}`
}

function normalizeStoredSettings(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('settings_corrupt', null, 500)
  }
  const models = parsed.models
  if (!models || typeof models !== 'object' || Array.isArray(models)) {
    throw new AppError('settings_corrupt', null, 500)
  }
  const stored = {}
  for (const [model, fields] of Object.entries(MODEL_SETTING_FIELDS)) {
    const source = models[model]
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    const values = {}
    for (const field of fields) {
      if (typeof source[field] === 'string') values[field] = source[field]
    }
    if (Object.keys(values).length > 0) stored[model] = values
  }
  const download = {}
  if (parsed.download !== undefined) {
    if (!parsed.download || typeof parsed.download !== 'object' || Array.isArray(parsed.download)) {
      throw new AppError('settings_corrupt', null, 500)
    }
    if (typeof parsed.download.autoSync === 'boolean') download.autoSync = parsed.download.autoSync
    for (const [field, [minimum, maximum]] of Object.entries(DOWNLOAD_SETTING_LIMITS)) {
      const value = parsed.download[field]
      if (Number.isInteger(value) && value >= minimum && value <= maximum) download[field] = value
    }
    if (typeof parsed.download.ytDlpArgs === 'string') download.ytDlpArgs = parsed.download.ytDlpArgs
  }
  return { models: stored, download }
}

function validateBaseUrl(value, label) {
  let parsed = null
  try {
    parsed = new URL(value)
  } catch {
    parsed = null
  }
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    throw new AppError('bad_request', `${label} 必须是 http 或 https 地址`)
  }
}

// Merges a settings patch into the stored overrides. Blank keys keep the saved
// secret; blank URLs, models, voices, and formats fall back to the environment.
function mergeStoredSettings(current, modelsInput, environmentTtsProvider) {
  if (!modelsInput || typeof modelsInput !== 'object' || Array.isArray(modelsInput)) {
    throw new AppError('bad_request', 'settings.models must be an object')
  }
  for (const model of Object.keys(modelsInput)) {
    if (!Object.hasOwn(MODEL_SETTING_FIELDS, model)) throw new AppError('bad_request', `unknown model ${model}`)
  }
  const next = {}
  for (const [model, fields] of Object.entries(MODEL_SETTING_FIELDS)) {
    const merged = { ...(current[model] || {}) }
    const input = modelsInput[model]
    if (input !== undefined) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AppError('bad_request', `settings.models.${model} must be an object`)
      }
      for (const field of fields) {
        if (!Object.hasOwn(input, field)) continue
        const raw = input[field]
        if (typeof raw !== 'string') {
          throw new AppError('bad_request', `settings.models.${model}.${field} must be a string`)
        }
        const value = raw.trim()
        if (value.length > MODEL_SETTING_LIMITS[field]) {
          throw new AppError('bad_request', `settings.models.${model}.${field} is too long`)
        }
        const label = `settings.models.${model}.${field}`
        if (field === 'apiKey') {
          if (value !== '') merged.apiKey = value
          continue
        }
        if (field === 'baseUrl') {
          if (value === '') delete merged.baseUrl
          else {
            validateBaseUrl(value, label)
            merged.baseUrl = value
          }
          continue
        }
        if (field === 'userPrompt') {
          if (value === '') delete merged.userPrompt
          else if (!value.includes('{{transcript}}')) {
            throw new AppError('bad_request', 'CHAT_USER_PROMPT 必须包含 {{transcript}} 占位符')
          } else {
            merged.userPrompt = value
          }
          continue
        }
        if (field === 'provider' && value !== '' && !TTS_PROVIDERS.has(value)) {
          throw new AppError('bad_request', `${label} 必须是 mimo 或 openai`)
        }
        if (field === 'type' && value !== '' && !ASR_TYPES.includes(value)) {
          throw new AppError('bad_request', `${label} 必须是 ${ASR_TYPES.join(' 或 ')}`)
        }
        if (PROMPT_FIELDS.has(field)) {
          merged[field] = value
          continue
        }
        if (value === '') delete merged[field]
        else merged[field] = value
      }
      if (model === 'tts' && Object.hasOwn(input, 'provider')) {
        const previousProvider = current.tts?.provider ?? environmentTtsProvider
        const nextProvider = input.provider.trim() || environmentTtsProvider
        const replacesKey = typeof input.apiKey === 'string' && input.apiKey.trim() !== ''
        // Never carry an old service's key into a newly selected service.
        if (nextProvider !== previousProvider && !replacesKey) delete merged.apiKey
      }
    }
    if (Object.keys(merged).length > 0) next[model] = merged
  }
  return next
}

function mergeStoredDownloadSettings(current, input) {
  if (input === undefined) return { ...current }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('bad_request', 'settings.download must be an object')
  }
  for (const field of Object.keys(input)) {
    if (!DOWNLOAD_SETTING_FIELDS.includes(field)) throw new AppError('bad_request', `unknown download setting ${field}`)
  }
  const next = { ...current }
  if (Object.hasOwn(input, 'autoSync')) {
    if (typeof input.autoSync !== 'boolean') {
      throw new AppError('bad_request', 'settings.download.autoSync must be a boolean')
    }
    next.autoSync = input.autoSync
  }
  for (const [field, [minimum, maximum]] of Object.entries(DOWNLOAD_SETTING_LIMITS)) {
    if (!Object.hasOwn(input, field)) continue
    const value = input[field]
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new AppError('bad_request', `settings.download.${field} must be an integer from ${minimum} to ${maximum}`)
    }
    next[field] = value
  }
  if (Object.hasOwn(input, 'ytDlpArgs')) {
    if (typeof input.ytDlpArgs !== 'string' || input.ytDlpArgs.length > DOWNLOAD_YTDLP_ARGS_LIMIT) {
      throw new AppError('bad_request', `settings.download.ytDlpArgs must be a string of at most ${DOWNLOAD_YTDLP_ARGS_LIMIT} characters`)
    }
    const value = input.ytDlpArgs.trim()
    if (value === '') {
      delete next.ytDlpArgs
    } else {
      let args = null
      try {
        const parsed = JSON.parse(value)
        if (Array.isArray(parsed) && parsed.every(argument => typeof argument === 'string')) args = parsed
      } catch {
        // The localized form validation shows the same JSON syntax requirement.
      }
      if (args === null) throw new AppError('bad_request', 'settings.download.ytDlpArgs must be a JSON string array')
      next.ytDlpArgs = value
    }
  }
  return next
}

// Applies unsaved form values for a connectivity test without storing them.
function applyModelOverrides(config, model, values) {
  if (values === undefined) return
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new AppError('bad_request', 'settings values must be an object')
  }
  for (const field of MODEL_SETTING_FIELDS[model]) {
    if (!Object.hasOwn(values, field)) continue
    const raw = values[field]
    if (typeof raw !== 'string') throw new AppError('bad_request', `settings values.${field} must be a string`)
    const value = raw.trim()
    if (value.length > MODEL_SETTING_LIMITS[field]) {
      throw new AppError('bad_request', `settings values.${field} is too long`)
    }
    if (field === 'apiKey') {
      if (value !== '') config[modelOptionKey(model, field)] = value
      continue
    }
    if (value === '' && !PROMPT_FIELDS.has(field)) continue
    if (field === 'baseUrl') validateBaseUrl(value, `settings values.${field}`)
    if (field === 'provider' && !TTS_PROVIDERS.has(value)) {
      throw new AppError('bad_request', 'settings values.provider must be mimo or openai')
    }
    if (field === 'type' && !ASR_TYPES.includes(value)) {
      throw new AppError('bad_request', `settings values.type must be one of ${ASR_TYPES.join(', ')}`)
    }
    if (field === 'userPrompt' && !value.includes('{{transcript}}')) {
      throw new AppError('bad_request', 'CHAT_USER_PROMPT 必须包含 {{transcript}} 占位符')
    }
    config[modelOptionKey(model, field)] = value
  }
}

function normalizeSearchText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function parseSearchQuery(rawQuery) {
  const query = normalizeSearchText(rawQuery)
  if (query.length === 0 || query.length > SEARCH_MAX_QUERY_LENGTH) throw new AppError('invalid_query')
  const terms = [...new Set(query.toLowerCase().split(' '))]
  if (terms.length > SEARCH_MAX_TERMS) throw new AppError('invalid_query')
  return { query, terms }
}

// A term matches when its characters appear in order, ignoring case and the
// whitespace between them, so "GPU T4" and "GPUT4" both find "GPU  T4".
function searchTermPattern(term) {
  const source = Array.from(term, character => character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')
  return new RegExp(source, 'gi')
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

function mergeRanges(ranges) {
  const merged = []
  for (const range of [...ranges].sort((left, right) => left[0] - right[0] || left[1] - right[1])) {
    const last = merged[merged.length - 1]
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
    else merged.push([range[0], range[1]])
  }
  return merged
}

function scanText(text, patterns) {
  const occurrences = []
  const hits = patterns.map(() => false)
  patterns.forEach((pattern, index) => {
    for (const match of text.matchAll(pattern)) {
      hits[index] = true
      occurrences.push({ start: match.index, end: match.index + match[0].length })
    }
  })
  occurrences.sort((left, right) => left.start - right.start || left.end - right.end)
  return { occurrences, hits }
}

function selectSnippets(text, occurrences, limit, context) {
  const snippets = []
  let cursor = 0
  for (const occurrence of occurrences) {
    if (snippets.length >= limit) break
    let from = Math.max(0, occurrence.start - context)
    // Windows never overlap, so nearby occurrences share one snippet.
    if (from < cursor) continue
    let to = Math.min(text.length, occurrence.end + context)
    if (from > 0 && isLowSurrogate(text.charCodeAt(from))) from += 1
    if (to < text.length && isHighSurrogate(text.charCodeAt(to - 1))) to -= 1
    cursor = to
    const prefix = from > 0 ? '…' : ''
    const inside = occurrences.filter(candidate => candidate.start >= from && candidate.end <= to)
    snippets.push({
      text: `${prefix}${text.slice(from, to)}${to < text.length ? '…' : ''}`,
      ranges: mergeRanges(inside.map(candidate => [
        candidate.start - from + prefix.length,
        candidate.end - from + prefix.length,
      ])),
      occurrences: inside.length,
      offset: occurrence.start,
    })
  }
  return snippets
}

function buildTranscript(subtitles) {
  const segments = []
  let text = ''
  for (const segment of subtitles) {
    const value = normalizeSearchText(segment?.text)
    if (value === '') continue
    if (text !== '') text += ' '
    const from = text.length
    text += value
    segments.push({
      from,
      to: text.length,
      start: Number.isFinite(segment?.start) ? Math.max(0, segment.start) : null,
      end: Number.isFinite(segment?.end) ? Math.max(0, segment.end) : null,
    })
  }
  return { text, segments }
}

function findSegment(segments, offset) {
  let found = null
  for (const segment of segments) {
    if (segment.from > offset) break
    found = segment
  }
  return found
}

function toErrorPayload(error) {
  if (error instanceof AppError) return { code: error.code, detail: error.detail ?? null }
  return {
    code: 'internal_error',
    detail: cleanDetail(error instanceof Error ? error.message : String(error)),
  }
}

async function mapWithConcurrency(items, limit, worker) {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      await worker(items[index], index)
    }
  })
  await Promise.all(runners)
}

async function storeTemporaryFile(source, target) {
  try {
    renameSync(source, target)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    // The job's finally block removes the source after a cross-device copy.
    await copyFile(source, target)
  }
}

function resolveInside(root, relative) {
  const base = path.resolve(root)
  const absolute = path.resolve(base, relative)
  if (absolute !== base && !absolute.startsWith(base + path.sep)) {
    throw new AppError('internal_error', 'resolved path leaves the data directory', 500)
  }
  return absolute
}

function executableWorks(command, args) {
  if (!command) return false
  try {
    const result = spawnSync(command, args, { stdio: 'ignore', timeout: 15_000, windowsHide: true })
    return result.status === 0
  } catch {
    return false
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded) return
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(data)
}

function safeEqual(left, right) {
  const leftHash = createHash('sha256').update(left).digest()
  const rightHash = createHash('sha256').update(right).digest()
  return timingSafeEqual(leftHash, rightHash)
}

/**
 * Create the HTTP handler and its owned download/file resources.
 * @param {object} [overrides] - configuration overrides (used by tests and deployment).
 */
export function createApp(overrides = {}) {
  const options = resolveOptions(overrides)
  const logger = options.logger
  const activeChildren = new Set()
  const jobs = new Map()
  const receiving = new Set()
  const activeSummaryControllers = new Map()
  const activeConversionControllers = new Map()
  const activeDubControllers = new Map()
  const activeQuestionControllers = new Set()
  const searchCache = new Map()
  let searchCacheChars = 0
  const channelFeedCache = new Map()
  const channelFeedRequests = new Map()
  const channelIdCache = new Map()
  const channelDirectCooldown = new Map()
  const channelAvatarAttempts = new Map()
  let channelAvatarBackfill = null
  let settingsCache = null
  const queue = []
  let activeCount = 0
  let jobSequence = 0
  let channelWriteSequence = 0
  let disposed = false
  let dirsCache = null
  let ytDlpCache = null
  let ffmpegChecked = false
  let ffmpegCache = null

  function logWarning(message) {
    logger.warn?.(`[youtube-library] ${message}`)
  }

  function dirsOf() {
    if (dirsCache) return dirsCache
    const root = options.dataDir
    const dirs = {
      root,
      videos: path.join(root, 'videos'),
      thumbnails: path.join(root, 'thumbnails'),
      summaries: path.join(root, 'summaries'),
      subtitles: path.join(root, 'subtitles'),
      tmp: path.join(root, 'tmp'),
    }
    for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })
    dirsCache = dirs
    return dirs
  }

  // Anything left in tmp belongs to a previous process and can be discarded.
  const initialDirs = dirsOf()
  try {
    for (const entry of readdirSync(initialDirs.tmp)) {
      rmSync(path.join(initialDirs.tmp, entry), { recursive: true, force: true })
    }
  } catch (error) {
    logWarning(`could not clear the temporary directory: ${error instanceof Error ? error.message : String(error)}`)
  }

  function libraryPath() {
    return path.join(dirsOf().root, 'library.json')
  }

  function readLibrary() {
    const file = libraryPath()
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return []
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new AppError('library_corrupt', null, 500)
    }
    const list = Array.isArray(parsed) ? parsed : parsed && parsed.videos
    if (!Array.isArray(list)) throw new AppError('library_corrupt', null, 500)
    return list.filter(record => record && typeof record === 'object'
      && typeof record.id === 'string'
      && typeof record.title === 'string'
      && typeof record.filename === 'string'
      && typeof record.createdAt === 'string')
  }

  function writeLibrary(videos) {
    const file = libraryPath()
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify({ version: 1, videos }, null, 2), 'utf8')
    renameSync(temporary, file)
  }

  function channelsPath() {
    return path.join(dirsOf().root, 'channels.json')
  }

  function readChannels() {
    const file = channelsPath()
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return []
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new AppError('channels_corrupt', null, 500)
    }
    const list = Array.isArray(parsed) ? parsed : parsed && parsed.channels
    if (!Array.isArray(list)) throw new AppError('channels_corrupt', null, 500)
    const channels = []
    for (const record of list) {
      try { channels.push(validateChannelRecord(record)) } catch { /* Skip invalid records without trusting them. */ }
    }
    channels.sort((left, right) => right.createdAt - left.createdAt)
    const seen = new Set()
    return channels.filter(channel => {
      if (seen.has(channel.key)) return false
      seen.add(channel.key)
      return true
    })
  }

  function writeChannels(channels) {
    const file = channelsPath()
    channelWriteSequence += 1
    const temporary = `${file}.${process.pid}.${channelWriteSequence}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, channels }, null, 2), 'utf8')
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  function settingsPath() {
    return path.join(dirsOf().root, 'settings.json')
  }

  function readStoredSettings() {
    if (settingsCache !== null) return settingsCache
    const file = settingsPath()
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        settingsCache = { models: {}, download: {} }
        return settingsCache
      }
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new AppError('settings_corrupt', null, 500)
    }
    settingsCache = normalizeStoredSettings(parsed)
    return settingsCache
  }

  function writeStoredSettings(settings) {
    const file = settingsPath()
    const temporary = `${file}.${process.pid}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, ...settings }, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
    settingsCache = settings
  }

  // Stored settings override environment variables field by field.
  function effectiveOptions() {
    const config = { ...options }
    const stored = readStoredSettings()
    for (const [model, values] of Object.entries(stored.models)) {
      applyModelOverrides(config, model, values)
    }
    if (stored.models.tts?.provider && stored.models.tts.provider !== options.ttsProvider && !stored.models.tts.apiKey) {
      config.ttsApiKey = ''
    }
    if (typeof stored.download.autoSync === 'boolean') config.downloadAutoSync = stored.download.autoSync
    if (Number.isInteger(stored.download.retries)) config.downloadRetries = stored.download.retries
    if (Number.isInteger(stored.download.maxConcurrent)) config.maxConcurrent = stored.download.maxConcurrent
    if (Number.isInteger(stored.download.metadataTimeoutMs)) config.metadataTimeoutMs = stored.download.metadataTimeoutMs
    if (typeof stored.download.ytDlpArgs === 'string') config.ytDlpArgs = normalizeArgs(undefined, stored.download.ytDlpArgs)
    return config
  }

  function settingsSnapshot() {
    const config = effectiveOptions()
    const stored = readStoredSettings()
    const models = {}
    for (const [model, fields] of Object.entries(MODEL_SETTING_FIELDS)) {
      const values = {}
      for (const field of fields) {
        const raw = config[modelOptionKey(model, field)]
        values[field] = field === 'apiKey' ? '' : (typeof raw === 'string' ? raw : '')
        if (model === 'tts' && field === 'voice' && values[field] === '') {
          values[field] = config.ttsProvider === 'mimo' ? 'Chloe' : 'alloy'
        }
      }
      const key = config[modelOptionKey(model, 'apiKey')]
      models[model] = {
        values,
        apiKeySet: typeof key === 'string' && key.trim() !== '',
        apiKeyStored: Boolean(stored.models[model]?.apiKey),
        overridden: Object.keys(stored.models[model] || {}),
      }
    }
    return {
      models,
      download: {
        autoSync: config.downloadAutoSync === true,
        retries: config.downloadRetries,
        maxConcurrent: config.maxConcurrent,
        metadataTimeoutMs: config.metadataTimeoutMs,
        ytDlpArgs: JSON.stringify(config.ytDlpArgs),
        overridden: Object.keys(stored.download).length > 0,
        cloudConfigured: Boolean(options.cloudUrl && options.uploadToken),
      },
    }
  }

  function addChannelLocal(input) {
    const channel = validateChannelRecord(input)
    const channels = readChannels()
    const existing = channels.find(candidate => candidate.key === channel.key)
    if (existing) return { channel: existing, existing: true }
    if (channels.length >= CHANNELS_MAX) throw new AppError('channel_limit', null, 409)
    const next = [...channels, channel].sort((left, right) => right.createdAt - left.createdAt)
    writeChannels(next)
    return { channel, existing: false }
  }

  function removeChannelLocal(key) {
    if (typeof key !== 'string' || key.length === 0 || key.length > CHANNEL_URL_MAX_LENGTH) {
      throw new AppError('not_found', null, 404)
    }
    const channels = readChannels()
    const channel = channels.find(candidate => candidate.key === key)
    if (!channel) throw new AppError('not_found', null, 404)
    writeChannels(channels.filter(candidate => candidate.key !== key))
    return channel
  }

  function summaryPath(id) {
    return resolveInside(dirsOf().root, `summaries/${id}.json`)
  }

  function chineseSubtitlePath(id) {
    return resolveInside(dirsOf().root, `subtitles/${id}.zh-CN.srt`)
  }

  function srtTimestamp(seconds) {
    const total = Math.max(0, Math.round(seconds * 1000))
    const hours = Math.floor(total / 3600000)
    const minutes = Math.floor((total % 3600000) / 60000)
    const secs = Math.floor((total % 60000) / 1000)
    const milliseconds = total % 1000
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(milliseconds).padStart(3, '0')}`
  }

  function saveChineseDubSubtitles(id, sourceId, segments, translated, config, createdFiles) {
    const subtitles = segments.map((segment, index) => ({
      start: Number.isFinite(segment?.start) ? Math.max(0, segment.start) : null,
      end: Number.isFinite(segment?.end) ? Math.max(0, segment.end) : null,
      text: typeof translated[index] === 'string' ? translated[index].trim() : '',
    })).filter(segment => segment.text)
    const saved = {
      version: 1,
      id,
      sourceId,
      language: 'zh-CN',
      subtitles,
      summary: '',
      updatedAt: new Date().toISOString(),
      asrModel: config.asrModel,
      chatModel: config.chatModel,
      translateModel: config.translateModel || config.chatModel,
    }
    let previousEnd = 0
    const blocks = subtitles.map((segment, index) => {
      const start = segment.start ?? previousEnd
      const end = segment.end !== null && segment.end > start ? segment.end : start + 2
      previousEnd = end
      return `${index + 1}\n${srtTimestamp(start)} --> ${srtTimestamp(end)}\n${segment.text}\n`
    })
    const files = [
      [summaryPath(id), `${JSON.stringify(saved, null, 2)}\n`],
      [chineseSubtitlePath(id), `${blocks.join('\n')}`],
    ]
    for (const [file, content] of files) {
      const temporary = `${file}.${process.pid}.tmp`
      try {
        writeFileSync(temporary, content, 'utf8')
        renameSync(temporary, file)
        createdFiles.push(file)
      } finally {
        rmSync(temporary, { force: true })
      }
    }
  }

  function readSavedSummary(id) {
    const file = summaryPath(id)
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw error
    }
    let saved
    try {
      saved = JSON.parse(raw)
    } catch {
      throw new AppError('summary_corrupt', null, 500)
    }
    if (!saved || typeof saved !== 'object' || saved.id !== id || typeof saved.summary !== 'string') {
      throw new AppError('summary_corrupt', null, 500)
    }
    const subtitles = Array.isArray(saved.subtitles)
      ? saved.subtitles.map(segment => ({
          start: Number.isFinite(segment?.start) ? Math.max(0, segment.start) : null,
          end: Number.isFinite(segment?.end) ? Math.max(0, segment.end) : null,
          text: typeof segment?.text === 'string' ? segment.text : '',
        })).filter(segment => segment.text.trim())
      : []
    return {
      id,
      subtitles,
      summary: saved.summary,
      chapterSummary: typeof saved.chapterSummary === 'string' ? saved.chapterSummary : '',
      mindmap: typeof saved.mindmap === 'string' ? saved.mindmap : '',
      updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
      asrModel: typeof saved.asrModel === 'string' ? saved.asrModel : null,
      chatModel: typeof saved.chatModel === 'string' ? saved.chatModel : null,
    }
  }

  function saveRecognitionResult(id, transcript, summary, chapterSummary, mindmap, config = effectiveOptions()) {
    const file = summaryPath(id)
    const temporary = `${file}.${process.pid}.tmp`
    const saved = {
      version: 1,
      id,
      subtitles: transcript.segments.length > 0
        ? transcript.segments
        : [{ start: null, end: null, text: transcript.text }],
      summary,
      chapterSummary,
      mindmap,
      updatedAt: new Date().toISOString(),
      asrModel: config.asrModel,
      chatModel: config.chatModel,
    }
    writeFileSync(temporary, JSON.stringify(saved, null, 2), 'utf8')
    renameSync(temporary, file)
    return saved
  }

  function writeFileAtomic(file, content) {
    atomicWriteSequence += 1
    const temporary = `${file}.${process.pid}.${atomicWriteSequence}.tmp`
    try {
      writeFileSync(temporary, content, 'utf8')
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  function parseImportedRecognition(id, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new AppError('invalid_upload')
    }
    const subtitles = Array.isArray(value.subtitles)
      ? value.subtitles.map(segment => ({
          start: Number.isFinite(segment?.start) ? Math.max(0, segment.start) : null,
          end: Number.isFinite(segment?.end) ? Math.max(0, segment.end) : null,
          text: typeof segment?.text === 'string' ? segment.text : '',
        })).filter(segment => segment.text.trim())
      : []
    return {
      record: {
        version: 1,
        id,
        subtitles,
        summary: typeof value.summary === 'string' ? value.summary : '',
        chapterSummary: typeof value.chapterSummary === 'string' ? value.chapterSummary : '',
        mindmap: typeof value.mindmap === 'string' ? value.mindmap : '',
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
        asrModel: typeof value.asrModel === 'string' ? value.asrModel : null,
        chatModel: typeof value.chatModel === 'string' ? value.chatModel : null,
      },
      srt: typeof value.srt === 'string' && value.srt.length > 0 ? value.srt : '',
    }
  }

  function publicVideo(record) {
    return {
      id: record.id,
      type: record.type ?? 'video',
      title: record.title,
      channel: typeof record.channel === 'string' && record.channel.length > 0 ? record.channel : null,
      duration: typeof record.duration === 'number' ? record.duration : null,
      size: typeof record.size === 'number' ? record.size : null,
      mime: typeof record.mime === 'string' ? record.mime : null,
      url: typeof record.url === 'string' ? record.url : canonicalVideoUrl(record.id),
      createdAt: record.createdAt,
      hasThumbnail: typeof record.thumbnail === 'string' && record.thumbnail.length > 0,
      hasSummary: existsSync(summaryPath(record.id)),
      dubbed: (record.type ?? 'video') === 'audio' && record.id.startsWith('dub-'),
    }
  }

  function listVideos() {
    return readLibrary()
      .map(publicVideo)
      .sort((left, right) => {
        const leftTime = Date.parse(left.createdAt)
        const rightTime = Date.parse(right.createdAt)
        return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0)
      })
  }

  // Subtitles and summaries are stored per item; the derived, whitespace-normalized
  // text is kept until the file changes so repeated searches only scan strings.
  function searchableContent(id) {
    const file = summaryPath(id)
    let stats
    try {
      stats = statSync(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw error
    }
    const key = `${id}\n${stats.ino}\n${stats.mtimeMs}\n${stats.size}`
    const cached = searchCache.get(key)
    if (cached !== undefined) return cached
    let content
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'))
      const transcript = buildTranscript(Array.isArray(saved?.subtitles) ? saved.subtitles : [])
      const summary = normalizeSearchText(saved?.summary)
      content = { transcript, summary, chars: transcript.text.length + summary.length }
    } catch (error) {
      // One unreadable result must not hide the rest of the library.
      logWarning(`could not read the saved recognition result of ${id}: ${error instanceof Error ? error.message : String(error)}`)
      content = { transcript: { text: '', segments: [] }, summary: '', chars: 0 }
    }
    if (searchCacheChars > SEARCH_CACHE_MAX_CHARS) {
      searchCache.clear()
      searchCacheChars = 0
    }
    searchCache.set(key, content)
    searchCacheChars += content.chars
    return content
  }

  function searchVideo(video, patterns) {
    const content = searchableContent(video.id)
    const fields = [
      { field: 'title', text: normalizeSearchText(video.title) },
      { field: 'subtitle', text: content?.transcript.text ?? '' },
      { field: 'summary', text: content?.summary ?? '' },
    ]
    const found = patterns.map(() => false)
    const matches = []
    const counts = {}
    for (const { field, text } of fields) {
      counts[field] = 0
      if (text === '') continue
      const { occurrences, hits } = scanText(text, patterns)
      hits.forEach((hit, index) => { if (hit) found[index] = true })
      counts[field] = occurrences.length
      if (occurrences.length === 0) continue
      if (field === 'title') {
        const ranges = mergeRanges(occurrences.map(occurrence => [occurrence.start, occurrence.end]))
        matches.push({ field, text, ranges: ranges.slice(0, SEARCH_TITLE_RANGE_LIMIT), occurrences: occurrences.length, start: null, end: null })
        continue
      }
      for (const snippet of selectSnippets(text, occurrences, SEARCH_MATCH_LIMITS[field], SEARCH_SNIPPET_CONTEXT)) {
        const segment = field === 'subtitle' ? findSegment(content.transcript.segments, snippet.offset) : null
        matches.push({
          field,
          text: snippet.text,
          ranges: snippet.ranges,
          occurrences: snippet.occurrences,
          start: segment?.start ?? null,
          end: segment?.end ?? null,
        })
      }
    }
    // Every term must appear in at least one field of the item.
    if (found.some(hit => !hit)) return null
    return { ...video, counts, matches }
  }

  function searchLibrary(rawQuery, rawType) {
    const { query, terms } = parseSearchQuery(rawQuery)
    const type = rawType === null || rawType === '' ? 'all' : rawType
    if (type !== 'all' && type !== 'video' && type !== 'audio') throw new AppError('invalid_type')
    const patterns = terms.map(searchTermPattern)
    const results = []
    for (const video of listVideos()) {
      if (type !== 'all' && (video.type === 'audio' ? 'audio' : 'video') !== type) continue
      const result = searchVideo(video, patterns)
      if (result) results.push(result)
    }
    // Title hits first; the library order (newest first) is kept inside each group.
    results.sort((left, right) => (right.counts.title > 0 ? 1 : 0) - (left.counts.title > 0 ? 1 : 0))
    return {
      query,
      total: results.length,
      truncated: results.length > SEARCH_MAX_RESULTS,
      results: results.slice(0, SEARCH_MAX_RESULTS),
    }
  }

  function removeRecordFiles(dirs, record) {
    for (const relative of [
      record.filename,
      record.thumbnail,
      `summaries/${record.id}.json`,
      `subtitles/${record.id}.zh-CN.srt`,
    ]) {
      if (typeof relative !== 'string' || relative.length === 0) continue
      try {
        rmSync(resolveInside(dirs.root, relative), { force: true })
      } catch (error) {
        logWarning(`could not remove ${relative}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  function deleteVideos(ids) {
    const wanted = new Set(ids)
    const videos = readLibrary()
    const dirs = dirsOf()
    const kept = []
    let deleted = 0
    for (const record of videos) {
      if (wanted.has(record.id)) {
        removeRecordFiles(dirs, record)
        deleted += 1
      } else {
        kept.push(record)
      }
    }
    if (deleted > 0) writeLibrary(kept)
    return deleted
  }

  function publicJob(job) {
    return {
      id: job.id,
      videoId: job.videoId,
      type: job.type,
      url: job.url,
      resolution: job.resolution,
      audioQuality: job.audioQuality,
      status: job.status,
      phase: job.phase,
      progress: job.progress,
      title: job.title,
      error: job.error,
      syncError: job.syncError ?? null,
      retryAttempt: job.retryAttempt,
      retryLimit: job.retryLimit,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    }
  }

  function updateJob(job, patch) {
    Object.assign(job, patch)
    job.updatedAt = new Date().toISOString()
  }

  function pruneJobs() {
    const now = Date.now()
    for (const [id, job] of jobs) {
      const age = now - Date.parse(job.updatedAt)
      if (job.status === 'done' && age > 30_000) jobs.delete(id)
      if (job.status === 'error' && age > 30 * 60_000) jobs.delete(id)
    }
  }

  function failJob(job, error) {
    const payload = toErrorPayload(error)
    updateJob(job, { status: 'error', phase: 'error', error: payload })
    logWarning(`download ${job.videoId} failed: ${payload.code}${payload.detail ? ` (${payload.detail})` : ''}`)
  }

  function resolveYtDlp() {
    if (ytDlpCache) return ytDlpCache
    const candidates = [options.ytDlpPath]
    if (options.ytDlpPath !== 'yt-dlp') candidates.push('yt-dlp')
    for (const candidate of candidates) {
      if (candidate && executableWorks(candidate, ['--version'])) {
        ytDlpCache = candidate
        return ytDlpCache
      }
    }
    throw new AppError('ytdlp_not_found', options.ytDlpPath)
  }

  function findFfmpeg() {
    if (ffmpegChecked) return ffmpegCache
    ffmpegChecked = true
    const candidates = [options.ffmpegPath]
    if (options.ffmpegPath !== 'ffmpeg') candidates.push('ffmpeg')
    for (const candidate of candidates) {
      if (candidate && executableWorks(candidate, ['-version'])) {
        ffmpegCache = candidate
        return ffmpegCache
      }
    }
    logWarning('ffmpeg was not found; downloads will use pre-merged formats, usually up to 720p')
    return null
  }

  function runProcess(command, args, processOptions = {}) {
    const {
      maxBuffer = 256 * 1024,
      errorCode = 'download_failed',
      onStdout,
      onStderr,
      timeoutMs = 0,
      signal,
    } = processOptions
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new AppError('summary_aborted'))
        return
      }
      let child
      try {
        child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      } catch (error) {
        reject(new AppError('spawn_failed', cleanDetail(error instanceof Error ? error.message : String(error))))
        return
      }
      activeChildren.add(child)
      let stdout = ''
      let stderr = ''
      let settled = false
      let timeoutHandle = null
      const clearTimer = () => {
        if (timeoutHandle !== null) {
          clearTimeout(timeoutHandle)
          timeoutHandle = null
        }
      }
      const cleanup = () => {
        clearTimer()
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        activeChildren.delete(child)
        cleanup()
        reject(new AppError('summary_aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
        return
      }
      if (timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          timeoutHandle = null
          try { child.kill('SIGKILL') } catch { /* already gone */ }
          if (settled) return
          settled = true
          activeChildren.delete(child)
          cleanup()
          reject(new AppError(errorCode, `${path.basename(command)} timed out after ${String(Math.round(timeoutMs / 1000))} seconds`))
        }, timeoutMs)
      }
      const capture = (previous, chunk) => {
        const next = previous + chunk
        return next.length > maxBuffer ? next.slice(-maxBuffer) : next
      }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        stdout = capture(stdout, chunk)
        try { onStdout?.(chunk) } catch { /* progress parsing must never break a download */ }
      })
      child.stderr.on('data', chunk => {
        stderr = capture(stderr, chunk)
        try { onStderr?.(chunk) } catch { /* progress parsing must never break a download */ }
      })
      child.on('error', error => {
        if (settled) return
        settled = true
        cleanup()
        activeChildren.delete(child)
        reject(new AppError('spawn_failed', cleanDetail(error.message)))
      })
      child.on('close', code => {
        if (settled) return
        settled = true
        cleanup()
        activeChildren.delete(child)
        if (code === 0) {
          resolve({ stdout, stderr })
          return
        }
        reject(new AppError(errorCode, cleanDetail(stderr || stdout) || `${path.basename(command)} exited with code ${String(code)}`))
      })
    })
  }

  function parseYtDlpJson(stdout, errorCode) {
    const start = stdout.indexOf('{')
    const end = stdout.lastIndexOf('}')
    if (start < 0 || end <= start) throw new AppError(errorCode, 'yt-dlp returned no metadata')
    let info
    try {
      info = JSON.parse(stdout.slice(start, end + 1))
    } catch {
      throw new AppError(errorCode, 'yt-dlp returned unreadable metadata')
    }
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new AppError(errorCode)
    return info
  }

  async function fetchVideoInfo(ytDlp, url, config) {
    const args = [
      ...DEFAULT_YTDLP_ARGS,
      ...config.ytDlpArgs,
      '--dump-single-json',
      '--skip-download',
      '--no-playlist',
      '--no-warnings',
      '--no-colors',
      '--socket-timeout',
      '20',
      '--extractor-retries',
      '2',
      url,
    ]
    const { stdout } = await runProcess(ytDlp, args, {
      maxBuffer: 16 * 1024 * 1024,
      errorCode: 'metadata_failed',
      timeoutMs: config.metadataTimeoutMs,
    })
    return parseYtDlpJson(stdout, 'metadata_failed')
  }

  async function fetchChannelListing(url) {
    const ytDlp = resolveYtDlp()
    const config = effectiveOptions()
    const args = [
      ...DEFAULT_YTDLP_ARGS,
      ...config.ytDlpArgs,
      '--flat-playlist',
      '--playlist-end',
      '1',
      '--dump-single-json',
      '--skip-download',
      '--no-warnings',
      '--no-colors',
      '--socket-timeout',
      '20',
      '--extractor-retries',
      '2',
      url,
    ]
    const { stdout } = await runProcess(ytDlp, args, {
      maxBuffer: 4 * 1024 * 1024,
      errorCode: 'channel_metadata_failed',
      timeoutMs: config.metadataTimeoutMs,
    })
    return parseYtDlpJson(stdout, 'channel_metadata_failed')
  }

  function listedChannelName(info) {
    const firstEntry = Array.isArray(info.entries) ? info.entries[0] : null
    for (const value of [
      info.channel,
      info.uploader,
      info.channel_name,
      info.uploader_name,
      info.playlist_title,
      info.title,
      firstEntry?.channel,
      firstEntry?.uploader,
    ]) {
      const name = cleanText(value, CHANNEL_NAME_MAX_LENGTH)
      if (name) return name
    }
    return ''
  }

  function failureText(error) {
    return cleanDetail(error instanceof Error ? error.message : String(error))
  }

  // yt-dlp knows the name of most channels, but a flat Bilibili space listing
  // only carries BV IDs; the public profile and the newest video's uploader
  // still have the name then.
  async function fetchChannelName(parsed) {
    const failures = []
    let listing = null
    try {
      listing = await fetchChannelListing(parsed.url)
      const name = listedChannelName(listing)
      if (name) return name
      failures.push('yt-dlp returned no channel name')
    } catch (error) {
      failures.push(`yt-dlp: ${failureText(error)}`)
    }
    try {
      const profile = await fetchChannelProfile(parsed, channelFeedContext())
      if (profile.name) return profile.name
      failures.push('the public profile has no channel name')
    } catch (error) {
      failures.push(`public API: ${failureText(error)}`)
    }
    const firstId = listing?.entries?.[0]?.id
    if (parsed.platform === 'bilibili' && typeof firstId === 'string') {
      try {
        const owner = await fetchBilibiliOwnerProfile(firstId, channelFeedContext())
        if (owner.name) return owner.name
        failures.push('the newest video has no uploader name')
      } catch (error) {
        failures.push(`video owner: ${failureText(error)}`)
      }
    }
    throw new AppError('channel_metadata_failed', failures.join('\n'))
  }

  function chooseFormat(info, hasFfmpeg, resolution = 'best') {
    const formats = Array.isArray(info.formats) ? info.formats : []
    const hasMuxed = formats.some(format => format
      && typeof format.vcodec === 'string' && format.vcodec !== 'none'
      && typeof format.acodec === 'string' && format.acodec !== 'none')
    const height = resolution === 'best' ? '' : `[height<=${resolution}]`
    if (hasFfmpeg) {
      const mp4 = `bv*${height}[ext=mp4]+ba[ext=m4a]/b${height}[ext=mp4]`
      return height ? `${mp4}/bv*${height}+ba/b${height}` : `${mp4}/b`
    }
    if (hasMuxed || formats.length === 0) {
      return `b${height}[ext=mp4][vcodec!=none][acodec!=none]/b${height}[vcodec!=none][acodec!=none]`
    }
    throw new AppError('no_compatible_format')
  }

  function progressFromLine(line) {
    const match = /(\d{1,3}(?:\.\d+)?)%/.exec(line)
    if (!match) return null
    const value = Number(match[1])
    return Number.isFinite(value) ? Math.max(0, Math.min(99, value)) : null
  }

  async function downloadMedia(ytDlp, job, selector, tmpDir, config) {
    let pending = ''
    const consume = chunk => {
      pending += chunk
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const progress = progressFromLine(line)
        if (progress !== null && progress > job.progress) updateJob(job, { progress })
      }
    }
    const args = [
      ...DEFAULT_YTDLP_ARGS,
      ...config.ytDlpArgs,
      '--no-playlist',
      '--newline',
      '--no-warnings',
      '--no-colors',
      '--retries',
      String(config.downloadRetries),
      '--fragment-retries',
      String(config.downloadRetries),
      '--socket-timeout',
      '20',
      '-f',
      selector,
      ...(job.type === 'audio'
        ? ['--extract-audio', '--audio-format', 'mp3', '--audio-quality', job.audioQuality || '0']
        : ['--merge-output-format', 'mp4']),
      ...(ffmpegCache && ffmpegCache !== 'ffmpeg' ? ['--ffmpeg-location', ffmpegCache] : []),
      '--restrict-filenames',
      '--no-mtime',
      '--progress',
      '--write-thumbnail',
      '-o',
      path.join(tmpDir, 'video.%(ext)s'),
      job.url,
    ]
    await runProcess(ytDlp, args, {
      maxBuffer: 2 * 1024 * 1024,
      errorCode: 'download_failed',
      onStdout: consume,
      onStderr: consume,
    })
  }

  function findDownloadedFile(tmpDir, type) {
    const candidates = readdirSync(tmpDir, { withFileTypes: true })
      .filter(entry => entry.isFile()
        && entry.name.startsWith('video.')
        && (type !== 'audio' || entry.name === 'video.mp3')
        && !IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
        && !entry.name.endsWith('.part')
        && !entry.name.endsWith('.ytdl'))
      .map(entry => {
        const file = path.join(tmpDir, entry.name)
        return { file, size: statSync(file).size }
      })
      .filter(entry => entry.size > 0)
      .sort((left, right) => right.size - left.size)
    if (candidates.length === 0) throw new AppError('download_failed', 'yt-dlp finished without a video file')
    return candidates[0].file
  }

  function findDownloadedThumbnail(tmpDir) {
    const candidates = readdirSync(tmpDir, { withFileTypes: true })
      .filter(entry => entry.isFile()
        && entry.name.startsWith('video.')
        && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map(entry => {
        const file = path.join(tmpDir, entry.name)
        return { file, size: statSync(file).size }
      })
      .sort((left, right) => right.size - left.size)
    return candidates[0]?.file ?? null
  }

  async function saveThumbnail({ videoId, sourceId, platform }, dirs, tmpDir) {
    const localThumbnail = findDownloadedThumbnail(tmpDir)
    if (localThumbnail) {
      try {
        const extension = path.extname(localThumbnail).toLowerCase()
        const filename = `${videoId}${extension}`
        await storeTemporaryFile(localThumbnail, path.join(dirs.thumbnails, filename))
        return `thumbnails/${filename}`
      } catch (error) {
        logWarning(`could not save the yt-dlp thumbnail: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (platform !== 'YouTube') return null
    for (const thumbnailName of ['maxresdefault.jpg', 'hqdefault.jpg']) {
      const url = `https://i.ytimg.com/vi/${encodeURIComponent(sourceId)}/${thumbnailName}`
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(10_000),
          headers: { 'user-agent': 'Mozilla/5.0 (compatible; youtube-library/1.0)' },
        })
        if (!response.ok) continue
        const type = response.headers.get('content-type') ?? ''
        if (!type.toLowerCase().startsWith('image/')) continue
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.length < 100 || bytes.length > 5 * 1024 * 1024) continue
        if (bytes[0] !== 0xff || bytes[1] !== 0xd8) continue
        const filename = `${videoId}.jpg`
        writeFileSync(path.join(dirs.thumbnails, filename), bytes)
        return `thumbnails/${filename}`
      } catch {
        // A missing cover never fails a download; the UI shows a local placeholder.
      }
    }
    return null
  }

  async function runJobAttempt(job, config) {
    updateJob(job, {
      status: 'running',
      phase: job.retryAttempt > 0 ? 'retrying' : 'metadata',
      progress: 0,
      error: null,
      retryLimit: config.downloadRetries,
    })
    const dirs = dirsOf()
    const tmpDir = path.join(dirs.tmp, job.id)
    let targetAbs = null
    let thumbnailAbs = null
    let saved = false
    try {
      rmSync(tmpDir, { recursive: true, force: true })
      mkdirSync(tmpDir, { recursive: true })
      const ytDlp = resolveYtDlp()
      const ffmpeg = findFfmpeg()
      if (job.type === 'audio' && !ffmpeg) throw new AppError('ffmpeg_required')
      const info = await fetchVideoInfo(ytDlp, job.url, config)
      const title = cleanText(info.title, 300) || `${job.platform} ${job.sourceId}`
      const channel = cleanText(info.channel || info.uploader, 200) || null
      const duration = typeof info.duration === 'number' && Number.isFinite(info.duration)
        ? Math.max(0, Math.round(info.duration))
        : null
      updateJob(job, { title })
      const selector = job.type === 'audio'
        ? 'bestaudio/best'
        : chooseFormat(info, ffmpeg !== null, job.resolution)
      updateJob(job, { phase: 'downloading', progress: 0 })
      await downloadMedia(ytDlp, job, selector, tmpDir, config)
      updateJob(job, { phase: 'finalize', progress: 100 })
      const file = findDownloadedFile(tmpDir, job.type)
      let extension = path.extname(file).slice(1).toLowerCase()
      if (!/^[a-z0-9]{1,5}$/.test(extension)) extension = 'mp4'
      const relative = `videos/${job.videoId}.${extension}`
      targetAbs = resolveInside(dirs.root, relative)
      rmSync(targetAbs, { force: true })
      await storeTemporaryFile(file, targetAbs)
      const thumbnail = await saveThumbnail(job, dirs, tmpDir)
      if (thumbnail) thumbnailAbs = resolveInside(dirs.root, thumbnail)
      const record = {
        id: job.videoId,
        type: job.type,
        title,
        channel,
        duration,
        size: statSync(targetAbs).size,
        mime: MIME_BY_EXTENSION.get(`.${extension}`) || 'application/octet-stream',
        url: job.url,
        filename: relative,
        thumbnail,
        createdAt: new Date().toISOString(),
      }
      const videos = readLibrary().filter(video => video.id !== job.videoId)
      videos.push(record)
      writeLibrary(videos)
      saved = true
      let syncError = null
      if (config.downloadAutoSync) {
        updateJob(job, { phase: 'syncing', progress: 100 })
        try {
          await uploadItem(job.videoId)
        } catch (error) {
          syncError = toErrorPayload(error)
          logWarning(`automatic cloud sync ${job.videoId} failed: ${syncError.code}${syncError.detail ? ` (${syncError.detail})` : ''}`)
        }
      }
      updateJob(job, { status: 'done', phase: 'done', progress: 100, error: null, syncError })
    } catch (error) {
      if (targetAbs && !saved) {
        try { rmSync(targetAbs, { force: true }) } catch { /* best effort */ }
        if (thumbnailAbs) {
          try { rmSync(thumbnailAbs, { force: true }) } catch { /* best effort */ }
        }
      }
      throw error
    } finally {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  }

  async function runJob(job) {
    let config
    try {
      config = effectiveOptions()
    } catch (error) {
      failJob(job, error)
      return
    }
    while (!disposed) {
      try {
        await runJobAttempt(job, config)
        return
      } catch (error) {
        const retryable = error instanceof AppError && (error.code === 'metadata_failed' || error.code === 'download_failed')
        if (!retryable || job.retryAttempt >= config.downloadRetries || disposed) {
          failJob(job, error)
          return
        }
        const retryAttempt = job.retryAttempt + 1
        updateJob(job, { status: 'running', phase: 'retrying', progress: 0, error: null, retryAttempt })
        logWarning(`download ${job.videoId} will retry (${retryAttempt}/${config.downloadRetries})`)
      }
    }
  }

  function pump() {
    while (!disposed && activeCount < effectiveOptions().maxConcurrent && queue.length > 0) {
      const id = queue.shift()
      const job = jobs.get(id)
      if (!job) continue
      activeCount += 1
      void runJob(job).finally(() => {
        activeCount -= 1
        pump()
      })
    }
  }

  function startDownload(rawUrl, type = 'video', requested = {}) {
    if (disposed) throw new AppError('internal_error', 'the server is shutting down', 500)
    if (type !== 'audio' && type !== 'video') throw new AppError('invalid_type')
    const resolution = requested.resolution ?? 'best'
    const audioQuality = requested.audioQuality ?? '0'
    if (typeof resolution !== 'string' || !VIDEO_RESOLUTIONS.has(resolution)) {
      throw new AppError('invalid_resolution')
    }
    if (typeof audioQuality !== 'string' || !AUDIO_QUALITIES.has(audioQuality)) {
      throw new AppError('invalid_audio_quality')
    }
    const { videoId: sourceId, url, platform } = parseVideo(rawUrl)
    const videoId = type === 'audio' ? `audio-${sourceId}` : sourceId
    if (receiving.has(videoId) || activeConversionControllers.has(videoId)) throw new AppError('job_active', null, 409)
    const existing = readLibrary().find(record => record.id === videoId)
    if (existing) return { existing: publicVideo(existing) }
    for (const job of jobs.values()) {
      if (job.videoId === videoId && (job.status === 'queued' || job.status === 'running')) {
        return { job: publicJob(job) }
      }
    }
    const now = new Date().toISOString()
    jobSequence += 1
    const job = {
      id: `job-${Date.now().toString(36)}-${jobSequence.toString(36)}`,
      videoId,
      sourceId,
      type,
      url,
      resolution,
      audioQuality,
      platform,
      status: 'queued',
      phase: 'queued',
      progress: 0,
      retryAttempt: 0,
      retryLimit: 0,
      title: null,
      error: null,
      syncError: null,
      createdAt: now,
      updatedAt: now,
    }
    jobs.set(job.id, job)
    queue.push(job.id)
    pump()
    return { job: publicJob(job) }
  }

  async function readJsonBody(req, limit = 64 * 1024) {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += bytes.length
      if (total > limit) throw new AppError('body_too_large', null, 413)
      chunks.push(bytes)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    if (raw.length === 0) return {}
    try {
      return JSON.parse(raw)
    } catch {
      throw new AppError('invalid_json')
    }
  }

  function sendRangeNotSatisfiable(res, size) {
    res.writeHead(416, {
      'content-range': `bytes */${String(size)}`,
      'accept-ranges': 'bytes',
      'content-length': '0',
      'cache-control': 'no-store',
    })
    res.end()
  }

  function streamVideo(req, res, record) {
    const dirs = dirsOf()
    const absolute = resolveInside(dirs.root, record.filename)
    let stats
    try {
      stats = statSync(absolute)
    } catch {
      throw new AppError('not_found', null, 404)
    }
    if (!stats.isFile()) throw new AppError('not_found', null, 404)
    const size = stats.size
    const range = typeof req.headers.range === 'string' ? req.headers.range.trim() : ''
    let start = 0
    let end = size - 1
    let status = 200
    let contentRange = null
    if (range.length > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (!match || size === 0) {
        sendRangeNotSatisfiable(res, size)
        return
      }
      if (match[1] === '') {
        const suffix = Number(match[2])
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
          sendRangeNotSatisfiable(res, size)
          return
        }
        start = Math.max(0, size - suffix)
      } else {
        start = Number(match[1])
        const requestedEnd = match[2] === '' ? size - 1 : Number(match[2])
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd)
          || start > requestedEnd || start >= size) {
          sendRangeNotSatisfiable(res, size)
          return
        }
        end = Math.min(requestedEnd, size - 1)
      }
      status = 206
      contentRange = `bytes ${String(start)}-${String(end)}/${String(size)}`
    }
    if (size === 0) {
      status = 200
      start = 0
      end = -1
    }
    const extension = path.extname(absolute).toLowerCase()
    const headers = {
      'content-type': typeof record.mime === 'string' && record.mime.length > 0
        ? record.mime
        : MIME_BY_EXTENSION.get(extension) || 'application/octet-stream',
      'content-length': String(size === 0 ? 0 : end - start + 1),
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    }
    if (contentRange) headers['content-range'] = contentRange
    res.writeHead(status, headers)
    if (req.method === 'HEAD' || size === 0) {
      res.end()
      return
    }
    const stream = createReadStream(absolute, { start, end })
    stream.on('error', () => { res.destroy() })
    res.on('close', () => { stream.destroy() })
    stream.pipe(res)
  }

  function sendThumbnail(req, res, record) {
    if (typeof record.thumbnail !== 'string' || record.thumbnail.length === 0) {
      throw new AppError('not_found', null, 404)
    }
    const dirs = dirsOf()
    const absolute = resolveInside(dirs.root, record.thumbnail)
    let stats
    try {
      stats = statSync(absolute)
    } catch {
      throw new AppError('not_found', null, 404)
    }
    if (!stats.isFile()) throw new AppError('not_found', null, 404)
    const extension = path.extname(absolute).toLowerCase()
    res.writeHead(200, {
      'content-type': MIME_BY_EXTENSION.get(extension) || 'application/octet-stream',
      'content-length': String(stats.size),
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(absolute)
    stream.on('error', () => { res.destroy() })
    res.on('close', () => { stream.destroy() })
    stream.pipe(res)
  }

  function findVideo(videoId) {
    return readLibrary().find(record => record.id === videoId)
  }

  function decodeSegment(segment) {
    try {
      return decodeURIComponent(segment)
    } catch {
      throw new AppError('not_found', null, 404)
    }
  }

  function serveStatic(req, res, pathname) {
    let relative = pathname === '/' ? 'index.html' : pathname.slice(1)
    try {
      relative = decodeURIComponent(relative)
    } catch {
      throw new AppError('bad_request', null, 400)
    }
    if (relative.length === 0 || relative.includes('\0')) throw new AppError('not_found', null, 404)
    const absolute = path.resolve(PUBLIC_DIR, relative)
    if (absolute !== PUBLIC_DIR && !absolute.startsWith(PUBLIC_DIR + path.sep)) {
      throw new AppError('not_found', null, 404)
    }
    let stats
    try {
      stats = statSync(absolute)
    } catch {
      throw new AppError('not_found', null, 404)
    }
    if (!stats.isFile()) throw new AppError('not_found', null, 404)
    const extension = path.extname(absolute).toLowerCase()
    const headers = {
      'content-type': MIME_BY_EXTENSION.get(extension) || 'application/octet-stream',
      'content-length': String(stats.size),
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    }
    if (extension === '.html') {
      headers['content-security-policy'] = CSP
      headers['x-frame-options'] = 'DENY'
    }
    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(absolute)
    stream.on('error', () => { res.destroy() })
    res.on('close', () => { stream.destroy() })
    stream.pipe(res)
  }

  function isAuthorized(req, res) {
    if (!options.basicAuthPassword) return true
    const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
    if (header.startsWith('Basic ')) {
      let decoded = ''
      try {
        decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
      } catch {
        decoded = ''
      }
      const separator = decoded.indexOf(':')
      if (separator >= 0) {
        const user = decoded.slice(0, separator)
        const password = decoded.slice(separator + 1)
        if (safeEqual(user, options.basicAuthUser) && safeEqual(password, options.basicAuthPassword)) {
          return true
        }
      }
    }
    res.writeHead(401, {
      'www-authenticate': 'Basic realm="YouTube Library", charset="UTF-8"',
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end('Authentication required')
    return false
  }

  function healthBody() {
    let ytDlp = true
    try {
      resolveYtDlp()
    } catch {
      ytDlp = false
    }
    return { ok: ytDlp, ytDlp, ffmpeg: findFfmpeg() !== null }
  }

  function sendHealth(res) {
    const body = healthBody()
    sendJson(res, body.ok ? 200 : 503, body)
  }

  function cloudChannelsConfigured() {
    return Boolean(options.cloudUrl && options.uploadToken)
  }

  function channelCloudEndpoint() {
    if (!cloudChannelsConfigured()) throw new AppError('upload_config')
    let endpoint
    try { endpoint = new URL('/api/channel-import', options.cloudUrl) } catch { throw new AppError('upload_config') }
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) {
      throw new AppError('upload_config')
    }
    return endpoint
  }

  // The only cloud call this server makes on its own is the additive backfill.
  async function cloudChannelUpload(channel) {
    let response
    try {
      response = await fetch(channelCloudEndpoint(), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(CHANNEL_CLOUD_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${options.uploadToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(channel),
      })
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('upload_failed', null, 502)
    }
    if (response.status === 401 || response.status === 403) throw new AppError('upload_denied')
    if (response.status === 413) throw new AppError('upload_size')
    if (!response.ok) throw new AppError('upload_failed')
    let result
    try { result = await response.json() } catch { throw new AppError('upload_failed') }
    if (!result || result.key !== channel.key) throw new AppError('upload_failed')
    if (typeof result.existing !== 'boolean') throw new AppError('upload_failed')
    return result
  }

  // Following and unfollowing a channel only touch the local store. The cloud
  // is reached by the explicit backfill endpoint, never as a side effect.
  async function addChannel(input) {
    let local
    const urlOnly = input && typeof input === 'object' && !Array.isArray(input)
      && !Object.hasOwn(input, 'name') && !Object.hasOwn(input, 'createdAt')
    if (urlOnly) {
      const parsed = parseFavoriteChannelUrl(input.url)
      const channels = readChannels()
      const existing = channels.find(candidate => candidate.key === parsed.key)
      if (existing) {
        local = { channel: existing, existing: true }
      } else {
        if (channels.length >= CHANNELS_MAX) throw new AppError('channel_limit', null, 409)
        const name = await fetchChannelName(parsed)
        local = addChannelLocal({ ...parsed, name, createdAt: Date.now() })
      }
    } else {
      local = addChannelLocal(input)
    }
    const configured = cloudChannelsConfigured()
    return { ...local, cloud: { configured, status: configured ? 'manual' : 'not_configured' } }
  }

  function removeChannel(key) {
    const channel = removeChannelLocal(key)
    const configured = cloudChannelsConfigured()
    return { deleted: true, channel, cloud: { configured, status: configured ? 'manual' : 'not_configured' } }
  }

  async function syncChannelsWithCloud() {
    const channels = readChannels()
    if (!cloudChannelsConfigured()) {
      return { configured: false, uploaded: 0, skipped: 0, failed: 0, total: channels.length }
    }
    let uploaded = 0
    let skipped = 0
    let failed = 0
    for (const channel of channels) {
      try {
        const result = await cloudChannelUpload(channel)
        if (result.existing === true) skipped += 1
        else uploaded += 1
      } catch {
        failed += 1
      }
    }
    return { configured: true, uploaded, skipped, failed, total: channels.length }
  }

  // The channel feed uses the same HTTP proxy as yt-dlp, so a deployment that
  // reaches YouTube through `YTDLP_ARGS=--proxy …` needs no extra setting.
  function feedProxy() {
    const config = effectiveOptions()
    const args = config.ytDlpArgs
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--proxy') return parseProxyUrl(args[index + 1])
      if (args[index].startsWith('--proxy=')) return parseProxyUrl(args[index].slice('--proxy='.length))
    }
    return parseProxyUrl(config.httpProxy)
  }

  function channelFeedContext() {
    return {
      proxy: feedProxy(),
      timeoutMs: CHANNEL_FEED_TIMEOUT_MS,
      channelIds: channelIdCache,
      ...(options.feedFetchText ? { fetchText: options.feedFetchText } : {}),
      ...(options.feedFetchResource ? { fetchResource: options.feedFetchResource } : {}),
    }
  }

  function channelListingUrl(channel) {
    const base = channel.url.replace(/\/+$/, '')
    return channel.platform === 'youtube' ? `${base}/videos` : `${base}/video`
  }

  // Lists a channel with yt-dlp. Besides the videos, the result carries the
  // YouTube channel ID that the listing resolved, or null.
  async function fetchChannelVideosWithYtDlp(channel) {
    const ytDlp = resolveYtDlp()
    const config = effectiveOptions()
    const args = [
      ...DEFAULT_YTDLP_ARGS,
      ...config.ytDlpArgs,
      '--flat-playlist',
      '--playlist-end',
      String(CHANNEL_FEED_LIMIT),
      '--dump-single-json',
      '--skip-download',
      '--no-warnings',
      '--no-colors',
      '--socket-timeout',
      '20',
      '--extractor-retries',
      '3',
      channelListingUrl(channel),
    ]
    const { stdout } = await runProcess(ytDlp, args, {
      maxBuffer: 16 * 1024 * 1024,
      errorCode: 'channel_feed_failed',
      timeoutMs: config.metadataTimeoutMs,
    })
    const payload = parseYtDlpJson(stdout, 'channel_feed_failed')
    const videos = parseYtDlpEntries(payload, channel.platform)
    if (channel.platform !== 'bilibili' || !videos.some(video => video.title === video.id)) {
      return { videos, channelId: channel.platform === 'youtube' ? payload.channel_id : null }
    }
    // A flat Bilibili listing only carries BV IDs, so titles come from the
    // public video pages; a detail that fails to load keeps its bare ID.
    const details = await fetchBilibiliVideoDetails(videos.map(video => video.id), channelFeedContext())
    return { videos: mergeBilibiliDetails(videos, details), channelId: null }
  }

  async function fetchChannelVideos(channel) {
    const failures = []
    if ((channelDirectCooldown.get(channel.platform) ?? 0) <= Date.now()) {
      try {
        const context = channelFeedContext()
        const videos = channel.platform === 'youtube'
          ? await fetchYouTubeChannelVideos(channel, context)
          : await fetchBilibiliChannelVideos(channel, context)
        channelDirectCooldown.delete(channel.platform)
        return { videos, source: channel.platform === 'youtube' ? 'youtube-feed' : 'bilibili-api' }
      } catch (error) {
        // Busy platforms recover by themselves; anything else means the public
        // endpoint is unreachable here, so it is skipped for a while.
        if (!error?.transient) {
          channelDirectCooldown.set(channel.platform, Date.now() + CHANNEL_FEED_COOLDOWN_MS)
        }
        failures.push(`public API: ${cleanDetail(error instanceof Error ? error.message : String(error))}`)
      }
    }
    try {
      const { videos, channelId } = await fetchChannelVideosWithYtDlp(channel)
      if (isYouTubeChannelId(channelId)) {
        // A flat YouTube listing carries no upload dates, but the Atom feed
        // does, and the ID that yt-dlp just resolved is all the feed needs;
        // remembering it also lets later refreshes skip the channel page.
        channelIdCache.set(channel.key, channelId)
        try {
          return { videos: await fetchYouTubeFeedVideos(channelId, channelFeedContext()), source: 'youtube-feed' }
        } catch {
          // The listing without dates is still the best that is available.
        }
      }
      return { videos, source: 'yt-dlp' }
    } catch (error) {
      failures.push(`yt-dlp: ${cleanDetail(error instanceof Error ? error.message : String(error))}`)
    }
    logWarning(`could not list the videos of ${channel.key}: ${failures.join(' | ')}`)
    throw new AppError('channel_feed_failed', failures.join('\n'), 502)
  }

  async function loadChannelVideos(channel, refresh) {
    const cached = channelFeedCache.get(channel.key)
    if (!refresh && cached && cached.expiresAt > Date.now()) return cached
    let pending = channelFeedRequests.get(channel.key)
    if (!pending) {
      pending = fetchChannelVideos(channel).finally(() => {
        channelFeedRequests.delete(channel.key)
      })
      channelFeedRequests.set(channel.key, pending)
    }
    const result = await pending
    const entry = { ...result, fetchedAt: new Date().toISOString(), expiresAt: Date.now() + CHANNEL_FEED_TTL_MS }
    channelFeedCache.delete(channel.key)
    channelFeedCache.set(channel.key, entry)
    if (channelFeedCache.size > CHANNELS_MAX) {
      channelFeedCache.delete(channelFeedCache.keys().next().value)
    }
    return entry
  }

  async function channelVideosResponse(channel, refresh) {
    const feed = await loadChannelVideos(channel, refresh)
    return {
      channel: { key: channel.key, name: channel.name, url: channel.url, platform: channel.platform },
      source: feed.source,
      fetchedAt: feed.fetchedAt,
      videos: feed.videos.map(video => {
        let libraryId = null
        try { libraryId = parseVideo(video.url).videoId } catch { /* not a downloadable page */ }
        return {
          id: video.id,
          title: video.title,
          url: video.url,
          duration: video.duration,
          publishedAt: video.publishedAt,
          views: video.views,
          thumbnail: video.thumbnail
            ? `/api/channel-thumbnail?url=${encodeURIComponent(video.thumbnail)}`
            : null,
          libraryId,
        }
      }),
    }
  }

  async function sendChannelThumbnail(res, rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048
      || !isAllowedThumbnailUrl(rawUrl)) {
      throw new AppError('not_found', null, 404)
    }
    let image
    try {
      image = await fetchChannelThumbnail(rawUrl, channelFeedContext())
    } catch (error) {
      throw new AppError(
        'channel_thumbnail_failed',
        cleanDetail(error instanceof Error ? error.message : String(error)),
        502,
      )
    }
    res.writeHead(200, {
      'content-type': image.contentType.split(';')[0].trim(),
      'content-length': String(image.buffer.length),
      'cache-control': 'private, max-age=86400',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    res.end(image.buffer)
  }

  function setChannelAvatar(key, avatar) {
    const channels = readChannels()
    const index = channels.findIndex(candidate => candidate.key === key)
    if (index < 0 || channels[index].avatar === avatar) return
    const next = [...channels]
    next[index] = { ...next[index], avatar }
    writeChannels(next)
  }

  // Avatars are filled in the background so the channel list never waits for
  // the platform; a channel whose lookup failed is retried after a cool-down.
  function startChannelAvatarBackfill(channels) {
    if (channelAvatarBackfill) return true
    const now = Date.now()
    const pending = channels.filter(channel => channel.avatar === undefined
      && (channelAvatarAttempts.get(channel.key) ?? 0) + CHANNEL_AVATAR_RETRY_MS <= now)
    if (pending.length === 0) return false
    channelAvatarBackfill = (async () => {
      for (const channel of pending) {
        channelAvatarAttempts.set(channel.key, Date.now())
        try {
          const profile = await fetchChannelProfile(channel, channelFeedContext())
          setChannelAvatar(channel.key, profile.avatar ?? null)
        } catch (error) {
          logWarning(`could not fetch the avatar of ${channel.key}: ${failureText(error)}`)
        }
      }
    })().finally(() => {
      channelAvatarBackfill = null
    })
    return true
  }

  async function uploadItem(id) {
    if (!options.cloudUrl || !options.uploadToken) throw new AppError('upload_config')
    const record = findVideo(id)
    if (!record) throw new AppError('not_found', null, 404)
    let endpoint
    try { endpoint = new URL('/api/import', options.cloudUrl) } catch { throw new AppError('upload_config') }
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) {
      throw new AppError('upload_config')
    }
    const file = resolveInside(dirsOf().root, record.filename)
    const cover = record.thumbnail && resolveInside(dirsOf().root, record.thumbnail)
    const meta = {
      ...publicVideo(record), ext: path.extname(file), size: statSync(file).size,
      coverExt: cover ? path.extname(cover) : '', coverSize: cover ? statSync(cover).size : 0,
    }
    // Send subtitles, summary, chapter summary and mindmap as a trailing JSON segment
    // after cover + media. Keeping them out of x-media avoids HTTP header size limits.
    let recognitionBytes = 0
    let recognitionPayload = null
    if (existsSync(summaryPath(id))) {
      const saved = readSavedSummary(id)
      const recognition = {
        subtitles: saved.subtitles,
        summary: saved.summary,
        chapterSummary: saved.chapterSummary,
        mindmap: saved.mindmap,
        updatedAt: saved.updatedAt,
        asrModel: saved.asrModel,
        chatModel: saved.chatModel,
      }
      const srtFile = chineseSubtitlePath(id)
      if (existsSync(srtFile)) {
        const srt = readFileSync(srtFile, 'utf8')
        if (srt) recognition.srt = srt
      }
      const serialized = Buffer.from(JSON.stringify(recognition), 'utf8')
      if (serialized.length > MAX_RECOGNITION_UPLOAD_BYTES) throw new AppError('upload_size', null, 413)
      recognitionPayload = serialized
      recognitionBytes = serialized.length
      meta.recognitionSize = recognitionBytes
    }
    async function* body() {
      if (cover) yield* createReadStream(cover)
      yield* createReadStream(file)
      if (recognitionPayload) yield recognitionPayload
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', duplex: 'half', body: body(),
        signal: AbortSignal.timeout(3600000),
        headers: {
          authorization: `Bearer ${options.uploadToken}`,
          'content-length': String(meta.size + meta.coverSize + recognitionBytes),
          'x-media': Buffer.from(JSON.stringify(meta)).toString('base64url'),
        },
      })
      if (response.status === 401 || response.status === 403) throw new AppError('upload_denied')
      if (response.status === 413) throw new AppError('upload_size')
      if (!response.ok) throw new AppError('upload_failed')
      const result = await response.json()
      if (result.id !== id) throw new AppError('upload_failed')
      const recognitionUpdated = result.recognitionUpdated === true
      if (recognitionBytes > 0 && !recognitionUpdated) throw new AppError('upload_failed')
      return { existing: result.existing === true, recognitionUpdated }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('upload_failed', null, 502)
    }
  }

  async function importItem(req, res) {
    if (!options.uploadToken || !safeEqual(req.headers.authorization ?? '', `Bearer ${options.uploadToken}`)) {
      throw new AppError('unauthorized', null, 401)
    }
    let meta
    try { meta = JSON.parse(Buffer.from(req.headers['x-media'], 'base64url').toString()) }
    catch { throw new AppError('invalid_upload') }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new AppError('invalid_upload')
    const source = parseVideo(meta.url)
    const { type, size, ext, coverSize, coverExt } = meta
    const recognitionSize = meta.recognitionSize ?? 0
    const id = type === 'audio' ? `audio-${source.videoId}` : source.videoId
    const mime = MIME_BY_EXTENSION.get(ext)
    if (id !== meta.id || !cleanText(meta.title, 300) || !['video', 'audio'].includes(type)
      || !mime?.startsWith(`${type}/`) || !Number.isSafeInteger(size) || size < 1
      || !Number.isSafeInteger(coverSize) || coverSize < 0 || coverSize > 10 * 1024 * 1024
      || (coverSize && !IMAGE_EXTENSIONS.has(coverExt))
      || !Number.isSafeInteger(recognitionSize) || recognitionSize < 0) throw new AppError('invalid_upload')
    if (size > 20 * 1024 ** 3 || recognitionSize > MAX_RECOGNITION_UPLOAD_BYTES) throw new AppError('upload_size', null, 413)
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) !== size + coverSize + recognitionSize) {
      throw new AppError('invalid_upload')
    }
    const existingRecord = findVideo(id)
    if (receiving.has(id) || activeConversionControllers.has(id) || activeSummaryControllers.has(id)
      || [...jobs.values()].some(job => job.videoId === id && ['running', 'queued'].includes(job.status))) {
      throw new AppError('job_active', null, 409)
    }
    const dirs = dirsOf()
    const tmp = mkdtempSync(path.join(dirs.tmp, 'import-'))
    receiving.add(id)
    const filename = `videos/${id}${ext}`
    const thumbnail = coverSize ? `thumbnails/${id}${coverExt}` : null
    const saved = []
    try {
      // Body layout: cover (coverSize) | media (size) | recognition JSON (recognitionSize).
      // Consume cover, media and recognition sequentially from one shared cursor so
      // leftover bytes in a chunk carry over to the next segment.
      const stream = req[Symbol.asyncIterator]()
      let pending = Buffer.alloc(0)
      async function* sliceStream(count) {
        let remaining = count
        while (remaining > 0) {
          if (pending.length === 0) {
            const next = await stream.next()
            if (next.done) throw new AppError('invalid_upload')
            pending = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
            continue
          }
          const n = Math.min(remaining, pending.length)
          const part = pending.subarray(0, n)
          pending = pending.subarray(n)
          remaining -= n
          yield part
        }
      }
      async function readBuffer(count) {
        const chunks = []
        for await (const chunk of sliceStream(count)) chunks.push(Buffer.from(chunk))
        return Buffer.concat(chunks, count)
      }

      const cover = await readBuffer(coverSize)
      const tempFile = path.join(tmp, 'media')
      if (existingRecord) {
        // Keep the receiver's media and cover untouched, but drain the media bytes so
        // the trailing recognition segment is still read from the request stream.
        for await (const chunk of sliceStream(size)) { void chunk }
      } else {
        await pipeline(sliceStream(size), createWriteStream(tempFile))
        if (statSync(tempFile).size !== size) throw new AppError('invalid_upload')
      }
      const recognitionRaw = recognitionSize > 0 ? await readBuffer(recognitionSize) : null
      if (pending.length > 0 || !(await stream.next()).done) throw new AppError('invalid_upload')

      // Validate recognition before touching media, library.json, or saved summaries.
      let importedRecognition = null
      if (recognitionRaw) {
        let parsed
        try { parsed = JSON.parse(recognitionRaw.toString('utf8')) } catch { throw new AppError('invalid_upload') }
        importedRecognition = parseImportedRecognition(id, parsed)
      }

      if (!existingRecord) {
        const target = resolveInside(dirs.root, filename)
        if (existsSync(target) || (thumbnail && existsSync(resolveInside(dirs.root, thumbnail)))) throw new AppError('file_exists', null, 409)
        await storeTemporaryFile(tempFile, target)
        saved.push(target)
        if (thumbnail) {
          const image = resolveInside(dirs.root, thumbnail)
          writeFileSync(image, cover, { flag: 'wx' })
          saved.push(image)
        }
      }
      if (importedRecognition) {
        const recognitionFile = summaryPath(id)
        writeFileAtomic(recognitionFile, `${JSON.stringify(importedRecognition.record, null, 2)}\n`)
        if (!existingRecord) saved.push(recognitionFile)
        if (importedRecognition.srt) {
          const srtFile = chineseSubtitlePath(id)
          writeFileAtomic(srtFile, importedRecognition.srt)
          if (!existingRecord) saved.push(srtFile)
        }
      }
      if (!existingRecord) {
        writeLibrary([...readLibrary(), {
          id, type, url: source.url, mime, size, filename, thumbnail,
          title: cleanText(meta.title, 300), channel: cleanText(meta.channel, 200) || null,
          duration: Number.isFinite(meta.duration) ? meta.duration : null, createdAt: new Date().toISOString(),
        }])
      }
    } catch (error) {
      for (const file of saved) rmSync(file, { force: true })
      throw error
    } finally {
      receiving.delete(id)
      rmSync(tmp, { recursive: true, force: true })
    }
    sendJson(res, existingRecord ? 200 : 201, {
      id, existing: Boolean(existingRecord), recognitionUpdated: recognitionSize > 0,
    })
  }

  async function importChannel(req, res) {
    if (!options.uploadToken || !safeEqual(req.headers.authorization ?? '', `Bearer ${options.uploadToken}`)) {
      throw new AppError('unauthorized', null, 401)
    }
    if (req.method === 'POST') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const result = addChannelLocal(await readJsonBody(req))
      sendJson(res, result.existing ? 200 : 201, {
        key: result.channel.key,
        existing: result.existing,
        channel: result.channel,
      })
      return
    }
    if (req.method === 'DELETE') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const { key } = await readJsonBody(req)
      const channel = removeChannelLocal(key)
      sendJson(res, 200, { key: channel.key, deleted: true })
      return
    }
    throw new AppError('method_not_allowed', null, 405)
  }

  async function convertVideoToAudio(req, res, id) {
    const record = findVideo(id)
    if (!record) throw new AppError('not_found', null, 404)
    if (record.type === 'audio') throw new AppError('invalid_type')
    const audioId = `audio-${id}`
    const existing = findVideo(audioId)
    if (existing) {
      sendJson(res, 200, { audio: publicVideo(existing), existing: true })
      return
    }
    if (activeConversionControllers.has(audioId) || receiving.has(audioId)
      || [...jobs.values()].some(job => job.videoId === audioId && ['running', 'queued'].includes(job.status))) {
      throw new AppError('conversion_active', null, 409)
    }
    const ffmpeg = findFfmpeg()
    if (!ffmpeg) throw new AppError('ffmpeg_required', '转为音频需要 ffmpeg')
    const dirs = dirsOf()
    const source = resolveInside(dirs.root, record.filename)
    try {
      if (!statSync(source).isFile()) throw new Error('not a file')
    } catch {
      throw new AppError('not_found', null, 404)
    }
    const tmpDir = mkdtempSync(path.join(dirs.tmp, 'convert-'))
    const controller = new AbortController()
    activeConversionControllers.set(audioId, controller)
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, MEDIA_PROCESS_TIMEOUT_MS)
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.once('close', onClose)
    const createdFiles = []
    let saved = false
    try {
      const output = path.join(tmpDir, 'audio.mp3')
      await runProcess(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', source, '-map', '0:a:0', '-vn', '-map_metadata', '0',
        '-codec:a', 'libmp3lame', '-q:a', '2', output,
      ], {
        maxBuffer: 1024 * 1024,
        errorCode: 'conversion_failed',
        timeoutMs: MEDIA_PROCESS_TIMEOUT_MS,
        signal: controller.signal,
      })
      if (!existsSync(output) || statSync(output).size === 0) {
        throw new AppError('conversion_failed', 'ffmpeg finished without an MP3 file')
      }
      if (controller.signal.aborted) throw new AppError('conversion_aborted')
      const filename = `videos/${audioId}.mp3`
      const target = resolveInside(dirs.root, filename)
      if (existsSync(target)) throw new AppError('file_exists', null, 409)
      await storeTemporaryFile(output, target)
      createdFiles.push(target)

      const thumbnail = await copyThumbnail(record, audioId, createdFiles)
      if (controller.signal.aborted) throw new AppError('conversion_aborted')
      const audioRecord = {
        id: audioId,
        type: 'audio',
        title: record.title,
        channel: record.channel ?? null,
        duration: Number.isFinite(record.duration) ? record.duration : null,
        size: statSync(target).size,
        mime: 'audio/mpeg',
        url: record.url,
        filename,
        thumbnail,
        createdAt: new Date().toISOString(),
      }
      writeLibrary([...readLibrary(), audioRecord])
      saved = true
      sendJson(res, 201, { audio: publicVideo(audioRecord), existing: false })
    } catch (error) {
      if (!saved) {
        for (const file of createdFiles) {
          try { rmSync(file, { force: true }) } catch { /* best effort */ }
        }
      }
      if (controller.signal.aborted) {
        if (timedOut && !res.destroyed) throw new AppError('conversion_timeout', null, 504)
        return
      }
      throw error
    } finally {
      clearTimeout(timeout)
      if (activeConversionControllers.get(audioId) === controller) activeConversionControllers.delete(audioId)
      res.off('close', onClose)
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  function writeSummaryEvent(res, event) {
    if (res.destroyed || res.writableEnded) return
    res.write(`${JSON.stringify(event)}\n`)
  }

  // Derived items (converted audio, dubbed audio) reuse the source cover.
  async function copyThumbnail(record, newId, createdFiles) {
    if (typeof record.thumbnail !== 'string' || record.thumbnail.length === 0) return null
    const source = resolveInside(dirsOf().root, record.thumbnail)
    const extension = path.extname(source).toLowerCase()
    if (!existsSync(source) || !IMAGE_EXTENSIONS.has(extension)) return null
    const thumbnail = `thumbnails/${newId}${extension}`
    const target = resolveInside(dirsOf().root, thumbnail)
    if (!existsSync(target)) {
      await copyFile(source, target)
      createdFiles.push(target)
    }
    return thumbnail
  }

  async function prepareSummaryAudio(record, tmpDir, signal) {
    const source = resolveInside(dirsOf().root, record.filename)
    const stats = statSync(source)
    if (!stats.isFile() || stats.size === 0) throw new AppError('not_found', null, 404)
    if (record.type === 'audio' && path.extname(source).toLowerCase() === '.mp3') return source
    const ffmpeg = findFfmpeg()
    if (!ffmpeg) throw new AppError('ffmpeg_required', '内容总结需要 ffmpeg 提取视频音轨')
    const target = path.join(tmpDir, 'audio.mp3')
    await runProcess(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', source, '-map', '0:a:0', '-vn',
      '-ac', '1', '-ar', '16000', '-codec:a', 'libmp3lame', '-b:a', '32k',
      target,
    ], {
      maxBuffer: 1024 * 1024,
      errorCode: 'audio_extract_failed',
      timeoutMs: MEDIA_PROCESS_TIMEOUT_MS,
      signal,
    })
    if (!existsSync(target) || statSync(target).size === 0) {
      throw new AppError('audio_extract_failed', 'ffmpeg finished without an audio file')
    }
    return target
  }

  async function transcribeAudio(audioFile, endpoint, signal, config = effectiveOptions()) {
    const model = typeof config.asrModel === 'string' ? config.asrModel.trim() : ''
    if (model === '') throw new AppError('asr_config')
    const form = new FormData()
    const responseFormat = asrResponseFormat(resolveAsrType(config.asrType), model, config.asrResponseFormat)
    form.append('file', await openAsBlob(audioFile, { type: 'audio/mpeg' }), 'audio.mp3')
    form.append('model', model)
    form.append('response_format', responseFormat)
    const prompt = decodePrompt(config.asrPrompt).trim()
    if (prompt) form.append('prompt', prompt)
    let response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: config.asrApiKey ? { authorization: `Bearer ${config.asrApiKey}` } : {},
        body: form,
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new AppError('asr_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
    }
    if (!response.ok) throw await providerError(response, 'asr_failed')
    const raw = await response.text()
    let result
    try {
      result = JSON.parse(raw)
    } catch {
      // A few compatible services return plain text despite verbose_json.
      result = { text: raw }
    }
    if (!result || typeof result !== 'object') throw new AppError('asr_failed', 'invalid transcription response', 502)
    const segments = Array.isArray(result.segments)
      ? result.segments.map(segment => ({
          start: Number.isFinite(segment?.start) ? Math.max(0, segment.start) : null,
          end: Number.isFinite(segment?.end) ? Math.max(0, segment.end) : null,
          text: typeof segment?.text === 'string' ? segment.text.trim() : '',
        })).filter(segment => segment.text)
      : []
    // Diarization services flatten the whole transcript into one text with inline
    // "[0.06][S01]" markers, so the unified text is always rebuilt from segments.
    const text = buildTranscriptText(segments, typeof result.text === 'string' ? result.text.trim() : '')
    if (!text) throw new AppError('asr_empty')
    return { text, segments }
  }

  function summaryDelta(payload) {
    const choice = payload?.choices?.[0]
    const content = choice?.delta?.content ?? choice?.message?.content
    return typeof content === 'string' ? content : ''
  }

  async function streamChatSummary(record, transcript, endpoint, signal, onDelta, config = effectiveOptions(), systemPromptValue = config.chatSystemPrompt, question = null, history = []) {
    const model = typeof config.chatModel === 'string' ? config.chatModel.trim() : ''
    if (model === '') throw new AppError('chat_config')
    if (typeof config.chatUserPrompt !== 'string' || !config.chatUserPrompt.includes('{{transcript}}')) {
      throw new AppError('chat_config', 'CHAT_USER_PROMPT 必须包含 {{transcript}} 占位符')
    }
    const systemPrompt = decodePrompt(systemPromptValue).trim()
    const promptParts = [renderUserPrompt(config.chatUserPrompt, { title: record.title, transcript }).trim()]
    if (history.length > 0) {
      const turns = history.map(turn => `用户：${turn.question}\n助手：${turn.answer}`).join('\n\n')
      promptParts.push(`历史对话：\n${turns}`)
    }
    if (typeof question === 'string') promptParts.push(`用户问题：${question}`)
    const userPrompt = promptParts.join('\n\n').trim()
    const messages = [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: userPrompt },
    ]
    let response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(config.chatApiKey ? { authorization: `Bearer ${config.chatApiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          stream: true,
          temperature: 0.2,
          messages,
        }),
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new AppError('chat_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
    }
    if (!response.ok) throw await providerError(response, 'chat_failed')
    let total = ''
    await readChatCompletion(response, 'chat_failed', delta => {
      total += delta
      onDelta(delta)
    })
    if (!total.trim()) throw new AppError('chat_empty')
  }

  // Reads an OpenAI-compatible chat completion, whether the provider answered with JSON or an SSE stream.
  async function readChatCompletion(response, code, onDelta) {
    if (!response.body) throw new AppError(code, 'empty response body', 502)
    const append = delta => {
      if (delta) onDelta(delta)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      const payload = await response.json()
      if (payload?.error) throw new AppError(code, cleanDetail(payload.error.message), 502)
      append(summaryDelta(payload))
    } else {
      const decoder = new TextDecoder()
      let pending = ''
      let dataLines = []
      const consumeEvent = () => {
        const data = dataLines.join('\n')
        dataLines = []
        if (!data || data === '[DONE]') return
        let payload
        try {
          payload = JSON.parse(data)
        } catch {
          throw new AppError(code, 'invalid streaming response', 502)
        }
        if (payload?.error) throw new AppError(code, cleanDetail(payload.error.message), 502)
        append(summaryDelta(payload))
      }
      const consumeLine = line => {
        if (line === '') {
          consumeEvent()
          return
        }
        if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
      }
      for await (const chunk of response.body) {
        pending += decoder.decode(chunk, { stream: true })
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        for (const line of lines) consumeLine(line)
      }
      pending += decoder.decode()
      if (pending) consumeLine(pending)
      consumeEvent()
    }
  }

  async function summarizeItem(req, res, id) {
    const record = findVideo(id)
    if (!record) throw new AppError('not_found', null, 404)
    if (activeSummaryControllers.has(id)) throw new AppError('summary_active', null, 409)
    const config = effectiveOptions()
    const asrEndpoint = openAIEndpoint(config.asrBaseUrl, '/audio/transcriptions', 'asr_config')
    const chatEndpoint = openAIEndpoint(config.chatBaseUrl, '/chat/completions', 'chat_config')
    const dirs = dirsOf()
    const tmpDir = mkdtempSync(path.join(dirs.tmp, 'summary-'))
    const controller = new AbortController()
    activeSummaryControllers.set(id, controller)
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, MEDIA_PROCESS_TIMEOUT_MS)
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.once('close', onClose)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    try {
      writeSummaryEvent(res, { type: 'status', phase: 'transcribing' })
      const audioFile = await prepareSummaryAudio(record, tmpDir, controller.signal)
      const transcript = await transcribeAudio(audioFile, asrEndpoint, controller.signal, config)
      if (transcript.segments.length > 0) {
        for (const segment of transcript.segments) {
          writeSummaryEvent(res, { type: 'subtitle', ...segment })
        }
      } else {
        writeSummaryEvent(res, { type: 'subtitle', start: null, end: null, text: transcript.text })
      }
      writeSummaryEvent(res, { type: 'status', phase: 'summarizing' })
      let summary = ''
      await streamChatSummary(record, transcript.text, chatEndpoint, controller.signal, delta => {
        summary += delta
        writeSummaryEvent(res, { type: 'summary_delta', delta })
      }, config)
      writeSummaryEvent(res, { type: 'status', phase: 'chapters' })
      let chapterSummary = ''
      await streamChatSummary(record, transcript.text, chatEndpoint, controller.signal, delta => {
        chapterSummary += delta
        writeSummaryEvent(res, { type: 'chapter_delta', delta })
      }, config, config.chatChapterSystemPrompt)
      writeSummaryEvent(res, { type: 'status', phase: 'mindmap' })
      let mindmap = ''
      await streamChatSummary(record, transcript.text, chatEndpoint, controller.signal, delta => {
        mindmap += delta
        writeSummaryEvent(res, { type: 'mindmap_delta', delta })
      }, config, config.chatMindmapSystemPrompt)
      const saved = saveRecognitionResult(id, transcript, summary, chapterSummary, mindmap, config)
      writeSummaryEvent(res, { type: 'done', updatedAt: saved.updatedAt })
    } catch (error) {
      if (timedOut) {
        writeSummaryEvent(res, { type: 'error', error: { code: 'summary_timeout', detail: null } })
      } else if (!controller.signal.aborted) {
        const payload = toErrorPayload(error)
        logWarning(`summary ${id} failed: ${payload.code}${payload.detail ? ` (${payload.detail})` : ''}`)
        writeSummaryEvent(res, { type: 'error', error: payload })
      }
    } finally {
      clearTimeout(timeout)
      if (activeSummaryControllers.get(id) === controller) activeSummaryControllers.delete(id)
      res.off('close', onClose)
      rmSync(tmpDir, { recursive: true, force: true })
      if (!res.destroyed && !res.writableEnded) res.end()
    }
  }

  function normalizeQuestionHistory(value) {
    if (!Array.isArray(value)) return []
    const turns = []
    let chars = 0
    for (const item of value) {
      if (turns.length >= QUESTION_HISTORY_MAX_TURNS) break
      if (!item || typeof item !== 'object') continue
      const question = typeof item.question === 'string' ? item.question.trim() : ''
      const answer = typeof item.answer === 'string' ? item.answer.trim() : ''
      if (!question || !answer) continue
      const clippedQuestion = question.slice(0, QUESTION_MAX_LENGTH)
      const clippedAnswer = answer.slice(0, QUESTION_ANSWER_MAX_LENGTH)
      if (chars + clippedQuestion.length + clippedAnswer.length > QUESTION_HISTORY_MAX_CHARS) break
      chars += clippedQuestion.length + clippedAnswer.length
      turns.push({ question: clippedQuestion, answer: clippedAnswer })
    }
    return turns
  }

  async function askQuestion(req, res, id) {
    const record = findVideo(id)
    if (!record) throw new AppError('not_found', null, 404)
    const body = await readJsonBody(req)
    const question = typeof body?.question === 'string' ? body.question.trim() : ''
    if (question.length === 0 || question.length > QUESTION_MAX_LENGTH) {
      throw new AppError('bad_request', `question must be 1-${QUESTION_MAX_LENGTH} characters`)
    }
    const saved = readSavedSummary(id)
    const transcript = saved ? buildTranscriptText(saved.subtitles, '') : ''
    if (!transcript.trim()) throw new AppError('question_not_ready', null, 409)
    const history = normalizeQuestionHistory(body?.history)
    const config = effectiveOptions()
    const chatEndpoint = openAIEndpoint(config.chatBaseUrl, '/chat/completions', 'chat_config')
    const controller = new AbortController()
    activeQuestionControllers.add(controller)
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, MEDIA_PROCESS_TIMEOUT_MS)
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.once('close', onClose)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    try {
      await streamChatSummary(record, transcript, chatEndpoint, controller.signal, delta => {
        writeSummaryEvent(res, { type: 'question_delta', delta })
      }, config, config.chatQuestionSystemPrompt, question, history)
      writeSummaryEvent(res, { type: 'done' })
    } catch (error) {
      if (timedOut) {
        writeSummaryEvent(res, { type: 'error', error: { code: 'question_timeout', detail: null } })
      } else if (!controller.signal.aborted) {
        const payload = toErrorPayload(error)
        logWarning(`question ${id} failed: ${payload.code}${payload.detail ? ` (${payload.detail})` : ''}`)
        writeSummaryEvent(res, { type: 'error', error: payload })
      }
    } finally {
      clearTimeout(timeout)
      activeQuestionControllers.delete(controller)
      res.off('close', onClose)
      if (!res.destroyed && !res.writableEnded) res.end()
    }
  }

  // Translation connection fields fall back to chat; its system prompt is independent.
  function translationTarget(config = effectiveOptions()) {
    const pick = (specific, fallback) => (typeof specific === 'string' && specific.trim() ? specific.trim() : fallback)
    const apiKey = pick(config.translateApiKey, config.chatApiKey)
    return {
      endpoint: openAIEndpoint(pick(config.translateBaseUrl, config.chatBaseUrl), '/chat/completions', 'translate_config'),
      apiKey: typeof apiKey === 'string' ? apiKey : '',
      model: pick(config.translateModel, pick(config.chatModel, '')),
      systemPrompt: decodePrompt(config.translateSystemPrompt).trim(),
    }
  }

  function ttsTarget(config = effectiveOptions()) {
    const provider = typeof config.ttsProvider === 'string' && config.ttsProvider.trim()
      ? config.ttsProvider.trim()
      : 'openai'
    if (!TTS_PROVIDERS.has(provider)) throw new AppError('tts_config', 'TTS_PROVIDER 必须是 mimo 或 openai')
    const mimo = provider === 'mimo'
    const configuredBaseUrl = typeof config.ttsBaseUrl === 'string' ? config.ttsBaseUrl.trim() : ''
    const configuredModel = typeof config.ttsModel === 'string' ? config.ttsModel.trim() : ''
    const baseUrl = configuredBaseUrl || (mimo ? DEFAULT_MIMO_BASE_URL : '')
    const model = configuredModel || (mimo ? DEFAULT_MIMO_MODEL : '')
    if (!baseUrl || !model) throw new AppError('tts_config', '请配置 TTS_BASE_URL 与 TTS_MODEL')
    return {
      provider,
      endpoint: openAIEndpoint(baseUrl, mimo ? '/chat/completions' : '/audio/speech', 'tts_config'),
      apiKey: typeof config.ttsApiKey === 'string' ? config.ttsApiKey.trim() : '',
      model,
      voice: (typeof config.ttsVoice === 'string' && config.ttsVoice.trim()) || (mimo ? 'Chloe' : 'alloy'),
      stylePrompt: (typeof config.ttsStylePrompt === 'string' && config.ttsStylePrompt.trim()) || DEFAULT_MIMO_STYLE_PROMPT,
      format: mimo ? 'wav' : 'mp3',
    }
  }

  function applyTestValues(config, model, values) {
    // The form sends every visible field. A cleared ordinary field means
    // "fall back to the environment", just as it does when saved; an empty
    // API key keeps the effective secret, and empty prompts remain explicit.
    if (values && typeof values === 'object' && !Array.isArray(values)) {
      if (model === 'tts' && typeof values.provider === 'string') {
        const nextProvider = values.provider.trim() || options.ttsProvider
        const keepsKey = typeof values.apiKey === 'string' && values.apiKey.trim() !== ''
        if (nextProvider !== config.ttsProvider && !keepsKey) {
          config.ttsApiKey = nextProvider === options.ttsProvider ? options.ttsApiKey : ''
        }
      }
      for (const field of MODEL_SETTING_FIELDS[model]) {
        if (!Object.hasOwn(values, field) || typeof values[field] !== 'string') continue
        if (values[field].trim() === '' && field !== 'apiKey' && !PROMPT_FIELDS.has(field)) {
          config[modelOptionKey(model, field)] = options[modelOptionKey(model, field)] ?? ''
        }
      }
    }
    applyModelOverrides(config, model, values)
  }

  // Checks one provider with the saved settings plus any unsaved form values.
  async function testModel(model, values, chatValues) {
    const config = effectiveOptions()
    // Empty translation fields fall back to the chat card's current draft,
    // not just the last saved chat configuration.
    if (model === 'translate' && chatValues !== undefined) applyTestValues(config, 'chat', chatValues)
    applyTestValues(config, model, values)
    const signal = AbortSignal.timeout(MODEL_TEST_TIMEOUT_MS)
    if (model === 'asr') {
      const name = typeof config.asrModel === 'string' ? config.asrModel.trim() : ''
      if (name === '') throw new AppError('asr_config')
      const endpoint = openAIEndpoint(config.asrBaseUrl, '/audio/transcriptions', 'asr_config')
      const form = new FormData()
      form.append('file', new Blob([silentWavBuffer()], { type: 'audio/wav' }), 'silence.wav')
      form.append('model', name)
      form.append('response_format', asrResponseFormat(resolveAsrType(config.asrType), name, config.asrResponseFormat))
      const prompt = decodePrompt(config.asrPrompt).trim()
      if (prompt) form.append('prompt', prompt)
      let response
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: config.asrApiKey ? { authorization: `Bearer ${config.asrApiKey}` } : {},
          body: form,
          signal,
        })
      } catch (error) {
        if (signal.aborted) throw new AppError('model_test_timeout', null, 504)
        throw new AppError('asr_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
      }
      if (!response.ok) throw await providerError(response, 'asr_failed')
      return { ok: true }
    }
    if (model === 'chat') {
      const name = typeof config.chatModel === 'string' ? config.chatModel.trim() : ''
      if (name === '') throw new AppError('chat_config')
      const endpoint = openAIEndpoint(config.chatBaseUrl, '/chat/completions', 'chat_config')
      let response
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(config.chatApiKey ? { authorization: `Bearer ${config.chatApiKey}` } : {}),
          },
          body: JSON.stringify({
            model: name,
            stream: false,
            temperature: 0,
            messages: [{ role: 'user', content: '请回复：OK' }],
          }),
          signal,
        })
      } catch (error) {
        if (signal.aborted) throw new AppError('model_test_timeout', null, 504)
        throw new AppError('chat_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
      }
      if (!response.ok) throw await providerError(response, 'chat_failed')
      let content = ''
      await readChatCompletion(response, 'chat_failed', delta => { content += delta })
      if (!content.trim()) throw new AppError('chat_empty')
      return { ok: true }
    }
    if (model === 'translate') {
      const target = translationTarget(config)
      if (!target.model) throw new AppError('translate_config')
      let response
      try {
        response = await fetch(target.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: target.model,
            stream: false,
            temperature: 0.2,
            messages: [
              ...(target.systemPrompt ? [{ role: 'system', content: target.systemPrompt }] : []),
              { role: 'user', content: '[1] Hello world.' },
            ],
          }),
          signal,
        })
      } catch (error) {
        if (signal.aborted) throw new AppError('model_test_timeout', null, 504)
        throw new AppError('translate_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
      }
      if (!response.ok) throw await providerError(response, 'translate_failed')
      let content = ''
      await readChatCompletion(response, 'translate_failed', delta => { content += delta })
      if (!content.trim()) throw new AppError('translate_failed', 'translation returned no content', 502)
      return { ok: true }
    }
    const target = ttsTarget(config)
    try {
      await synthesizeSpeech('你好', target, signal)
    } catch (error) {
      if (signal.aborted) throw new AppError('model_test_timeout', null, 504)
      throw error
    }
    return { ok: true }
  }

  function translationBatches(segments) {
    const batches = []
    let current = []
    let chars = 0
    segments.forEach((segment, index) => {
      const length = segment.text.length
      if (current.length > 0 && (current.length >= TRANSLATE_BATCH_SEGMENTS || chars + length > TRANSLATE_BATCH_CHARS)) {
        batches.push(current)
        current = []
        chars = 0
      }
      current.push(index)
      chars += length
    })
    if (current.length > 0) batches.push(current)
    return batches
  }

  // Accepts "[1] 译文", "【1】译文", "1. 译文", "1、译文" and similar line prefixes.
  function parseTranslatedLines(content) {
    const lines = new Map()
    const pattern = /^\s*(?:[-*]\s*)?(?:[\[【(（]\s*(\d{1,4})\s*[\]】)）]|(?:\d{1,4})\s*[:：.、-])\s*(.*?)\s*$/gm
    for (const match of String(content ?? '').matchAll(pattern)) {
      const index = Number(match[1])
      const text = match[2].replace(/^["“”'「』]+|["“”'「』]+$/g, '').trim()
      if (Number.isInteger(index) && index > 0 && text) lines.set(index, text)
    }
    return lines
  }

  async function translateSegments(segments, signal, onTranslated, config = effectiveOptions()) {
    const target = translationTarget(config)
    if (!target.model) throw new AppError('translate_config')
    const source = segments.map(segment => stripSpeakerLabel(segment.text))
    const translated = [...source]
    for (const batch of translationBatches(segments)) {
      const userContent = batch.map(index => `[${index + 1}] ${source[index]}`).join('\n')
      let response
      try {
        response = await fetch(target.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: target.model,
            stream: false,
            temperature: 0.2,
            messages: [
              ...(target.systemPrompt ? [{ role: 'system', content: target.systemPrompt }] : []),
              { role: 'user', content: userContent },
            ],
          }),
          signal,
        })
      } catch (error) {
        if (signal.aborted) throw error
        throw new AppError('translate_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
      }
      if (!response.ok) throw await providerError(response, 'translate_failed')
      let content = ''
      await readChatCompletion(response, 'translate_failed', delta => {
        content += delta
      })
      // Models sometimes wrap the lines in a Markdown code fence.
      const unfenced = content.trim().replace(/^```[a-z]*\s*\n([\s\S]*?)\n```\s*$/i, '$1')
      const lines = parseTranslatedLines(unfenced)
      let recovered = 0
      for (const index of batch) {
        const text = lines.get(index + 1)
        if (text) {
          translated[index] = text
          recovered += 1
        }
      }
      if (recovered === 0) throw new AppError('translate_failed', 'translation did not keep the numbered lines', 502)
      for (const index of batch) onTranslated(index, translated[index])
    }
    return translated
  }

  // Splits translated text into speech requests, keeping each request well under provider input limits.
  function speechUnits(texts) {
    const units = []
    for (const text of texts) {
      const trimmed = text.trim()
      if (!trimmed) continue
      if (trimmed.length <= SPEECH_CHUNK_CHARS) {
        units.push(trimmed)
        continue
      }
      const pieces = trimmed.match(/[^。！？!?.\n]+[。！？!?.\n]*\s*/g) || [trimmed]
      let buffer = ''
      for (const piece of pieces) {
        if (buffer && buffer.length + piece.length > SPEECH_CHUNK_CHARS) {
          units.push(buffer.trim())
          buffer = ''
        }
        buffer += piece
      }
      if (buffer.trim()) units.push(buffer.trim())
    }
    const chunkPattern = new RegExp(`[\\s\\S]{1,${SPEECH_CHUNK_CHARS}}`, 'g')
    const sized = units.flatMap(unit => (unit.length > SPEECH_CHUNK_CHARS ? unit.match(chunkPattern) : [unit]))
    return sized.length > 0 ? sized : null
  }

  function decodeMimoAudio(payload) {
    const encoded = payload?.choices?.[0]?.message?.audio?.data
    if (typeof encoded !== 'string' || encoded.trim() === '') {
      throw new AppError('tts_failed', 'MiMO returned no audio.data', 502)
    }
    let base64 = encoded.trim().replace(/^data:[^,]*;base64,/i, '').replace(/\s/g, '')
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
      throw new AppError('tts_failed', 'MiMO audio.data is not valid base64', 502)
    }
    base64 = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const audio = Buffer.from(base64, 'base64')
    if (audio.length === 0) throw new AppError('tts_failed', 'MiMO returned an empty audio file', 502)
    return audio
  }

  async function synthesizeSpeech(text, target, signal) {
    const mimo = target.provider === 'mimo'
    let response
    try {
      response = await fetch(target.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(target.apiKey
            ? mimo ? { 'api-key': target.apiKey } : { authorization: `Bearer ${target.apiKey}` }
            : {}),
        },
        body: JSON.stringify(mimo ? {
          model: target.model,
          messages: [
            { role: 'user', content: target.stylePrompt },
            { role: 'assistant', content: text },
          ],
          audio: { format: 'wav', voice: target.voice },
        } : {
          model: target.model,
          input: text,
          voice: target.voice,
          response_format: 'mp3',
        }),
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new AppError('tts_failed', cleanDetail(error instanceof Error ? error.message : String(error)), 502)
    }
    if (!response.ok) throw await providerError(response, 'tts_failed')
    if (mimo) {
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new AppError('tts_failed', 'MiMO returned invalid JSON', 502)
      }
      return decodeMimoAudio(payload)
    }
    // Compatible services sometimes report failures with HTTP 200 and a JSON body.
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      const payload = await response.json().catch(() => null)
      throw new AppError('tts_failed', cleanDetail(payload?.error?.message ?? payload?.message ?? 'TTS returned JSON instead of audio'), 502)
    }
    const audio = Buffer.from(await response.arrayBuffer())
    if (audio.length === 0) throw new AppError('tts_failed', 'TTS returned an empty audio file', 502)
    return audio
  }

  // Normalizes every clip to the same PCM format, then joins them with short pauses.
  async function assembleSpeech(tmpDir, count, signal, format = 'mp3') {
    const ffmpeg = findFfmpeg()
    if (!ffmpeg) throw new AppError('ffmpeg_required', '中文配音需要 ffmpeg 拼接音频')
    const processOptions = {
      maxBuffer: 1024 * 1024,
      errorCode: 'dub_assembly_failed',
      timeoutMs: MEDIA_PROCESS_TIMEOUT_MS,
      signal,
    }
    const gap = path.join(tmpDir, 'gap.wav')
    await runProcess(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(SPEECH_GAP_SECONDS),
      '-c:a', 'pcm_s16le', gap,
    ], processOptions)
    const entries = []
    for (let index = 0; index < count; index += 1) {
      const stem = `speech-${String(index).padStart(5, '0')}`
      const wav = path.join(tmpDir, `${stem}-normalized.wav`)
      await runProcess(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', path.join(tmpDir, `${stem}.${format}`), '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', wav,
      ], processOptions)
      if (index > 0) entries.push(`file '${gap}'`)
      entries.push(`file '${wav}'`)
    }
    const listFile = path.join(tmpDir, 'concat.txt')
    writeFileSync(listFile, `${entries.join('\n')}\n`, 'utf8')
    const output = path.join(tmpDir, 'dub.mp3')
    await runProcess(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-codec:a', 'libmp3lame', '-q:a', '2', output,
    ], processOptions)
    if (!existsSync(output) || statSync(output).size === 0) {
      throw new AppError('dub_assembly_failed', 'ffmpeg finished without an MP3 file')
    }
    return output
  }

  async function dubItem(req, res, id, refresh = false) {
    const requested = findVideo(id)
    if (!requested) throw new AppError('not_found', null, 404)
    // Re-dubbing a derived item refreshes that item from its original media instead of
    // creating a dub-dub-* chain. Orphaned derived items can still be dubbed normally.
    const original = requested.type === 'audio' && id.startsWith('dub-') ? findVideo(id.slice(4)) : null
    const record = original ?? requested
    const dubId = original ? id : `dub-${record.id}`
    const lockIds = new Set([id, record.id, dubId])
    if ([...lockIds].some(lockId => activeDubControllers.has(lockId))) throw new AppError('dub_active', null, 409)
    const existing = findVideo(dubId)
    if (existing && !refresh) {
      sendJson(res, 200, { audio: publicVideo(existing), existing: true })
      return
    }
    // Validate every provider before streaming so configuration problems surface as JSON errors.
    const config = effectiveOptions()
    const tts = ttsTarget(config)
    translationTarget(config)
    const asrEndpoint = openAIEndpoint(config.asrBaseUrl, '/audio/transcriptions', 'asr_config')
    const dirs = dirsOf()
    const tmpDir = mkdtempSync(path.join(dirs.tmp, 'dub-'))
    const controller = new AbortController()
    for (const lockId of lockIds) activeDubControllers.set(lockId, controller)
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, MEDIA_PROCESS_TIMEOUT_MS)
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.once('close', onClose)
    const createdFiles = []
    let saved = false
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    const replacedFiles = []
    const backupExisting = file => {
      if (!existsSync(file)) return
      const backup = path.join(tmpDir, `backup-${replacedFiles.length}`)
      renameSync(file, backup)
      replacedFiles.push({ file, backup })
    }
    try {
      writeSummaryEvent(res, { type: 'status', phase: 'transcribing' })
      let segments = null
      try {
        const savedSummary = readSavedSummary(record.id)
        if (savedSummary && savedSummary.subtitles.length > 0) segments = savedSummary.subtitles
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'summary_corrupt') throw error
      }
      if (!segments) {
        const audioFile = await prepareSummaryAudio(record, tmpDir, controller.signal)
        const transcript = await transcribeAudio(audioFile, asrEndpoint, controller.signal, config)
        segments = transcript.segments.length > 0
          ? transcript.segments
          : [{ start: null, end: null, text: transcript.text }]
      }
      for (const segment of segments) writeSummaryEvent(res, { type: 'subtitle', ...segment })

      writeSummaryEvent(res, { type: 'status', phase: 'translating' })
      const translated = await translateSegments(segments, controller.signal, (index, text) => {
        writeSummaryEvent(res, { type: 'translation', index, text })
      }, config)
      const units = speechUnits(translated)
      if (!units) throw new AppError('translate_failed', 'nothing to synthesize', 502)

      writeSummaryEvent(res, { type: 'status', phase: 'synthesizing', total: units.length })
      let done = 0
      await mapWithConcurrency(units, SPEECH_CONCURRENCY, async (text, index) => {
        const audio = await synthesizeSpeech(text, tts, controller.signal)
        writeFileSync(path.join(tmpDir, `speech-${String(index).padStart(5, '0')}.${tts.format}`), audio)
        done += 1
        writeSummaryEvent(res, { type: 'speech', done, total: units.length })
      })

      writeSummaryEvent(res, { type: 'status', phase: 'assembling' })
      const output = await assembleSpeech(tmpDir, units.length, controller.signal, tts.format)
      if (controller.signal.aborted) throw new AppError('summary_aborted')
      const filename = `videos/${dubId}.mp3`
      const target = resolveInside(dirs.root, filename)
      if (!existing && existsSync(target)) throw new AppError('file_exists', null, 409)
      if (existing) backupExisting(target)
      await storeTemporaryFile(output, target)
      createdFiles.push(target)
      const thumbnail = await copyThumbnail(record, dubId, createdFiles)
      if (controller.signal.aborted) throw new AppError('summary_aborted')
      backupExisting(summaryPath(dubId))
      backupExisting(chineseSubtitlePath(dubId))
      saveChineseDubSubtitles(dubId, record.id, segments, translated, config, createdFiles)
      const dubRecord = {
        id: dubId,
        type: 'audio',
        title: `${record.title}（中文配音）`,
        channel: record.channel ?? null,
        duration: null,
        size: statSync(target).size,
        mime: 'audio/mpeg',
        url: record.url,
        filename,
        thumbnail,
        createdAt: new Date().toISOString(),
      }
      const library = readLibrary()
      writeLibrary(existing
        ? library.map(candidate => candidate.id === dubId ? dubRecord : candidate)
        : [...library, dubRecord])
      saved = true
      writeSummaryEvent(res, { type: 'done', audio: publicVideo(dubRecord), existing: false })
    } catch (error) {
      if (!saved) {
        for (const file of createdFiles) {
          try { rmSync(file, { force: true }) } catch { /* best effort */ }
        }
        for (const { file, backup } of replacedFiles.reverse()) {
          try { renameSync(backup, file) } catch { /* best effort */ }
        }
      }
      if (timedOut) {
        writeSummaryEvent(res, { type: 'error', error: { code: 'dub_timeout', detail: null } })
      } else if (!controller.signal.aborted) {
        const payload = toErrorPayload(error)
        logWarning(`dub ${id} failed: ${payload.code}${payload.detail ? ` (${payload.detail})` : ''}`)
        writeSummaryEvent(res, { type: 'error', error: payload })
      }
    } finally {
      clearTimeout(timeout)
      for (const lockId of lockIds) {
        if (activeDubControllers.get(lockId) === controller) activeDubControllers.delete(lockId)
      }
      res.off('close', onClose)
      rmSync(tmpDir, { recursive: true, force: true })
      if (!res.destroyed && !res.writableEnded) res.end()
    }
  }

  async function handleApi(req, res, url) {
    const segments = url.pathname.slice(API_PREFIX.length).split('/').filter(Boolean)

    if (req.method === 'GET' && url.pathname === '/api/settings') {
      sendJson(res, 200, settingsSnapshot())
      return
    }

    if (req.method === 'PUT' && url.pathname === '/api/settings') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const body = await readJsonBody(req, SETTINGS_BODY_LIMIT)
      const stored = readStoredSettings()
      const models = mergeStoredSettings(stored.models, body.models ?? {}, options.ttsProvider)
      const download = mergeStoredDownloadSettings(stored.download, body.download)
      writeStoredSettings({ models, download })
      sendJson(res, 200, settingsSnapshot())
      pump()
      return
    }

    if (req.method === 'DELETE' && url.pathname === '/api/settings') {
      writeStoredSettings({ models: {}, download: {} })
      sendJson(res, 200, settingsSnapshot())
      pump()
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/settings/test') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const body = await readJsonBody(req, SETTINGS_BODY_LIMIT)
      if (typeof body.model !== 'string' || !Object.hasOwn(MODEL_SETTING_FIELDS, body.model)) {
        throw new AppError('bad_request', 'settings.model is invalid')
      }
      sendJson(res, 200, await testModel(body.model, body.values, body.chatValues))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/channels') {
      const channels = readChannels()
      const avatarsPending = channels.some(channel => channel.avatar === undefined)
        && startChannelAvatarBackfill(channels)
      sendJson(res, 200, { channels, cloudConfigured: cloudChannelsConfigured(), avatarsPending })
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/channels/sync') {
      sendJson(res, 200, await syncChannelsWithCloud())
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/channels') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const result = await addChannel(await readJsonBody(req))
      sendJson(res, result.existing ? 200 : 201, result)
      return
    }

    if (req.method === 'GET' && segments.length === 3 && segments[0] === 'channels' && segments[2] === 'videos') {
      const key = decodeSegment(segments[1])
      const channel = readChannels().find(candidate => candidate.key === key)
      if (!channel) throw new AppError('not_found', null, 404)
      sendJson(res, 200, await channelVideosResponse(channel, url.searchParams.get('refresh') === '1'))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/channel-thumbnail') {
      await sendChannelThumbnail(res, url.searchParams.get('url'))
      return
    }

    if (req.method === 'DELETE' && segments.length === 2 && segments[0] === 'channels') {
      const key = decodeSegment(segments[1])
      sendJson(res, 200, removeChannel(key))
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/upload') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AppError('invalid_json')
      const { id } = await readJsonBody(req)
      sendJson(res, 200, await uploadItem(id))
      return
    }

    if (req.method === 'GET' && segments.length === 1 && segments[0] === 'videos') {
      sendJson(res, 200, { videos: listVideos() })
      return
    }
    if (req.method === 'GET' && segments.length === 1 && segments[0] === 'search') {
      sendJson(res, 200, searchLibrary(url.searchParams.get('q'), url.searchParams.get('type')))
      return
    }
    if (req.method === 'POST' && segments.length === 1 && segments[0] === 'download') {
      const body = await readJsonBody(req)
      const result = startDownload(body.url, body.type, body)
      sendJson(res, 200, result)
      return
    }
    if (req.method === 'GET' && segments.length === 1 && segments[0] === 'jobs') {
      pruneJobs()
      const list = [...jobs.values()]
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
        .map(publicJob)
      sendJson(res, 200, { jobs: list })
      return
    }
    if (req.method === 'POST' && segments.length === 3 && segments[0] === 'jobs' && segments[2] === 'dismiss') {
      const id = decodeSegment(segments[1])
      const job = jobs.get(id)
      if (!job) throw new AppError('not_found', null, 404)
      if (job.status === 'queued' || job.status === 'running') {
        throw new AppError('job_active', null, 409)
      }
      jobs.delete(id)
      sendJson(res, 200, { dismissed: true })
      return
    }
    if (req.method === 'POST' && segments.length === 1 && segments[0] === 'delete') {
      const body = await readJsonBody(req)
      const ids = Array.isArray(body.ids)
        ? body.ids.filter(id => typeof id === 'string' && id.length > 0)
        : []
      if (ids.length === 0) throw new AppError('nothing_selected')
      const deleted = deleteVideos(ids)
      sendJson(res, 200, { deleted })
      return
    }
    if (req.method === 'POST' && segments.length === 3 && segments[0] === 'videos' && segments[2] === 'summary') {
      await summarizeItem(req, res, decodeSegment(segments[1]))
      return
    }
    if (req.method === 'GET' && segments.length === 3 && segments[0] === 'videos' && segments[2] === 'summary') {
      const id = decodeSegment(segments[1])
      if (!findVideo(id)) throw new AppError('not_found', null, 404)
      const saved = readSavedSummary(id)
      if (!saved) throw new AppError('not_found', null, 404)
      sendJson(res, 200, saved)
      return
    }
    if (req.method === 'POST' && segments.length === 3 && segments[0] === 'videos' && segments[2] === 'question') {
      await askQuestion(req, res, decodeSegment(segments[1]))
      return
    }
    if (req.method === 'POST' && segments.length === 3 && segments[0] === 'videos' && segments[2] === 'audio') {
      await convertVideoToAudio(req, res, decodeSegment(segments[1]))
      return
    }
    if (req.method === 'POST' && segments.length === 3 && segments[0] === 'videos' && segments[2] === 'dub') {
      await dubItem(req, res, decodeSegment(segments[1]), url.searchParams.get('refresh') === '1')
      return
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && segments.length === 3 && segments[0] === 'videos') {
      const videoId = decodeSegment(segments[1])
      const record = findVideo(videoId)
      if (!record) throw new AppError('not_found', null, 404)
      if (segments[2] === 'stream') {
        streamVideo(req, res, record)
        return
      }
      if (segments[2] === 'thumbnail') {
        sendThumbnail(req, res, record)
        return
      }
    }
    throw new AppError('not_found', null, 404)
  }

  async function handler(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendHealth(res)
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/import') {
        await importItem(req, res)
        return
      }
      if ((req.method === 'POST' || req.method === 'DELETE') && url.pathname === '/api/channel-import') {
        await importChannel(req, res)
        return
      }
      if (!isAuthorized(req, res)) return
      if (url.pathname.startsWith(API_PREFIX)) {
        await handleApi(req, res, url)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: { code: 'method_not_allowed', detail: 'only GET and HEAD are supported' } }, { allow: 'GET, HEAD' })
        return
      }
      serveStatic(req, res, url.pathname)
    } catch (error) {
      const payload = toErrorPayload(error)
      const status = error instanceof AppError ? error.status : 500
      if (status >= 500) logWarning(`request failed: ${payload.code}${payload.detail ? ` (${payload.detail})` : ''}`)
      if (res.headersSent) {
        res.destroy()
        return
      }
      sendJson(res, status, { error: payload })
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    queue.length = 0
    for (const child of activeChildren) {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }
    activeChildren.clear()
    for (const controller of activeSummaryControllers.values()) controller.abort()
    activeSummaryControllers.clear()
    for (const controller of activeConversionControllers.values()) controller.abort()
    activeConversionControllers.clear()
    for (const controller of activeQuestionControllers) controller.abort()
    activeQuestionControllers.clear()
    searchCache.clear()
    searchCacheChars = 0
    channelFeedCache.clear()
    channelFeedRequests.clear()
    channelIdCache.clear()
    channelDirectCooldown.clear()
    channelAvatarAttempts.clear()
  }

  return { handler, dispose, options }
}

/**
 * Start the HTTP listener.
 * @param {object} [overrides] - configuration overrides.
 */
export async function startServer(overrides = {}) {
  const app = createApp(overrides)
  const server = createServer(app.handler)
  server.requestTimeout = 3600000
  const { host, port } = app.options
  await new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  }).catch(error => {
    app.dispose()
    throw error
  })
  const address = server.address()
  const actualPort = address && typeof address === 'object' ? address.port : port
  const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host
  return {
    app,
    server,
    host,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`,
    async close() {
      app.dispose()
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
        }, 1000)
        timer.unref?.()
        server.close(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}

const isMain = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  startServer().then(async result => {
    console.log(`[youtube-library] listening on ${result.url}`)
    let shuttingDown = false
    const shutdown = async () => {
      if (shuttingDown) return
      shuttingDown = true
      try {
        await result.close()
        process.exit(0)
      } catch (error) {
        console.error('[youtube-library] shutdown failed:', error)
        process.exit(1)
      }
    }
    process.on('SIGINT', () => { void shutdown() })
    process.on('SIGTERM', () => { void shutdown() })
  }).catch(error => {
    console.error('[youtube-library] failed to start:', error)
    process.exit(1)
  })
}
