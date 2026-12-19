import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { parseYouTubeVideoId, startServer } from '../index.js'

const TEST_VIDEO_ID = 'TestVideo01'
const FAKE_VIDEO = Buffer.from('FAKE-VIDEO-BYTES-0123456789abcdefghijklmnopqrstuvwxyz')
const FAKE_THUMBNAIL = Buffer.from('FAKE-THUMBNAIL-WEBP-0123456789abcdefghijklmnopqrstuvwxyz')
const silentLogger = { warn() {}, info() {} }

function writeExecutable(directory, filename, source) {
  const file = path.join(directory, filename)
  writeFileSync(file, source, 'utf8')
  chmodSync(file, 0o755)
  return file
}

function fakeYtDlpSource({ writeThumbnail = true } = {}) {
  return `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('fake yt-dlp 1.0\\n')
  process.exit(0)
}
if (args.includes('--dump-single-json')) {
  process.stdout.write(JSON.stringify({
    title: 'Test video',
    channel: 'Test channel',
    duration: 42,
    formats: [
      { format_id: '18', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4' },
      { format_id: '137', vcodec: 'avc1', acodec: 'none', ext: 'mp4' },
    ],
  }))
  process.exit(0)
}
const outputIndex = args.indexOf('-o')
const template = outputIndex >= 0 ? args[outputIndex + 1] : undefined
if (!template) {
  process.stderr.write('missing output template\\n')
  process.exit(1)
}
process.stdout.write('[download]  25.0% of 1.00MiB\\n')
if (args.includes('--extract-audio')) {
  if (args[args.indexOf('-f') + 1] !== 'bestaudio/best' || args[args.indexOf('--audio-format') + 1] !== 'mp3') process.exit(1)
  writeFileSync(template.replace('%(ext)s', 'mp3'), 'FAKE-MP3')
} else {
  writeFileSync(template.replace('%(ext)s', 'mp4'), Buffer.from('${FAKE_VIDEO.toString('utf8')}'))
}
if (args.includes('--write-thumbnail') && ${writeThumbnail ? 'true' : 'false'}) {
  writeFileSync(template.replace('%(ext)s', 'webp'), Buffer.from('${FAKE_THUMBNAIL.toString('utf8')}'))
}
process.stdout.write('[download] 100.0% of 1.00MiB\\n')
`
}

function failingYtDlp(directory) {
  return writeExecutable(directory, 'failing-yt-dlp', `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('fake yt-dlp 1.0\\n')
  process.exit(0)
}
if (args.includes('--dump-single-json')) {
  process.stdout.write(JSON.stringify({
    title: 'Broken video',
    formats: [{ format_id: '18', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4' }],
  }))
  process.exit(0)
}
process.stderr.write('ERROR: simulated download failure\\n')
process.exit(1)
`)
}

function stallingYtDlp(directory) {
  return writeExecutable(directory, 'stalling-yt-dlp', `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('fake yt-dlp 1.0\\n')
  process.exit(0)
}
if (args.includes('--dump-single-json')) {
  setInterval(() => {}, 1000)
} else {
  process.exit(1)
}
`)
}

async function waitForJob(base, jobId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const body = await (await fetch(`${base}/api/jobs`)).json()
    const job = body.jobs.find(candidate => candidate.id === jobId)
    if (job && (job.status === 'done' || job.status === 'error')) return job
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`job ${jobId} did not settle`)
}

async function launch(options) {
  return startServer({
    host: '127.0.0.1',
    port: 0,
    logger: silentLogger,
    ...options,
  })
}

