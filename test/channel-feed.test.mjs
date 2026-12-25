import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  extractYouTubeChannelId, fetchBilibiliChannelVideos, fetchChannelProfile, fetchChannelThumbnail,
  fetchResource, fetchYouTubeChannelVideos, fetchYouTubeFeedVideos, isAllowedThumbnailUrl,
  isYouTubeChannelId, mergeBilibiliDetails,
  parseBilibiliArchives, parseBilibiliCard, parseBilibiliOwner, parseProxyUrl, parseYtDlpEntries,
  parseYouTubeChannelPage, parseYouTubeFeed,
} from '../channel-feed.js'
import { startServer } from '../index.js'

const silentLogger = { warn() {}, info() {} }
const YOUTUBE_CHANNEL = {
  key: 'youtube:handle:example',
  name: 'Example channel',
  url: 'https://www.youtube.com/@example',
  platform: 'youtube',
}
const BILIBILI_CHANNEL = {
  key: 'bilibili:946974',
  name: 'Example space',
  url: 'https://space.bilibili.com/946974',
  platform: 'bilibili',
}
const CHANNEL_ID = 'UCabcdefghijklmnopqrstuv'

function youtubeEntry(id, title, published, views) {
  return `<entry>
   <id>yt:video:${id}</id>
   <yt:videoId>${id}</yt:videoId>
   <yt:channelId>${CHANNEL_ID}</yt:channelId>
   <title>${title}</title>
   <link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/>
   <published>${published}</published>
   <media:group>
    <media:title>${title}</media:title>
    <media:thumbnail url="https://i3.ytimg.com/vi/${id}/hqdefault.jpg" width="480" height="360"/>
    <media:description>description</media:description>
    <media:statistics views="${views}"/>
   </media:group>
  </entry>`
}

