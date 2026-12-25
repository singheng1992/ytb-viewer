/**
 * Latest uploads of a favorite channel, fetched without any platform login.
 *
 * Both platforms publish public endpoints that need neither an account nor an
 * API key:
 *
 * - YouTube serves an Atom feed of the newest uploads of every channel at
 *   `https://www.youtube.com/feeds/videos.xml?channel_id=UC…`. A favorite that
 *   only stores an @handle, a `/c/` name, or a `/user/` name is resolved to its
 *   channel ID by reading the channel page once.
 * - Bilibili lists the archives of a space at
 *   `https://api.bilibili.com/x/series/recArchivesByKeywords?mid=…&keywords=&ps=10`,
 *   which needs none of the wbi signature that the `/x/space/wbi/…` endpoints
 *   require. The endpoint rate-limits by IP, so `index.js` keeps `yt-dlp`
 *   (which carries the proxy and cookie settings of `YTDLP_ARGS`) as a fallback.
 *
 * Requests only ever go to the hosts named here, optionally through the same
 * HTTP proxy that `yt-dlp` uses. Nothing in this module reads user input beyond
 * the channel key and the validated channel record.
 */

import http from 'node:http'
import https from 'node:https'

export const CHANNEL_FEED_LIMIT = 10

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com'])
const YOUTUBE_CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const BILIBILI_VIDEO_ID = /^BV[A-Za-z0-9]{10}$/
const BILIBILI_UID = /^[1-9]\d{0,19}$/
const THUMBNAIL_HOST = /(^|\.)(ytimg|hdslb|ggpht|googleusercontent)\.com$/
const THUMBNAIL_TYPES = /^image\/(jpeg|png|webp|gif|avif)$/i
const MAX_REDIRECTS = 4
const DEFAULT_TIMEOUT_MS = 10_000

function bareHost(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

function cleanTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
}

function toCount(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : null
}

function toDuration(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : null
}

// Accepts a Unix timestamp in seconds or any string `Date` understands.
function toIso(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    const fromSeconds = new Date(value * 1000)
    return Number.isNaN(fromSeconds.getTime()) ? null : fromSeconds.toISOString()
  }
  if (typeof value !== 'string' || value.trim() === '') return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    switch (entity) {
      case 'amp': return '&'
      case 'lt': return '<'
      case 'gt': return '>'
      case 'quot': return '"'
      case 'apos': return "'"
      default: {
        const hexadecimal = entity.startsWith('#x')
        const code = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10)
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
      }
    }
  })
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)))
}

function httpError(message, status) {
  const error = new Error(message)
  error.status = status
  // Rate limiting and server errors are temporary: the next request may
  // succeed without any change.
  error.transient = status === 412 || status === 429 || status >= 500
  return error
}

/**
 * Parse an HTTP(S) proxy URL. Only plain HTTP proxies are supported; anything
 * else (SOCKS, HTTPS proxies) returns `null` so the caller falls back to yt-dlp.
 */
export function parseProxyUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || url.hostname === '') return null
  const decode = text => {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }
  return {
    host: bareHost(url.hostname),
    port: Number(url.port) || 80,
    username: decode(url.username),
    password: decode(url.password),
  }
}

function proxyAuthorization(proxy) {
  if (proxy.username === '' && proxy.password === '') return null
  return `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64')}`
}

function readStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let finished = false
    const fail = error => {
      if (finished) return
      finished = true
      reject(error)
    }
    stream.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        fail(new Error(`response exceeded ${String(maxBytes)} bytes`))
        stream.destroy()
        return
      }
      chunks.push(chunk)
    })
    stream.on('end', () => {
      if (finished) return
      finished = true
      resolve(Buffer.concat(chunks))
    })
    stream.on('error', fail)
    stream.on('close', () => fail(new Error('response closed before it ended')))
  })
}

async function readWebBody(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error(`response exceeded ${String(maxBytes)} bytes`)
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks)
}

async function requestDirect(url, { timeoutMs, maxBytes, headers }) {
  const response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
  const buffer = await readWebBody(response, maxBytes)
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', buffer }
}