test('parseYouTubeVideoId accepts common YouTube link shapes', () => {
  const cases = new Map([
    [`https://www.youtube.com/watch?v=${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`https://youtube.com/watch?v=${TEST_VIDEO_ID}&t=42s`, TEST_VIDEO_ID],
    [`https://youtu.be/${TEST_VIDEO_ID}?si=abc`, TEST_VIDEO_ID],
    [`https://www.youtube.com/shorts/${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`https://www.youtube.com/embed/${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`https://www.youtube.com/live/${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`https://m.youtube.com/watch?v=${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`youtube.com/watch?v=${TEST_VIDEO_ID}`, TEST_VIDEO_ID],
    [`<https://www.youtube.com/watch?v=${TEST_VIDEO_ID}>`, TEST_VIDEO_ID],
  ])
  for (const [input, expected] of cases) assert.equal(parseYouTubeVideoId(input), expected)

  for (const input of [
    `https://example.com/watch?v=${TEST_VIDEO_ID}`,
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch',
    `https://youtube.com.evil.example/watch?v=${TEST_VIDEO_ID}`,
    'javascript:alert(1)',
    '',
    null,
  ]) {
    assert.throws(() => parseYouTubeVideoId(input), error => error && error.code === 'invalid_url')
  }
})

test('serves the standalone UI, static assets, health, and CSP', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const app = await launch({
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: writeExecutable(binaryDir, 'fake-yt-dlp', fakeYtDlpSource()),
  })
  try {
    const page = await fetch(`${app.url}/`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') || '', /text\/html/)
    assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/)
    const html = await page.text()
    assert.match(html, /YouTube 与 Bilibili 视频库/)
    assert.match(html, /id="content"/)
    assert.match(html, /src="\/app\.js"/)

    const script = await fetch(`${app.url}/app.js`)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type') || '', /javascript/)
    const source = await script.text()
    assert.match(source, /download-form/)
    assert.match(source, /下载视频/)
    assert.match(source, /下载音频/)
    new Function(source)

    const styles = await fetch(`${app.url}/styles.css`)
    assert.equal(styles.status, 200)
    assert.match(styles.headers.get('content-type') || '', /text\/css/)

    const health = await (await fetch(`${app.url}/api/health`)).json()
    assert.equal(health.ok, true)
    assert.equal(health.ytDlp, true)

    const missing = await fetch(`${app.url}/missing.txt`)
    assert.equal(missing.status, 404)
    const traversal = await fetch(`${app.url}/..%2findex.js`)
    assert.equal(traversal.status, 404)
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('Bilibili downloads strip tracking, deduplicate and preserve separate parts', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const app = await launch({
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource({ writeThumbnail: false })),
  })
  const submit = async url => (await fetch(`${app.url}/api/download`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }),
  })).json()
  try {
    const base = 'https://www.bilibili.com/video/BV18Ekxz5ENM'
    const { job } = await submit(`${base}?vd_source=abc&spm_id_from=333.788.player.switch`)
    assert.equal(job.url, base)
    const completed = await waitForJob(app.url, job.id)
    assert.equal(completed.status, 'done', JSON.stringify(completed.error))
    const { existing } = await submit(`${base}/?p=1`)
    assert.equal(existing.id, job.videoId)
    assert.equal(existing.hasThumbnail, false)
    assert.equal((await fetch(`${app.url}/api/videos/${existing.id}/stream`)).status, 200)
    const second = await submit(`${base}?p=2&foo=bar`)
    assert.notEqual(second.job.videoId, job.videoId)
    assert.equal(second.job.url, `${base}?p=2`)
    assert.equal((await waitForJob(app.url, second.job.id)).status, 'done')
    assert.equal((await submit(`${base}?p=0`)).error.code, 'invalid_url')
    assert.equal((await submit('https://www.bilibili.com.evil.example/video/BV18Ekxz5ENM')).error.code, 'invalid_url')
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('MP3 and video downloads coexist and can be deleted independently', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const app = await launch({
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}\nprocess.exit(0)`),
  })
  const post = async (route, body) => (await fetch(`${app.url}/api/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  try {
    const url = `https://youtu.be/${TEST_VIDEO_ID}`
    const audio = { url, type: 'audio' }
    assert.equal((await post('download', { url, type: 'unknown' })).error.code, 'invalid_type')
    const videoJob = (await post('download', { url })).job
    const audioJob = (await post('download', audio)).job
    assert.equal(audioJob.type, 'audio')
    assert.equal(videoJob.type, 'video')
    assert.notEqual(videoJob.videoId, audioJob.videoId)
    for (const job of [videoJob, audioJob]) {
      const result = await waitForJob(app.url, job.id)
      assert.equal(result.status, 'done', JSON.stringify(result.error))
    }
    const { existing } = await post('download', audio)
    assert.equal(existing.type, 'audio')
    assert.equal(existing.id, audioJob.videoId)
    const stream = await fetch(`${app.url}/api/videos/${existing.id}/stream`)
    assert.equal(stream.headers.get('content-type'), 'audio/mpeg')
    assert.equal(await stream.text(), 'FAKE-MP3')
    assert.equal((await post('delete', { ids: [existing.id] })).deleted, 1)
    for (const route of ['stream', 'thumbnail']) {
      assert.equal((await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/${route}`)).status, 200)
    }
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('manual uploads transfer media and cover between libraries without replacing duplicates', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ytb-transfer-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const uploadToken = 'test-upload-only'
  const dest = await launch({ dataDir: path.join(base, 'dest'), uploadToken, basicAuthUser: 'test', basicAuthPassword: 'pass' })
  const src = await launch({ dataDir: path.join(base, 'src'), uploadToken, cloudUrl: dest.url,
    ytDlpPath: writeExecutable(base, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: writeExecutable(base, 'fake-ffmpeg', `#!${process.execPath}\nprocess.exit(0)`),
  })
  const post = (route, body) => fetch(`${src.url}/api/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const get = route => fetch(`${dest.url}/api/videos${route}`, { headers: { authorization: `Basic ${Buffer.from('test:pass').toString('base64')}` } })
  try {
    assert.equal((await fetch(`${dest.url}/api/import`, { method: 'POST' })).status, 401)
    for (const type of ['video', 'audio']) {
      const { job } = await (await post('download', { url: 'https://www.bilibili.com/video/BV18Ekxz5ENM', type })).json()
      assert.equal((await waitForJob(src.url, job.id)).status, 'done')
      const id = job.videoId
      assert.deepEqual(await (await post('upload', { id })).json(), { existing: false })
      assert.deepEqual(await (await post('upload', { id })).json(), { existing: true })
      assert.deepEqual(Buffer.from(await (await get(`/${id}/stream`)).arrayBuffer()), type === 'video' ? FAKE_VIDEO : Buffer.from('FAKE-MP3'))
      assert.deepEqual(Buffer.from(await (await get(`/${id}/thumbnail`)).arrayBuffer()), FAKE_THUMBNAIL)
    }
    assert.equal((await (await get('')).json()).videos.length, 2)
    assert.equal((await (await fetch(`${src.url}/api/videos`)).json()).videos.length, 2)
  } finally {
    await src.close()
    await dest.close()
  }
})

test('downloads, lists, streams, and deletes a video', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const dataDir = path.join(workspace, 'data')
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(binaryDir, 'fake-yt-dlp', fakeYtDlpSource()),
    maxConcurrent: 1,
  })
  try {
    assert.deepEqual((await (await fetch(`${app.url}/api/videos`)).json()).videos, [])

    const invalid = await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/nope' }),
    })
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).error.code, 'invalid_url')

    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${TEST_VIDEO_ID}` }),
    })).json()
    assert.equal(started.job.videoId, TEST_VIDEO_ID)
    const job = await waitForJob(app.url, started.job.id)
    assert.equal(job.status, 'done', JSON.stringify(job.error))
    assert.equal(job.title, 'Test video')
    assert.equal(job.progress, 100)

    const listed = await (await fetch(`${app.url}/api/videos`)).json()
    assert.equal(listed.videos.length, 1)
    const video = listed.videos[0]
    assert.equal(video.id, TEST_VIDEO_ID)
    assert.equal(video.title, 'Test video')
    assert.equal(video.channel, 'Test channel')
    assert.equal(video.duration, 42)
    assert.equal(video.size, FAKE_VIDEO.length)
    assert.equal(video.hasThumbnail, true)
    assert.equal(video.filename, undefined)

    const duplicate = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    assert.equal(duplicate.existing.id, TEST_VIDEO_ID)
    assert.equal(duplicate.job, undefined)

    const thumbnail = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/thumbnail`)
    assert.equal(thumbnail.status, 200)
    assert.equal(thumbnail.headers.get('content-type'), 'image/webp')
    assert.deepEqual(Buffer.from(await thumbnail.arrayBuffer()), FAKE_THUMBNAIL)

    const partial = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/stream`, {
      headers: { range: 'bytes=0-3' },
    })
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('accept-ranges'), 'bytes')
    assert.equal(partial.headers.get('content-range'), `bytes 0-3/${FAKE_VIDEO.length}`)
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), FAKE_VIDEO.subarray(0, 4))

    const whole = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/stream`)
    assert.equal(whole.status, 200)
    assert.equal(whole.headers.get('content-type'), 'video/mp4')
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), FAKE_VIDEO)

    const head = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/stream`, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(FAKE_VIDEO.length))

    const deleted = await (await fetch(`${app.url}/api/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [TEST_VIDEO_ID] }),
    })).json()
    assert.equal(deleted.deleted, 1)
    assert.deepEqual((await (await fetch(`${app.url}/api/videos`)).json()).videos, [])
    assert.deepEqual(readdirSync(path.join(dataDir, 'videos')), [])
    assert.deepEqual(readdirSync(path.join(dataDir, 'thumbnails')), [])
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('a failed download is reported without adding a library record', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const dataDir = path.join(workspace, 'data')
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const app = await launch({
    dataDir,
    ytDlpPath: failingYtDlp(binaryDir),
    maxConcurrent: 1,
  })
  try {
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${TEST_VIDEO_ID}` }),
    })).json()
    const job = await waitForJob(app.url, started.job.id)
    assert.equal(job.status, 'error')
    assert.equal(job.error.code, 'download_failed')
    assert.match(job.error.detail, /simulated download failure/)
    assert.deepEqual((await (await fetch(`${app.url}/api/videos`)).json()).videos, [])
    assert.deepEqual(readdirSync(path.join(dataDir, 'videos')), [])
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('a stalled metadata lookup is stopped by the configured timeout', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const dataDir = path.join(workspace, 'data')
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const app = await launch({
    dataDir,
    ytDlpPath: stallingYtDlp(binaryDir),
    maxConcurrent: 1,
    metadataTimeoutMs: 1000,
  })
  try {
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${TEST_VIDEO_ID}` }),
    })).json()
    const job = await waitForJob(app.url, started.job.id)
    assert.equal(job.status, 'error')
    assert.equal(job.error.code, 'metadata_failed')
    assert.match(job.error.detail, /timed out after 1 seconds/)
    assert.deepEqual((await (await fetch(`${app.url}/api/videos`)).json()).videos, [])
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('optional Basic Auth protects the UI and API while health stays public', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-test-'))
  const binaryDir = path.join(workspace, 'bin')
  mkdirSync(binaryDir, { recursive: true })
  const app = await launch({
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: writeExecutable(binaryDir, 'fake-yt-dlp', fakeYtDlpSource()),
    basicAuthUser: 'alice',
    basicAuthPassword: 's3cret',
  })
  const authorization = `Basic ${Buffer.from('alice:s3cret').toString('base64')}`
  try {
    const denied = await fetch(`${app.url}/`)
    assert.equal(denied.status, 401)
    assert.match(denied.headers.get('www-authenticate') || '', /^Basic realm=/)
    const health = await fetch(`${app.url}/api/health`)
    assert.equal(health.status, 200)
    const allowed = await fetch(`${app.url}/`, { headers: { authorization } })
    assert.equal(allowed.status, 200)
    const wrong = await fetch(`${app.url}/api/videos`, {
      headers: { authorization: `Basic ${Buffer.from('alice:wrong').toString('base64')}` },
    })
    assert.equal(wrong.status, 401)
    const api = await fetch(`${app.url}/api/videos`, { headers: { authorization } })
    assert.equal(api.status, 200)
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})