function youtubeFeed(count) {
  const entries = []
  for (let index = 0; index < count; index += 1) {
    const id = `video${String(index).padStart(6, '0')}`.slice(-11)
    entries.push(youtubeEntry(id, `Video ${index}`, `2026-12-${String(25 - (index % 25)).padStart(2, '0')}T00:00:00+00:00`, String(index * 100)))
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>Example channel</title>
 ${entries.join('\n')}
</feed>`
}

test('parseYouTubeFeed keeps the newest ten entries and decodes their text', () => {
  const videos = parseYouTubeFeed(youtubeFeed(15))
  assert.equal(videos.length, 10)
  assert.deepEqual(videos[0], {
    id: 'video000000',
    title: 'Video 0',
    url: 'https://www.youtube.com/watch?v=video000000',
    duration: null,
    publishedAt: '2026-12-25T00:00:00.000Z',
    views: 0,
    thumbnail: 'https://i3.ytimg.com/vi/video000000/hqdefault.jpg',
  })
  assert.equal(videos[9].title, 'Video 9')

  const decoded = parseYouTubeFeed(youtubeFeed(0) + youtubeEntry(
    'abcdefghijk',
    'Tom &amp; Jerry &lt;3 &#39;quoted&#39; &#x4e2d;',
    '2026-12-24T10:30:00+00:00',
    '1234',
  ))
  assert.equal(decoded.length, 1)
  assert.equal(decoded[0].title, "Tom & Jerry <3 'quoted' 中")
  assert.equal(decoded[0].views, 1234)

  const noisy = parseYouTubeFeed(`<feed>
    ${youtubeEntry('abcdefghijk', 'First', '2026-12-24T10:30:00+00:00', '5')}
    ${youtubeEntry('abcdefghijk', 'Duplicate', '2026-12-23T10:30:00+00:00', '6')}
    ${youtubeEntry('short', 'Invalid', '2026-12-22T10:30:00+00:00', '7')}
    <entry><yt:videoId>lmnopqrstuv</yt:videoId><title>  </title></entry>
  </feed>`)
  assert.deepEqual(noisy.map(video => video.id), ['abcdefghijk', 'lmnopqrstuv'])
  assert.equal(noisy[1].title, 'lmnopqrstuv')
  assert.equal(noisy[1].publishedAt, null)
  assert.equal(noisy[1].thumbnail, null)
  assert.deepEqual(parseYouTubeFeed(youtubeFeed(3), 0), [])
  assert.deepEqual(parseYouTubeFeed('not xml at all'), [])
})

test('extractYouTubeChannelId reads the channel ID from a channel page', () => {
  const other = `UC${'o'.repeat(22)}`
  const fallback = `UC${'z'.repeat(22)}`
  assert.equal(extractYouTubeChannelId(`<html>"externalId":"${CHANNEL_ID}","channelId":"${other}"</html>`), CHANNEL_ID)
  assert.equal(extractYouTubeChannelId(`<meta itemprop="identifier" content="${CHANNEL_ID}">`), CHANNEL_ID)
  assert.equal(extractYouTubeChannelId(`<link href="https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}">`), CHANNEL_ID)
  assert.equal(extractYouTubeChannelId(`"channelId":"${fallback}"`), fallback)
  assert.equal(extractYouTubeChannelId('<html>consent page</html>'), null)
  assert.equal(extractYouTubeChannelId(undefined), null)
})

test('parseBilibiliArchives sorts by publish time and normalizes covers', () => {
  const payload = {
    code: 0,
    data: {
      archives: [
        { bvid: 'BV1older0000', title: 'Older', pubdate: 1797000000, duration: 60, pic: 'http://i0.hdslb.com/bfs/archive/older.jpg', stat: { view: 10 } },
        { bvid: 'BV1newer0000', title: 'Newer', pubdate: 1798000000, duration: 120.4, pic: 'https://i1.hdslb.com/bfs/archive/newer.jpg', stat: { view: 20 } },
        { bvid: 'BV1older0000', title: 'Duplicate', pubdate: 1799000000 },
        { bvid: 'not-a-bvid', title: 'Invalid', pubdate: 1799000000 },
        { title: 'Missing ID', pubdate: 1799000000 },
        null,
      ],
    },
  }
  const videos = parseBilibiliArchives(payload)
  assert.deepEqual(videos.map(video => video.id), ['BV1newer0000', 'BV1older0000'])
  assert.deepEqual(videos[0], {
    id: 'BV1newer0000',
    title: 'Newer',
    url: 'https://www.bilibili.com/video/BV1newer0000',
    duration: 120,
    publishedAt: new Date(1798000000 * 1000).toISOString(),
    views: 20,
    thumbnail: 'https://i1.hdslb.com/bfs/archive/newer.jpg',
  })
  assert.equal(videos[1].thumbnail, 'https://i0.hdslb.com/bfs/archive/older.jpg')
  assert.equal(parseBilibiliArchives({ code: 0, data: { archives: [] } }).length, 0)

  for (const rejected of [{ code: -412, message: 'request was banned' }, { code: 0 }, null, 'text']) {
    assert.throws(() => parseBilibiliArchives(rejected), /Bilibili API answered/)
  }
})

test('parseYtDlpEntries builds canonical links for both platforms', () => {
  const youtube = parseYtDlpEntries({
    entries: [
      {
        id: 'abcdefghijk',
        title: '  Flat   entry ',
        duration: 294.2,
        view_count: 83000,
        timestamp: 1798000000,
        thumbnails: [
          { url: 'https://i.ytimg.com/vi/abcdefghijk/hq720.jpg', width: 720, height: 404 },
          { url: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg', width: 480, height: 360 },
          { url: 'https://evil.example/abcdefghijk.jpg', width: 1280, height: 720 },
        ],
      },
      { id: 'lmnopqrstuv', title: 'Bare entry' },
      { id: 'bad', title: 'Invalid' },
      { id: 'abcdefghijk', title: 'Duplicate' },
      null,
    ],
  }, 'youtube')
  assert.deepEqual(youtube.map(video => video.id), ['abcdefghijk', 'lmnopqrstuv'])
  assert.deepEqual(youtube[0], {
    id: 'abcdefghijk',
    title: 'Flat entry',
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
    duration: 294,
    publishedAt: new Date(1798000000 * 1000).toISOString(),
    views: 83000,
    thumbnail: 'https://i.ytimg.com/vi/abcdefghijk/hq720.jpg',
  })
  assert.equal(youtube[1].thumbnail, 'https://i.ytimg.com/vi/lmnopqrstuv/hqdefault.jpg')
  assert.equal(youtube[1].publishedAt, null)

  const bilibili = parseYtDlpEntries({ entries: [{ id: 'BV1ocUQzVEa3', url: 'https://www.bilibili.com/video/BV1ocUQzVEa3' }] }, 'bilibili')
  assert.deepEqual(bilibili, [{
    id: 'BV1ocUQzVEa3',
    title: 'BV1ocUQzVEa3',
    url: 'https://www.bilibili.com/video/BV1ocUQzVEa3',
    duration: null,
    publishedAt: null,
    views: null,
    thumbnail: null,
  }])
  assert.deepEqual(parseYtDlpEntries({ _type: 'video' }, 'youtube'), [])
  assert.deepEqual(parseYtDlpEntries(null, 'youtube'), [])
})

test('mergeBilibiliDetails fills bare IDs without losing fallbacks', () => {
  const videos = [
    { id: 'BV1ocUQzVEa3', title: 'BV1ocUQzVEa3', duration: null, publishedAt: null, views: null, thumbnail: null },
    { id: 'BV1dAUJzQEUs', title: 'BV1dAUJzQEUs', duration: null, publishedAt: null, views: null, thumbnail: null },
  ]
  const merged = mergeBilibiliDetails(videos, new Map([
    ['BV1ocUQzVEa3', { title: 'Detailed', duration: 952, publishedAt: '2026-12-23T09:00:00.000Z', views: 42, thumbnail: 'https://i0.hdslb.com/a.jpg' }],
    ['BV1dAUJzQEUs', { title: '', duration: null, publishedAt: null, views: null, thumbnail: null }],
  ]))
  assert.equal(merged[0].title, 'Detailed')
  assert.equal(merged[0].duration, 952)
  assert.equal(merged[0].thumbnail, 'https://i0.hdslb.com/a.jpg')
  assert.equal(merged[1].title, 'BV1dAUJzQEUs')
  assert.equal(mergeBilibiliDetails(videos, null)[0], videos[0])
})

test('only YouTube and Bilibili thumbnail hosts are accepted', () => {
  for (const allowed of [
    'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
    'https://i0.hdslb.com/bfs/archive/cover.jpg',
    'https://hdslb.com/bfs/archive/cover.jpg',
  ]) {
    assert.equal(isAllowedThumbnailUrl(allowed), true, allowed)
  }
  for (const rejected of [
    'http://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
    'https://i.ytimg.com.evil.example/vi/abcdefghijk/hqdefault.jpg',
    'https://notytimg.com/vi/abcdefghijk/hqdefault.jpg',
    'https://evil.example/cover.jpg',
    'https://user:secret@i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
    'https://i.ytimg.com:8443/vi/abcdefghijk/hqdefault.jpg',
    'file:///etc/passwd',
    'not a url',
    '',
    null,
  ]) {
    assert.equal(isAllowedThumbnailUrl(rejected), false, String(rejected))
  }
})

test('parseProxyUrl accepts plain HTTP proxies only', () => {
  assert.deepEqual(parseProxyUrl('http://127.0.0.1:7890'), { host: '127.0.0.1', port: 7890, username: '', password: '' })
  assert.deepEqual(parseProxyUrl('http://user:p%40ss@proxy.local'), { host: 'proxy.local', port: 80, username: 'user', password: 'p@ss' })
  for (const rejected of ['socks5://127.0.0.1:1080', 'https://proxy.local:443', 'not a url', '', null, undefined]) {
    assert.equal(parseProxyUrl(rejected), null, String(rejected))
  }
})

test('fetchResource reads a response and enforces size, time, and URL rules', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/slow') return
    if (req.url === '/large') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('x'.repeat(4096))
      return
    }
    res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('hello 频道')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const ok = await fetchResource(`${base}/text`)
    assert.equal(ok.status, 200)
    assert.match(ok.contentType, /text\/plain/)
    assert.equal(ok.buffer.toString('utf8'), 'hello 频道')
    assert.equal((await fetchResource(`${base}/missing`)).status, 404)
    await assert.rejects(fetchResource(`${base}/large`, { maxBytes: 1024 }), /exceeded 1024 bytes/)
    await assert.rejects(fetchResource(`${base}/slow`, { timeoutMs: 150 }), /timed out|aborted|fetch failed/)
    await assert.rejects(fetchResource('ftp://example.com/file'), /unsupported request protocol/)
    await assert.rejects(fetchResource('https://user:secret@example.com/'), /credentials/)
    await assert.rejects(fetchResource('not a url'), /invalid request URL/)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

test('fetchResource tunnels HTTPS through an HTTP proxy with CONNECT', async () => {
  const seen = []
  const proxy = createServer()
  proxy.on('connect', (req, socket) => {
    seen.push({ target: req.url, authorization: req.headers['proxy-authorization'] ?? null })
    if (req.url === 'refused.example:443') {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n')
    // The tunnel carries no TLS server here, so the handshake must fail.
    socket.end()
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const proxyUrl = `http://user:secret@127.0.0.1:${proxy.address().port}`
  try {
    await assert.rejects(
      fetchResource('https://tunnel.example/path?x=1', { proxy: parseProxyUrl(proxyUrl), timeoutMs: 5000 }),
      error => error instanceof Error && !/refused/.test(error.message),
    )
    await assert.rejects(
      fetchResource('https://refused.example/path', { proxy: parseProxyUrl(proxyUrl), timeoutMs: 5000 }),
      /proxy refused CONNECT with HTTP 403/,
    )
    assert.deepEqual(seen, [
      { target: 'tunnel.example:443', authorization: `Basic ${Buffer.from('user:secret').toString('base64')}` },
      { target: 'refused.example:443', authorization: `Basic ${Buffer.from('user:secret').toString('base64')}` },
    ])
  } finally {
    // CONNECT sockets are detached from the server's connection tracking, so
    // closing is fire-and-forget instead of waiting for a callback.
    proxy.closeAllConnections()
    proxy.close()
  }
})