// HTTPS through an HTTP proxy: open a CONNECT tunnel, then speak TLS on it.
function requestThroughProxy(url, proxy, { timeoutMs, maxBytes, headers }) {
  return new Promise((resolve, reject) => {
    let settled = false
    let connect = null
    let request = null
    let tunnel = null
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        try { connect?.destroy() } catch { /* already gone */ }
        try { request?.destroy() } catch { /* already gone */ }
        try { tunnel?.destroy() } catch { /* already gone */ }
        reject(error)
        return
      }
      resolve(value)
    }
    const timer = setTimeout(() => {
      finish(new Error(`request timed out after ${String(timeoutMs)} ms`))
    }, timeoutMs)
    const target = `${url.hostname}:${url.port || '443'}`
    const connectHeaders = { host: target }
    const authorization = proxyAuthorization(proxy)
    if (authorization) connectHeaders['proxy-authorization'] = authorization
    connect = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: target,
      headers: connectHeaders,
      agent: false,
    })
    connect.on('connect', (response, socket) => {
      tunnel = socket
      if (settled) {
        socket.destroy()
        return
      }
      if (response.statusCode !== 200) {
        finish(new Error(`proxy refused CONNECT with HTTP ${String(response.statusCode)}`))
        return
      }
      request = https.request({
        host: bareHost(url.hostname),
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { ...headers, host: url.host },
        servername: bareHost(url.hostname),
        socket,
        agent: false,
      }, message => {
        readStream(message, maxBytes).then(
          buffer => finish(null, {
            status: message.statusCode ?? 0,
            contentType: message.headers['content-type'] ?? '',
            location: message.headers.location ?? null,
            buffer,
          }),
          finish,
        )
      })
      request.on('error', finish)
      request.end()
    })
    connect.on('response', message => {
      message.resume()
      finish(new Error(`proxy refused CONNECT with HTTP ${String(message.statusCode ?? 0)}`))
    })
    connect.on('error', finish)
    connect.end()
  })
}

async function requestWithProxy(url, proxy, options) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await requestThroughProxy(current, proxy, options)
    if (response.status < 300 || response.status >= 400 || typeof response.location !== 'string') {
      return response
    }
    const next = new URL(response.location, current)
    if (next.protocol !== 'https:' || next.username || next.password) {
      throw new Error('proxy redirect points at an unsupported location')
    }
    current = next
  }
  throw new Error('too many redirects')
}

/**
 * Fetch a URL and return its status, content type, and body bytes.
 * @param {string} target - absolute http(s) URL.
 * @param {object} [options] - `proxy`, `timeoutMs`, `maxBytes`, and `headers`.
 */