test('fetchChannelThumbnail sends the right referer and validates the image', async () => {
  const calls = []
  const stub = (status, contentType, buffer = Buffer.from('IMAGE')) => async (url, options) => {
    calls.push({ url, referer: options.headers.referer ?? null })
    return { status, contentType, buffer }
  }
  const bilibili = await fetchChannelThumbnail('https://i0.hdslb.com/bfs/archive/a.jpg', { fetchResource: stub(200, 'image/jpeg') })
  assert.equal(bilibili.buffer.toString(), 'IMAGE')
  assert.equal(calls[0].referer, 'https://www.bilibili.com/')
  await fetchChannelThumbnail('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg', { fetchResource: stub(200, 'image/webp') })
  assert.equal(calls[1].referer, null)
  await assert.rejects(fetchChannelThumbnail('https://evil.example/a.jpg', { fetchResource: stub(200, 'image/jpeg') }), /not allowed/)
  await assert.rejects(fetchChannelThumbnail('https://i.ytimg.com/a.jpg', { fetchResource: stub(404, 'text/html') }), /HTTP 404/)
  await assert.rejects(fetchChannelThumbnail('https://i.ytimg.com/a.jpg', { fetchResource: stub(200, 'text/html') }), /text\/html/)
  await assert.rejects(fetchChannelThumbnail('https://i.ytimg.com/a.jpg', { fetchResource: stub(200, 'image/svg+xml') }), /image\/svg\+xml/)
})

test('fetchYouTubeChannelVideos resolves the channel ID once and reads the feed', async () => {
  const requested = []
  const channelIds = new Map()
  const fetchText = async (url) => {
    requested.push(url)
    if (url === YOUTUBE_CHANNEL.url) {
      return { status: 200, text: `<html>"externalId":"${CHANNEL_ID}"</html>` }
    }
    if (url === `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`) {
      return { status: 200, text: youtubeFeed(12) }
    }
    return { status: 500, text: '' }
  }
  const first = await fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, { fetchText, channelIds })
  assert.equal(first.length, 10)
  assert.deepEqual(requested, [YOUTUBE_CHANNEL.url, `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`])
  assert.equal(channelIds.get(YOUTUBE_CHANNEL.key), CHANNEL_ID)

  await fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, { fetchText, channelIds })
  assert.equal(requested.length, 3, 'the cached channel ID skips the channel page')

  const byId = { key: `youtube:channel:${CHANNEL_ID}`, url: `https://www.youtube.com/channel/${CHANNEL_ID}` }
  await fetchYouTubeChannelVideos(byId, { fetchText })
  assert.equal(requested[3], `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`)

  await assert.rejects(
    fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, { fetchText: async () => ({ status: 200, text: '<html>consent</html>' }) }),
    /did not expose a channel ID/,
  )
  await assert.rejects(
    fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, { fetchText: async () => ({ status: 403, text: '' }) }),
    /YouTube channel page returned HTTP 403/,
  )
  await assert.rejects(
    fetchYouTubeChannelVideos({ key: 'youtube:handle:x', url: 'https://evil.example/@x' }, { fetchText }),
    /unsupported YouTube channel host/,
  )
})

test('fetchYouTubeChannelVideos retries a busy feed once', async () => {
  let attempts = 0
  const fetchText = async (url) => {
    if (url === YOUTUBE_CHANNEL.url) return { status: 200, text: `"externalId":"${CHANNEL_ID}"` }
    attempts += 1
    return attempts === 1 ? { status: 503, text: '' } : { status: 200, text: youtubeFeed(2) }
  }
  const videos = await fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, { fetchText, retryDelayMs: 0 })
  assert.equal(videos.length, 2)
  assert.equal(attempts, 2)
  await assert.rejects(
    fetchYouTubeChannelVideos(YOUTUBE_CHANNEL, {
      fetchText: async url => (url === YOUTUBE_CHANNEL.url
        ? { status: 200, text: `"externalId":"${CHANNEL_ID}"` }
        : { status: 503, text: '' }),
      retryDelayMs: 0,
    }),
    error => error.transient === true && /YouTube feed returned HTTP 503/.test(error.message),
  )
})

test('fetchYouTubeFeedVideos reads the feed of a known channel ID and refuses anything else', async () => {
  const requested = []
  const fetchText = async (url) => {
    requested.push(url)
    return { status: 200, text: youtubeFeed(1) }
  }
  const videos = await fetchYouTubeFeedVideos(CHANNEL_ID, { fetchText, retryDelayMs: 0 })
  assert.equal(videos[0].id, 'video000000')
  assert.deepEqual(requested, [`https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`])
  for (const rejected of ['', 'UCshort', CHANNEL_ID.toLowerCase(), `UC${'x'.repeat(23)}`, null, undefined, 42]) {
    await assert.rejects(fetchYouTubeFeedVideos(rejected, { fetchText }), /invalid YouTube channel ID/)
  }
  assert.equal(requested.length, 1, 'an invalid ID is refused before any request')
  assert.equal(isYouTubeChannelId(CHANNEL_ID), true)
  assert.equal(isYouTubeChannelId(`UC${'x'.repeat(21)}`), false)
  assert.equal(isYouTubeChannelId(undefined), false)
})