export async function fetchResource(target, options = {}) {
  const { proxy = null, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = 4 * 1024 * 1024, headers = {} } = options
  let url
  try {
    url = new URL(target)
  } catch {
    throw new Error('invalid request URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('unsupported request protocol')
  if (url.username || url.password) throw new Error('credentials are not allowed in request URLs')
  if (proxy && url.protocol === 'https:') return requestWithProxy(url, proxy, { timeoutMs, maxBytes, headers })
  return requestDirect(url, { timeoutMs, maxBytes, headers })
}

export async function fetchText(target, options) {
  const response = await fetchResource(target, options)
  return { status: response.status, contentType: response.contentType, text: response.buffer.toString('utf8') }
}

function requestHeaders(extra = {}) {
  return { 'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.8', ...extra }
}

/** Only the thumbnail hosts of YouTube and Bilibili may be proxied. */
export function isAllowedThumbnailUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return THUMBNAIL_HOST.test(url.hostname.toLowerCase())
}

/**
 * Fetch a channel thumbnail for the browser, which cannot load remote images
 * under the page's content security policy.
 */
export async function fetchChannelThumbnail(target, context = {}) {
  if (!isAllowedThumbnailUrl(target)) throw new Error('thumbnail host is not allowed')
  const fetch = context.fetchResource ?? fetchResource
  const { hostname } = new URL(target)
  // Bilibili refuses images that are hot-linked from another site.
  const referer = THUMBNAIL_HOST.test(hostname) && hostname.toLowerCase().endsWith('hdslb.com')
    ? { referer: 'https://www.bilibili.com/' }
    : {}
  const response = await fetch(target, {
    proxy: context.proxy ?? null,
    timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: context.maxBytes ?? 3 * 1024 * 1024,
    headers: requestHeaders({ accept: 'image/*', ...referer }),
  })
  if (response.status !== 200) throw httpError(`thumbnail host returned HTTP ${String(response.status)}`, response.status)
  if (!THUMBNAIL_TYPES.test(response.contentType.split(';')[0].trim())) {
    throw new Error(`thumbnail host returned ${response.contentType || 'an unknown content type'}`)
  }
  return response
}

/** Read a channel's own `UC…` ID from its YouTube page. */
export function extractYouTubeChannelId(html) {
  const source = String(html ?? '')
  const patterns = [
    /"externalId":"(UC[A-Za-z0-9_-]{22})"/,
    /<meta itemprop="identifier" content="(UC[A-Za-z0-9_-]{22})"/,
    /channel_id=(UC[A-Za-z0-9_-]{22})/,
    /"channelId":"(UC[A-Za-z0-9_-]{22})"/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(source)
    if (match) return match[1]
  }
  return null
}

/** Whether a value is a canonical `UC…` channel ID. */
export function isYouTubeChannelId(value) {
  return typeof value === 'string' && YOUTUBE_CHANNEL_ID.test(value)
}

/** Channel name and avatar from a YouTube channel page. */
export function parseYouTubeChannelPage(html) {
  const source = String(html ?? '')
  const meta = property => decodeXml(
    new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(source)?.[1] ?? '',
  ).trim()
  const picture = meta('og:image')
  return {
    channelId: extractYouTubeChannelId(source),
    name: cleanTitle(meta('og:title')),
    // The page advertises a 900px avatar; the list only needs a small one.
    avatar: isAllowedThumbnailUrl(picture) ? picture.replace(/=s\d+/, '=s176') : null,
  }
}

/** Channel name and avatar from the public card of a Bilibili space. */
export function parseBilibiliCard(payload) {
  const card = payload?.data?.card
  if (!payload || typeof payload !== 'object' || payload.code !== 0 || !card || typeof card !== 'object') {
    throw new Error(bilibiliApiError(payload))
  }
  const picture = typeof card.face === 'string' ? card.face.replace(/^http:\/\//i, 'https://') : null
  return {
    name: cleanTitle(card.name),
    avatar: picture && isAllowedThumbnailUrl(picture) ? picture : null,
  }
}

/** Uploader of a Bilibili video, used when the space card is rate-limited. */
export function parseBilibiliOwner(payload) {
  const owner = payload?.data?.owner
  if (!payload || typeof payload !== 'object' || payload.code !== 0 || !owner || typeof owner !== 'object') {
    throw new Error(bilibiliApiError(payload))
  }
  const picture = typeof owner.face === 'string' ? owner.face.replace(/^http:\/\//i, 'https://') : null
  return {
    name: cleanTitle(owner.name),
    avatar: picture && isAllowedThumbnailUrl(picture) ? picture : null,
  }
}

/** Parse the Atom feed of a YouTube channel into newest-first video records. */
export function parseYouTubeFeed(xml, limit = CHANNEL_FEED_LIMIT) {
  const videos = []
  const seen = new Set()
  for (const match of String(xml ?? '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const block = match[1]
    const id = /<yt:videoId>([^<]*)<\/yt:videoId>/.exec(block)?.[1].trim() ?? ''
    if (!YOUTUBE_VIDEO_ID.test(id) || seen.has(id)) continue
    seen.add(id)
    const picture = /<media:thumbnail[^>]*\surl="([^"]*)"/.exec(block)?.[1]
    const thumbnail = picture ? decodeXml(picture) : null
    videos.push({
      id,
      title: cleanTitle(decodeXml(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? '')) || id,
      url: `https://www.youtube.com/watch?v=${id}`,
      duration: null,
      publishedAt: toIso(/<published>([^<]*)<\/published>/.exec(block)?.[1].trim()),
      views: toCount(/<media:statistics[^>]*\sviews="(\d+)"/.exec(block)?.[1]),
      thumbnail: thumbnail && isAllowedThumbnailUrl(thumbnail) ? thumbnail : null,
    })
  }
  return videos.slice(0, Math.max(0, limit))
}

/** Parse the archive list of a Bilibili space into newest-first video records. */
export function parseBilibiliArchives(payload, limit = CHANNEL_FEED_LIMIT) {
  const archives = payload?.data?.archives
  if (!payload || typeof payload !== 'object' || payload.code !== 0 || !Array.isArray(archives)) {
    throw new Error(bilibiliApiError(payload))
  }
  const videos = []
  const seen = new Set()
  for (const archive of archives) {
    if (!archive || typeof archive !== 'object') continue
    const id = typeof archive.bvid === 'string' ? archive.bvid.trim() : ''
    if (!BILIBILI_VIDEO_ID.test(id) || seen.has(id)) continue
    seen.add(id)
    const picture = typeof archive.pic === 'string' ? archive.pic.replace(/^http:\/\//i, 'https://') : null
    videos.push({
      id,
      title: cleanTitle(archive.title) || id,
      url: `https://www.bilibili.com/video/${id}`,
      duration: toDuration(archive.duration),
      publishedAt: toIso(archive.pubdate),
      views: toCount(archive.stat?.view),
      thumbnail: picture && isAllowedThumbnailUrl(picture) ? picture : null,
    })
  }
  // The API already returns the newest first; sorting keeps that promise even
  // when a pinned or recommended archive is mixed in.
  videos.sort((left, right) => (Date.parse(right.publishedAt ?? '') || 0) - (Date.parse(left.publishedAt ?? '') || 0))
  return videos.slice(0, Math.max(0, limit))
}

function pickThumbnail(entry) {
  const candidates = Array.isArray(entry.thumbnails)
    ? entry.thumbnails.filter(candidate => candidate && isAllowedThumbnailUrl(candidate.url))
    : []
  if (candidates.length === 0) return null
  candidates.sort((left, right) => (Number(right.width) || 0) - (Number(left.width) || 0))
  return candidates[0].url
}

/** Parse the flat playlist that `yt-dlp --flat-playlist --dump-single-json` prints. */
export function parseYtDlpEntries(payload, platform, limit = CHANNEL_FEED_LIMIT) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : []
  const bilibili = platform === 'bilibili'
  const videos = []
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!(bilibili ? BILIBILI_VIDEO_ID : YOUTUBE_VIDEO_ID).test(id) || seen.has(id)) continue
    seen.add(id)
    videos.push({
      id,
      title: cleanTitle(entry.title) || id,
      url: bilibili ? `https://www.bilibili.com/video/${id}` : `https://www.youtube.com/watch?v=${id}`,
      duration: toDuration(entry.duration),
      publishedAt: toIso(entry.timestamp ?? entry.release_timestamp ?? null),
      views: toCount(entry.view_count),
      thumbnail: pickThumbnail(entry)
        ?? (bilibili ? null : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`),
    })
  }
  return videos.slice(0, Math.max(0, limit))
}

/** Fill the bare IDs of a yt-dlp Bilibili listing with the public video details. */
export function mergeBilibiliDetails(videos, details) {
  return videos.map(video => {
    const detail = details instanceof Map ? details.get(video.id) : null
    if (!detail) return video
    return {
      ...video,
      title: detail.title || video.title,
      duration: detail.duration ?? video.duration,
      publishedAt: detail.publishedAt ?? video.publishedAt,
      views: detail.views ?? video.views,
      thumbnail: detail.thumbnail ?? video.thumbnail,
    }
  })
}

function youtubeChannelPageUrl(channel) {
  let url
  try {
    url = new URL(channel?.url)
  } catch {
    throw new Error('invalid YouTube channel URL')
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password) {
    throw new Error('unsupported YouTube channel host')
  }
  return url.href
}

function bilibiliApiError(payload) {
  const object = payload && typeof payload === 'object' ? payload : {}
  const reason = typeof object.message === 'string' ? object.message : 'unexpected response'
  return `Bilibili API answered ${String(object.code ?? 'no code')}: ${reason}`
}

function bilibiliUid(channel) {
  const uid = typeof channel?.key === 'string' && channel.key.startsWith('bilibili:')
    ? channel.key.slice('bilibili:'.length)
    : ''
  if (!BILIBILI_UID.test(uid)) throw new Error('invalid Bilibili UID')
  return uid
}

function feedContext(context) {
  return {
    fetch: context.fetchText ?? fetchText,
    proxy: context.proxy ?? null,
    timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    retryDelayMs: context.retryDelayMs ?? 1500,
  }
}

// Busy platforms answer 412, 429, or 5xx now and then. Bilibili draws the 412
// at random for anonymous clients (roughly one request in two from some
// networks), so its archive list gets several cheap attempts.
async function fetchWithRetry(fetch, url, request, retryDelayMs) {
  const retryable = status => status === 412 || status === 429 || status >= 500
  const attempts = Math.max(1, request.attempts ?? 2)
  let response = await fetch(url, request)
  for (let attempt = 1; attempt < attempts && retryable(response.status); attempt += 1) {
    await delay(retryDelayMs)
    response = await fetch(url, request)
  }
  return response
}

/** Channel name and avatar from a YouTube channel page. */
export async function fetchYouTubeChannelProfile(channel, context = {}) {
  const { fetch, proxy, timeoutMs, retryDelayMs } = feedContext(context)
  const page = await fetchWithRetry(fetch, youtubeChannelPageUrl(channel), {
    proxy,
    timeoutMs,
    maxBytes: 8 * 1024 * 1024,
    headers: requestHeaders(),
  }, retryDelayMs)
  if (page.status !== 200) throw httpError(`YouTube channel page returned HTTP ${String(page.status)}`, page.status)
  const profile = parseYouTubeChannelPage(page.text)
  if (profile.name === '' && profile.avatar === null) {
    throw new Error('YouTube channel page did not expose a channel name or avatar')
  }
  return profile
}

/** Channel name and avatar from the public card of a Bilibili space. */
export async function fetchBilibiliChannelProfile(channel, context = {}) {
  const { fetch, proxy, timeoutMs, retryDelayMs } = feedContext(context)
  const uid = bilibiliUid(channel)
  const response = await fetchWithRetry(fetch, `https://api.bilibili.com/x/web-interface/card?mid=${uid}`, {
    proxy,
    timeoutMs,
    maxBytes: 1024 * 1024,
    headers: requestHeaders({ referer: `https://space.bilibili.com/${uid}`, accept: 'application/json' }),
  }, retryDelayMs)
  if (response.status !== 200) throw httpError(`Bilibili API returned HTTP ${String(response.status)}`, response.status)
  let payload
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new Error('Bilibili API returned invalid JSON')
  }
  return parseBilibiliCard(payload)
}

/** Uploader of a Bilibili video, used when the space card is rate-limited. */
export async function fetchBilibiliOwnerProfile(bvid, context = {}) {
  if (!BILIBILI_VIDEO_ID.test(String(bvid))) throw new Error('invalid Bilibili video ID')
  const { fetch, proxy, timeoutMs } = feedContext(context)
  const response = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${String(bvid)}`, {
    proxy,
    timeoutMs,
    maxBytes: 1024 * 1024,
    headers: requestHeaders({ referer: `https://www.bilibili.com/video/${String(bvid)}`, accept: 'application/json' }),
  })
  if (response.status !== 200) throw httpError(`Bilibili API returned HTTP ${String(response.status)}`, response.status)
  let payload
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new Error('Bilibili API returned invalid JSON')
  }
  return parseBilibiliOwner(payload)
}