test('fetchBilibiliChannelVideos retries a rate-limited request once', async () => {
  const requested = []
  let attempts = 0
  const fetchText = async (url) => {
    requested.push(url)
    attempts += 1
    if (attempts === 1) return { status: 412, text: '<html>banned</html>' }
    return {
      status: 200,
      text: JSON.stringify({
        code: 0,
        data: { archives: [{ bvid: 'BV1ocUQzVEa3', title: 'Video', pubdate: 1798000000, duration: 10, pic: 'http://i0.hdslb.com/a.jpg', stat: { view: 1 } }] },
      }),
    }
  }
  const videos = await fetchBilibiliChannelVideos(BILIBILI_CHANNEL, { fetchText, retryDelayMs: 0 })
  assert.equal(videos.length, 1)
  assert.equal(requested.length, 2)
  assert.equal(requested[0], 'https://api.bilibili.com/x/series/recArchivesByKeywords?mid=946974&keywords=&ps=10&pn=1')

  let blocked = 0
  await assert.rejects(
    fetchBilibiliChannelVideos(BILIBILI_CHANNEL, {
      fetchText: async () => { blocked += 1; return { status: 412, text: '' } },
      retryDelayMs: 0,
    }),
    error => error.transient === true && /HTTP 412/.test(error.message),
  )
  assert.equal(blocked, 5, 'a space that stays blocked is tried five times before yt-dlp takes over')
  await assert.rejects(
    fetchBilibiliChannelVideos({ key: 'bilibili:abc', url: 'https://space.bilibili.com/abc' }, { fetchText }),
    /invalid Bilibili UID/,
  )
  await assert.rejects(
    fetchBilibiliChannelVideos(BILIBILI_CHANNEL, { fetchText: async () => ({ status: 200, text: '<html>' }) }),
    /invalid JSON/,
  )
})

function writeFakeYtDlp(directory, { entries = [], fail = false, playlist = {} } = {}) {
  const file = path.join(directory, 'fake-yt-dlp')
  writeFileSync(file, `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('fake yt-dlp 1.0\\n')
  process.exit(0)
}
appendFileSync(process.env.FAKE_YTDLP_LOG, JSON.stringify(args) + '\\n')
if (${fail ? 'true' : 'false'}) {
  process.stderr.write('ERROR: simulated listing failure\\n')
  process.exit(1)
}
process.stdout.write(JSON.stringify({ _type: 'playlist', ...${JSON.stringify(playlist)}, entries: ${JSON.stringify(entries)} }))
`, 'utf8')
  chmodSync(file, 0o755)
  return file
}

async function launchChannelServer({ feedFetchText, feedFetchResource, ytDlp }) {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-feed-'))
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const log = path.join(workspace, 'yt-dlp-args.log')
  writeFileSync(log, '', 'utf8')
  process.env.FAKE_YTDLP_LOG = log
  const app = await startServer({
    host: '127.0.0.1',
    port: 0,
    logger: silentLogger,
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: ytDlp ? writeFakeYtDlp(binaryDir, ytDlp) : writeFakeYtDlp(binaryDir),
    feedFetchText,
    feedFetchResource,
    httpProxy: '',
  })
  const close = app.close
  app.close = async () => {
    delete process.env.FAKE_YTDLP_LOG
    await close()
  }
  const add = (channel, createdAt = 1798160747048) => fetch(`${app.url}/api/channels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...channel, createdAt }),
  })
  return { app, log, add, workspace }
}

test('channel videos come from the public feed, are cached, and map to library IDs', async () => {
  let feedRequests = 0
  const feedFetchText = async (url) => {
    if (url === YOUTUBE_CHANNEL.url) return { status: 200, text: `"externalId":"${CHANNEL_ID}"` }
    feedRequests += 1
    return { status: 200, text: youtubeFeed(12) }
  }
  const { app, add } = await launchChannelServer({ feedFetchText })
  try {
    assert.equal((await add(YOUTUBE_CHANNEL)).status, 201)
    const path = `/api/channels/${encodeURIComponent(YOUTUBE_CHANNEL.key)}/videos`
    const first = await fetch(`${app.url}${path}`)
    assert.equal(first.status, 200)
    const body = await first.json()
    assert.equal(body.source, 'youtube-feed')
    assert.equal(body.channel.name, 'Example channel')
    assert.equal(body.videos.length, 10)
    assert.deepEqual(body.videos[0], {
      id: 'video000000',
      title: 'Video 0',
      url: 'https://www.youtube.com/watch?v=video000000',
      duration: null,
      publishedAt: '2026-12-25T00:00:00.000Z',
      views: 0,
      thumbnail: '/api/channel-thumbnail?url=https%3A%2F%2Fi3.ytimg.com%2Fvi%2Fvideo000000%2Fhqdefault.jpg',
      libraryId: 'video000000',
    })
    assert.equal(feedRequests, 1)

    await fetch(`${app.url}${path}`)
    assert.equal(feedRequests, 1, 'a cached feed is not fetched again')
    await fetch(`${app.url}${path}?refresh=1`)
    assert.equal(feedRequests, 2, 'refresh bypasses the cache')

    const missing = await fetch(`${app.url}/api/channels/${encodeURIComponent('youtube:handle:unknown')}/videos`)
    assert.equal(missing.status, 404)
    assert.deepEqual((await missing.json()).error, { code: 'not_found', detail: null })
    assert.equal((await fetch(`${app.url}/api/channels/youtube%3Ahandle%3Aexample/videos`, { method: 'POST' })).status, 404)
  } finally {
    await app.close()
  }
})

test('a failed public API falls back to yt-dlp and enriches Bilibili IDs', async () => {
  const feedFetchText = async (url) => {
    if (url.includes('recArchivesByKeywords')) throw new Error('simulated network failure')
    if (url === 'https://api.bilibili.com/x/web-interface/view?bvid=BV1ocUQzVEa3') {
      return {
        status: 200,
        text: JSON.stringify({
          code: 0,
          data: { title: 'Detailed title', pubdate: 1798000000, duration: 952, pic: 'http://i0.hdslb.com/bfs/archive/a.jpg', stat: { view: 7 } },
        }),
      }
    }
    return { status: 500, text: '' }
  }
  const { app, log, add } = await launchChannelServer({
    feedFetchText,
    ytDlp: { entries: [{ id: 'BV1ocUQzVEa3' }, { id: 'BV1dAUJzQEUs' }] },
  })
  try {
    assert.equal((await add(BILIBILI_CHANNEL, 1798160747000)).status, 201)
    const response = await fetch(`${app.url}/api/channels/${encodeURIComponent(BILIBILI_CHANNEL.key)}/videos`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.source, 'yt-dlp')
    assert.deepEqual(body.videos[0], {
      id: 'BV1ocUQzVEa3',
      title: 'Detailed title',
      url: 'https://www.bilibili.com/video/BV1ocUQzVEa3',
      duration: 952,
      publishedAt: new Date(1798000000 * 1000).toISOString(),
      views: 7,
      thumbnail: '/api/channel-thumbnail?url=https%3A%2F%2Fi0.hdslb.com%2Fbfs%2Farchive%2Fa.jpg',
      libraryId: 'bilibili-BV1ocUQzVEa3',
    })
    assert.equal(body.videos[1].title, 'BV1dAUJzQEUs', 'a detail that fails to load keeps the bare ID')

    const args = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').pop())
    assert.equal(args[args.length - 1], 'https://space.bilibili.com/946974/video')
    assert.equal(args[args.indexOf('--playlist-end') + 1], '10')
    assert.ok(args.includes('--flat-playlist'))
    assert.ok(args.includes('--dump-single-json'))
  } finally {
    await app.close()
  }
})

test('a YouTube listing without upload dates is completed from the feed by the channel ID yt-dlp resolved', async () => {
  const requested = []
  const feedFetchText = async (url) => {
    requested.push(url)
    if (url.startsWith('https://www.youtube.com/feeds/videos.xml?channel_id=')) return { status: 200, text: youtubeFeed(2) }
    // The channel page behind the handle cannot be read, so the feed by ID is
    // the only way to learn when the videos were uploaded.
    return { status: 404, text: '' }
  }
  const { app, log, add } = await launchChannelServer({
    feedFetchText,
    ytDlp: {
      entries: [{ id: 'abcdefghijk', title: 'Flat entry', duration: 294, view_count: 83000 }],
      playlist: { channel_id: CHANNEL_ID },
    },
  })
  try {
    assert.equal((await add(YOUTUBE_CHANNEL)).status, 201)
    const response = await fetch(`${app.url}/api/channels/${encodeURIComponent(YOUTUBE_CHANNEL.key)}/videos`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.source, 'youtube-feed', 'the feed with dates wins over the dateless listing')
    assert.deepEqual(body.videos.map(video => [video.id, video.publishedAt]), [
      ['video000000', '2026-12-25T00:00:00.000Z'],
      ['video000001', '2026-12-24T00:00:00.000Z'],
    ])
    assert.deepEqual(requested.filter(url => url.includes('/feeds/videos.xml')), [
      `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`,
    ])
    const args = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').pop())
    assert.equal(args[args.length - 1], 'https://www.youtube.com/@example/videos')
  } finally {
    await app.close()
  }
})

test('a YouTube listing stays usable without dates when the feed cannot be read either', async () => {
  const { app, add } = await launchChannelServer({
    feedFetchText: async () => ({ status: 404, text: '' }),
    ytDlp: {
      entries: [{ id: 'abcdefghijk', title: 'Flat entry', duration: 294, view_count: 83000 }],
      playlist: { channel_id: CHANNEL_ID },
    },
  })
  try {
    assert.equal((await add(YOUTUBE_CHANNEL)).status, 201)
    const response = await fetch(`${app.url}/api/channels/${encodeURIComponent(YOUTUBE_CHANNEL.key)}/videos`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.source, 'yt-dlp')
    assert.deepEqual(body.videos.map(video => [video.id, video.title, video.publishedAt]), [['abcdefghijk', 'Flat entry', null]])
  } finally {
    await app.close()
  }
})

test('a channel listing reports both failures when nothing can reach the platform', async () => {
  const { app, add } = await launchChannelServer({
    feedFetchText: async () => { throw new Error('simulated network failure') },
    ytDlp: { fail: true },
  })
  try {
    assert.equal((await add(YOUTUBE_CHANNEL)).status, 201)
    const response = await fetch(`${app.url}/api/channels/${encodeURIComponent(YOUTUBE_CHANNEL.key)}/videos`)
    assert.equal(response.status, 502)
    const { error } = await response.json()
    assert.equal(error.code, 'channel_feed_failed')
    assert.match(error.detail, /public API: simulated network failure/)
    assert.match(error.detail, /yt-dlp: .*simulated listing failure/)
  } finally {
    await app.close()
  }
})

test('channel thumbnails are proxied only from the allowed hosts', async () => {
  const requested = []
  const feedFetchResource = async (url) => {
    requested.push(url)
    if (url.endsWith('missing.jpg')) return { status: 404, contentType: 'text/html', buffer: Buffer.from('nope') }
    if (url.endsWith('page.html')) return { status: 200, contentType: 'text/html', buffer: Buffer.from('<html>') }
    return { status: 200, contentType: 'image/jpeg; charset=binary', buffer: Buffer.from('THUMBNAIL-BYTES') }
  }
  const { app } = await launchChannelServer({ feedFetchResource })
  try {
    const image = await fetch(`${app.url}/api/channel-thumbnail?url=${encodeURIComponent('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg')}`)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/jpeg')
    assert.equal(image.headers.get('cache-control'), 'private, max-age=86400')
    assert.equal(await image.text(), 'THUMBNAIL-BYTES')
    assert.deepEqual(requested, ['https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'])

    for (const rejected of ['https://evil.example/a.jpg', 'http://i.ytimg.com/a.jpg', '', 'not a url']) {
      const response = await fetch(`${app.url}/api/channel-thumbnail?url=${encodeURIComponent(rejected)}`)
      assert.equal(response.status, 404, rejected)
    }
    assert.equal((await fetch(`${app.url}/api/channel-thumbnail`)).status, 404)
    assert.equal((await fetch(`${app.url}/api/channel-thumbnail?url=${encodeURIComponent('https://i.ytimg.com/missing.jpg')}`)).status, 502)
    assert.equal((await fetch(`${app.url}/api/channel-thumbnail?url=${encodeURIComponent('https://i.ytimg.com/page.html')}`)).status, 502)
  } finally {
    await app.close()
  }
})

test('channel profiles expose the name and a small avatar', () => {
  const page = parseYouTubeChannelPage(`<html><head>
    <meta property="og:title" content="TVBS &amp; Friends">
    <meta property="og:image" content="https://yt3.googleusercontent.com/abc=s900-c-k-c0x00ffffff-no-rj">
    </head><body>"externalId":"${CHANNEL_ID}"</body></html>`)
  assert.deepEqual(page, {
    channelId: CHANNEL_ID,
    name: 'TVBS & Friends',
    avatar: 'https://yt3.googleusercontent.com/abc=s176-c-k-c0x00ffffff-no-rj',
  })
  assert.deepEqual(parseYouTubeChannelPage('<html>consent</html>'), { channelId: null, name: '', avatar: null })
  assert.equal(parseYouTubeChannelPage('<meta property="og:image" content="https://evil.example/a.jpg">').avatar, null)

  assert.deepEqual(parseBilibiliCard({
    code: 0,
    data: { card: { name: '  小鱼_yuyu888 ', face: 'http://i1.hdslb.com/bfs/face/a.jpg' } },
  }), { name: '小鱼_yuyu888', avatar: 'https://i1.hdslb.com/bfs/face/a.jpg' })
  assert.deepEqual(parseBilibiliOwner({
    code: 0,
    data: { owner: { name: 'Owner', face: 'https://i0.hdslb.com/bfs/face/b.jpg' } },
  }), { name: 'Owner', avatar: 'https://i0.hdslb.com/bfs/face/b.jpg' })
  for (const rejected of [{ code: -412, message: 'request was banned' }, { code: 0, data: {} }, null]) {
    assert.throws(() => parseBilibiliCard(rejected), /Bilibili API answered/)
    assert.throws(() => parseBilibiliOwner(rejected), /Bilibili API answered/)
  }

  const requested = []
  const fetchText = async (url) => {
    requested.push(url)
    if (url === YOUTUBE_CHANNEL.url) {
      return { status: 200, text: '<meta property="og:title" content="Example"><meta property="og:image" content="https://yt3.ggpht.com/x=s900">' }
    }
    return { status: 200, text: JSON.stringify({ code: 0, data: { card: { name: 'Space', face: 'https://i0.hdslb.com/f.jpg' } } }) }
  }
  return Promise.all([
    fetchChannelProfile(YOUTUBE_CHANNEL, { fetchText }),
    fetchChannelProfile(BILIBILI_CHANNEL, { fetchText }),
  ]).then(([youtube, bilibili]) => {
    assert.equal(youtube.name, 'Example')
    assert.equal(youtube.avatar, 'https://yt3.ggpht.com/x=s176')
    assert.deepEqual(bilibili, { name: 'Space', avatar: 'https://i0.hdslb.com/f.jpg' })
    assert.deepEqual(requested, [YOUTUBE_CHANNEL.url, 'https://api.bilibili.com/x/web-interface/card?mid=946974'])
  })
})

test('channel avatars are backfilled in the background and kept in the store', async () => {
  let lookups = 0
  const feedFetchText = async () => {
    lookups += 1
    return { status: 200, text: '<meta property="og:title" content="Example"><meta property="og:image" content="https://yt3.googleusercontent.com/abc=s900">' }
  }
  const { app, add, workspace } = await launchChannelServer({ feedFetchText })
  try {
    assert.equal((await add(YOUTUBE_CHANNEL)).status, 201)
    const first = await (await fetch(`${app.url}/api/channels`)).json()
    assert.equal(first.avatarsPending, true)
    assert.equal(Object.hasOwn(first.channels[0], 'avatar'), false)

    let listed = first
    for (let attempt = 0; attempt < 50 && listed.channels[0].avatar === undefined; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 20))
      listed = await (await fetch(`${app.url}/api/channels`)).json()
    }
    assert.equal(listed.channels[0].avatar, 'https://yt3.googleusercontent.com/abc=s176')
    assert.equal(listed.avatarsPending, false)
    assert.equal(lookups, 1, 'a stored avatar is not looked up again')
    const stored = JSON.parse(readFileSync(path.join(workspace, 'data', 'channels.json'), 'utf8'))
    assert.equal(stored.channels[0].avatar, 'https://yt3.googleusercontent.com/abc=s176')

    const rejected = await fetch(`${app.url}/api/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...BILIBILI_CHANNEL, createdAt: 1798160747000, avatar: 'https://evil.example/face.jpg' }),
    })
    assert.equal(rejected.status, 400)
    assert.equal((await rejected.json()).error.code, 'channel_invalid')
  } finally {
    await app.close()
  }
})