/** Channel name and avatar of a favorite channel from its public profile. */
export async function fetchChannelProfile(channel, context = {}) {
  return channel?.platform === 'youtube'
    ? fetchYouTubeChannelProfile(channel, context)
    : fetchBilibiliChannelProfile(channel, context)
}

/**
 * Newest uploads of a YouTube channel whose `UC…` ID is already known, read
 * from its public Atom feed. Unlike a flat `yt-dlp` listing, the feed carries
 * the upload date of every video.
 */
export async function fetchYouTubeFeedVideos(channelId, context = {}) {
  if (!isYouTubeChannelId(channelId)) throw new Error('invalid YouTube channel ID')
  const { fetch, proxy, timeoutMs, retryDelayMs } = feedContext(context)
  const feed = await fetchWithRetry(fetch, `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
    proxy,
    timeoutMs,
    maxBytes: 2 * 1024 * 1024,
    headers: requestHeaders(),
  }, retryDelayMs)
  if (feed.status !== 200) throw httpError(`YouTube feed returned HTTP ${String(feed.status)}`, feed.status)
  return parseYouTubeFeed(feed.text)
}

/** Newest uploads of a YouTube channel from its public Atom feed. */
export async function fetchYouTubeChannelVideos(channel, context = {}) {
  const { fetch, proxy, timeoutMs, retryDelayMs } = feedContext(context)
  let channelId = typeof channel?.key === 'string' && channel.key.startsWith('youtube:channel:')
    ? channel.key.slice('youtube:channel:'.length)
    : ''
  if (!isYouTubeChannelId(channelId)) {
    channelId = context.channelIds?.get(channel.key) ?? ''
    if (!isYouTubeChannelId(channelId)) {
      const page = await fetchWithRetry(fetch, youtubeChannelPageUrl(channel), {
        proxy,
        timeoutMs,
        maxBytes: 8 * 1024 * 1024,
        headers: requestHeaders(),
      }, retryDelayMs)
      if (page.status !== 200) throw httpError(`YouTube channel page returned HTTP ${String(page.status)}`, page.status)
      channelId = extractYouTubeChannelId(page.text) ?? ''
      if (!channelId) throw new Error('YouTube channel page did not expose a channel ID')
      context.channelIds?.set(channel.key, channelId)
    }
  }
  return fetchYouTubeFeedVideos(channelId, context)
}

/** Newest uploads of a Bilibili space from its public archive list. */
export async function fetchBilibiliChannelVideos(channel, context = {}) {
  const { fetch, proxy, timeoutMs, retryDelayMs } = feedContext(context)
  const uid = bilibiliUid(channel)
  const endpoint = `https://api.bilibili.com/x/series/recArchivesByKeywords?mid=${uid}&keywords=&ps=${String(CHANNEL_FEED_LIMIT)}&pn=1`
  const request = {
    proxy,
    timeoutMs,
    maxBytes: 1024 * 1024,
    attempts: 5,
    headers: requestHeaders({ referer: `https://space.bilibili.com/${uid}/video`, accept: 'application/json' }),
  }
  // The 412 is drawn per request, so short pauses between attempts are enough.
  const response = await fetchWithRetry(fetch, endpoint, request, Math.min(retryDelayMs, 800))
  if (response.status !== 200) throw httpError(`Bilibili API returned HTTP ${String(response.status)}`, response.status)
  let payload
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new Error('Bilibili API returned invalid JSON')
  }
  return parseBilibiliArchives(payload)
}

/** Public details of Bilibili videos, keyed by BV ID; failures are skipped. */
export async function fetchBilibiliVideoDetails(ids, context = {}) {
  const { fetch, proxy, timeoutMs } = feedContext(context)
  const details = new Map()
  await Promise.all(ids.map(async id => {
    if (!BILIBILI_VIDEO_ID.test(id)) return
    try {
      const response = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${id}`, {
        proxy,
        timeoutMs,
        maxBytes: 1024 * 1024,
        headers: requestHeaders({ referer: `https://www.bilibili.com/video/${id}`, accept: 'application/json' }),
      })
      if (response.status !== 200) return
      const data = JSON.parse(response.text)?.data
      if (!data || typeof data !== 'object') return
      const picture = typeof data.pic === 'string' ? data.pic.replace(/^http:\/\//i, 'https://') : null
      details.set(id, {
        title: cleanTitle(data.title),
        duration: toDuration(data.duration),
        publishedAt: toIso(data.pubdate),
        views: toCount(data.stat?.view),
        thumbnail: picture && isAllowedThumbnailUrl(picture) ? picture : null,
      })
    } catch {
      // A missing detail only leaves the bare ID behind.
    }
  }))
  return details
}