test('a Bilibili channel is still named when yt-dlp lists no channel name', async () => {
  const requested = []
  const feedFetchText = async (url) => {
    requested.push(url)
    if (url.includes('/x/web-interface/card')) {
      if (url.includes('mid=946974')) return { status: 404, text: '' }
      return { status: 200, text: JSON.stringify({ code: 0, data: { card: { name: '小鱼_yuyu888', face: 'https://i1.hdslb.com/bfs/face/a.jpg' } } }) }
    }
    if (url.includes('/x/web-interface/view')) {
      return { status: 200, text: JSON.stringify({ code: 0, data: { owner: { name: '视频作者', face: 'https://i1.hdslb.com/bfs/face/b.jpg' } } }) }
    }
    return { status: 412, text: '' }
  }
  const { app } = await launchChannelServer({ feedFetchText, ytDlp: { entries: [{ id: 'BV1hDUSzwEKg' }] } })
  try {
    const add = (url) => fetch(`${app.url}/api/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const card = await add('https://space.bilibili.com/3546692097936250/')
    assert.equal(card.status, 201)
    const cardBody = await card.json()
    assert.equal(cardBody.channel.name, '小鱼_yuyu888')
    assert.equal(cardBody.channel.key, 'bilibili:3546692097936250')
    assert.equal(cardBody.channel.url, 'https://space.bilibili.com/3546692097936250/')

    // An unavailable card falls through to the uploader of the newest video.
    requested.length = 0
    const owner = await add('https://space.bilibili.com/946974')
    assert.equal(owner.status, 201)
    assert.equal((await owner.json()).channel.name, '视频作者')
    assert.deepEqual(requested, [
      'https://api.bilibili.com/x/web-interface/card?mid=946974',
      'https://api.bilibili.com/x/web-interface/view?bvid=BV1hDUSzwEKg',
    ])
  } finally {
    await app.close()
  }
})
