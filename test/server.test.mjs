import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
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

function fakeYtDlpSource({ writeThumbnail = true, argsLog = null, failuresBeforeSuccess = 0, stateFile = null } = {}) {
  return `#!${process.execPath}
const { writeFileSync${argsLog ? ', appendFileSync' : ''}${stateFile ? ', existsSync, readFileSync' : ''} } = require('node:fs')
const args = process.argv.slice(2)
${argsLog ? `appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n')` : ''}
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
${stateFile ? `const attempt = existsSync(${JSON.stringify(stateFile)}) ? Number(readFileSync(${JSON.stringify(stateFile)}, 'utf8')) + 1 : 0
writeFileSync(${JSON.stringify(stateFile)}, String(attempt))
if (attempt < ${failuresBeforeSuccess}) {
  process.stderr.write('ERROR: temporary download failure\\n')
  process.exit(1)
}` : ''}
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
    assert.match(html, /<h1 id="brand-title">影音智库<\/h1>/)
    assert.match(html, /id="content"/)
    assert.match(html, /src="\.\/app\.js"/)
    assert.match(html, /id="tab-channels"/)
    assert.match(html, /data-tab="channels"/)
    assert.match(html, /id="tab-channels"[\s\S]*id="tab-download"[\s\S]*id="tab-library"[\s\S]*id="tab-search"[\s\S]*id="tab-settings"/)
    assert.match(html, /id="tab-search"/)
    assert.match(html, /data-tab="search"/)
    assert.match(html, /id="tab-settings"/)
    assert.match(html, /data-tab="settings"/)
    assert.match(html, /id="theme-toggle"/)
    assert.match(html, /data-action="toggle-theme"/)
    assert.match(html, /src="\.\/theme\.js"/)
    assert.match(html, /id="language-toggle"/)
    assert.match(html, /data-action="toggle-language"/)
    assert.match(html, /aria-label="切换到英文"/)
    assert.match(html, /title="切换到英文"/)
    assert.match(html, />EN<\/button>/)
    assert.match(html, /src="\.\/i18n\.js"/)

    const i18nScript = await fetch(`${app.url}/i18n.js`)
    assert.equal(i18nScript.status, 200)
    assert.match(i18nScript.headers.get('content-type') || '', /javascript/)
    const i18nSource = await i18nScript.text()
    assert.match(i18nSource, /ytb-viewer-language/)
    assert.match(i18nSource, /'download\.submitVideo': '下载视频'/)
    assert.match(i18nSource, /'download\.submitVideo': 'Download video'/)
    assert.match(i18nSource, /'error\.invalid_query':/)
    assert.match(i18nSource, /'nav\.channels': '常看'/)
    assert.match(i18nSource, /'nav\.channels': 'Following'/)
    assert.match(i18nSource, /'channels\.duplicate':/)
    assert.match(i18nSource, /'channels\.sync': '同步云端'/)
    assert.match(i18nSource, /'channels\.sync': 'Sync to cloud'/)
    assert.match(i18nSource, /'channels\.syncPartial':/)
    assert.match(i18nSource, /'channels\.migrationFailed':/)
    assert.match(i18nSource, /'channels\.adding': '正在获取频道信息…'/)
    assert.match(i18nSource, /'error\.channel_metadata_failed':/)
    new Function(i18nSource)

    const channelScript = await fetch(`${app.url}/channels.js`)
    assert.equal(channelScript.status, 200)
    assert.match(channelScript.headers.get('content-type') || '', /javascript/)
    const channelSource = await channelScript.text()
    assert.match(channelSource, /function parseChannelUrl\(/)
    assert.match(channelSource, /function normalizeFavorites\(/)
    new Function(channelSource)

    const themeScript = await fetch(`${app.url}/theme.js`)
    assert.equal(themeScript.status, 200)
    const themeSource = await themeScript.text()
    assert.match(themeSource, /ytb-viewer-theme/)
    new Function(themeSource)

    const script = await fetch(`${app.url}/app.js`)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type') || '', /javascript/)
    const source = await script.text()
    assert.match(source, /download-form/)
    assert.match(source, /channel-form/)
    assert.doesNotMatch(source, /id="channel-name"/)
    assert.match(source, /postJson\(\{ url: parsed\.url \}\)/)
    assert.match(source, /ytb-viewer-favorite-channels/)
    assert.match(source, /data-action="remove-channel"/)
    assert.match(source, /data-action="sync-channels"/)
    assert.match(source, /data-action="retry-channels"/)
    assert.match(source, /function loadChannels\(/)
    assert.match(source, /function migrateLegacyChannels\(/)
    assert.match(source, /localStorage\.removeItem\(LEGACY_CHANNELS_STORAGE_KEY\)/)
    assert.match(source, /\/channels\/sync/)
    assert.match(source, /\['channels', 'download', 'library', 'search', 'settings'\]/)
    assert.match(source, /id="settings-form"/)
    assert.match(source, /function saveSettings\(/)
    assert.match(source, /function testSettingsModel\(/)
    assert.match(source, /function resetSettings\(/)
    assert.match(source, /data-action="test-settings"/)
    assert.match(source, /data-action="reset-settings"/)
    assert.doesNotMatch(source, /settings-reset-confirm|settings-source/)
    assert.match(source, /api\('\/settings', putJson/)
    assert.match(source, /api\('\/settings\/test', postJson/)
    assert.match(source, /download\.supported/)
    assert.match(source, /download\.submitVideo/)
    assert.match(source, /download\.submitAudio/)
    // The download page only downloads; recognition runs from the audio library.
    assert.doesNotMatch(source, /audio-summary/)
    assert.doesNotMatch(source, /submitAudioSummary/)
    assert.doesNotMatch(source, /pendingRecognition|recognitionQueue|pumpRecognition/)
    assert.match(source, /function startSummary\(/)
    assert.match(source, /Date\.parse\(left\.createdAt\) - Date\.parse\(right\.createdAt\)/)
    assert.match(source, /summary-analysis-panel/)
    assert.match(source, /data-action="summary-section"/)
    assert.match(source, /library\.recognition/)
    assert.match(source, /library\.convert/)
    assert.match(source, /library\.converting/)
    assert.match(source, /data-action="convert-audio"/)
    assert.match(source, /library\.transcribingShort/)
    assert.match(source, /loadSavedSummary/)
    assert.match(source, /loadPlayerSummary/)
    assert.match(source, /timeupdate/)
    assert.match(source, /player-subtitle-line/)
    assert.match(source, /player-summary-output/)
    assert.match(source, /playerSummaryText/)
    assert.match(source, /class="library-workspace/)
    assert.match(source, /class="player-analysis-workspace"/)
    assert.match(source, /data-action="player-section"/)
    assert.match(source, /data-action="seek-subtitle"/)
    assert.match(source, /is-active/)
    assert.match(source, /data-action="library-type"/)
    assert.match(source, /state\.libraryType === 'audio'/)
    assert.match(source, /search-form/)
    assert.match(source, /data-action="search-type"/)
    assert.match(source, /data-action="open-match"/)
    assert.match(source, /runSearch/)
    assert.match(source, /applyPendingSeek/)
    assert.match(source, /search-mark/)
    assert.match(source, /player\.backSearch/)
    assert.match(source, /errorText\(search\.error\)/)
    assert.match(source, /action === 'toggle-theme'/)
    assert.match(source, /function automaticTheme\(\)/)
    assert.match(source, /localStorage\.setItem\(THEME_STORAGE_KEY, next\)/)
    assert.match(source, /action === 'toggle-language'/)
    assert.match(source, /function toggleLanguage\(\)/)
    assert.match(source, /function updatePlayerTranslations\(\)/)
    assert.match(source, /<div class="channel-card-head">[\s\S]*?<div class="channel-cloud">[\s\S]*?data-action="sync-channels"/)
    new Function(source)

    // A video without an upload date must show no date at all: `new Date(null)`
    // is the Unix epoch, which would otherwise render as 1970年1月1日.
    const formatDate = new Function('I18n', `${/function formatDate\(value\) \{[\s\S]*?\n  \}/.exec(source)[0]}; return formatDate`)({
      getLanguage: () => 'zh-CN',
    })
    assert.equal(formatDate(null), '')
    assert.equal(formatDate(undefined), '')
    assert.equal(formatDate(''), '')
    assert.equal(formatDate('not a date'), '')
    assert.equal(formatDate('2026-12-24T15:00:12.000Z'), '2026年12月24日')

    const styles = await fetch(`${app.url}/styles.css`)
    assert.equal(styles.status, 200)
    assert.match(styles.headers.get('content-type') || '', /text\/css/)
    const css = await styles.text()
    assert.match(css, /:root\[data-theme="dark"\]/)
    assert.match(css, /\.theme-toggle/)
    assert.match(css, /\.language-toggle/)
    assert.match(css, /\.header-controls/)
    assert.match(css, /\.header-inner\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/)
    assert.match(css, /\.header-actions\s*>\s*\.tabs\s*\{[^}]*grid-column:\s*2/)
    assert.match(css, /\.header-controls\s*\{[^}]*justify-self:\s*end/)
    assert.match(css, /\.channel-item/)
    assert.doesNotMatch(css, /\.channel-fields/)
    assert.match(css, /\.channel-cloud/)
    assert.match(css, /\.channel-card-head/)
    assert.match(css, /\.channel-browser\s*\{[^}]*align-items:\s*stretch[^}]*column-gap:\s*5%/)
    assert.match(css, /\.channel-browser\s*\{[^}]*grid-template-columns:\s*minmax\(0, 15%\) minmax\(0, 80%\)/)
    assert.match(css, /\.channel-sidebar\s*\{[^}]*align-self:\s*stretch/)
    assert.match(css, /\.channel-content\s*\{[^}]*flex-direction:\s*column/)
    assert.match(css, /\.section-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 15%\) minmax\(0, 80%\)/)
    assert.match(css, /\.section-layout\s*\{[^}]*column-gap:\s*5%/)
    assert.doesNotMatch(css, /\.library-workspace\.has-player/)
    assert.match(css, /\.player-view\s*\{[^}]*flex-direction:\s*column/)
    assert.match(css, /\.audio-frame\s*\{[^}]*width:\s*min\(100%, 720px\)[^}]*min-height:\s*0/)
    assert.match(css, /\.player-section-content \.player-subtitle-output\s*\{[^}]*max-height:\s*320px[^}]*overflow-y:\s*auto[^}]*scrollbar-gutter:\s*stable/)
    assert.match(css, /\.download-actions\s*\{[^}]*flex:\s*0 0 auto[^}]*gap:\s*16px/)
    assert.match(css, /\.download-actions \.download-btn\s*\{[^}]*flex:\s*0 0 136px[^}]*height:\s*38px/)
    const mobileCss = /@media \(max-width: 680px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || ''
    assert.match(mobileCss, /\.header-actions\s*>\s*\.tabs\s*\{[^}]*grid-row:\s*2/)
    assert.doesNotMatch(mobileCss, /^\s{2}\.tabs\s*\{[^}]*grid-row:/m)
    assert.match(css, /\.settings-card/)
    assert.match(css, /\.settings-textarea/)
    assert.match(css, /\.settings-card-head\s*\{[\s\S]*?justify-content:\s*space-between/)
    assert.match(css, /\.settings-card-actions/)
    assert.doesNotMatch(css, /\.settings-overview/)
    assert.doesNotMatch(css, /\.(?:header-inner|demo-banner-inner|content)\s*\{[^}]*max-width:\s*1080px/)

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

test('download resolution and audio quality are validated and passed to yt-dlp', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-quality-'))
  const argsLog = path.join(workspace, 'yt-dlp-args.jsonl')
  const app = await launch({
    dataDir: path.join(workspace, 'data'),
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource({ argsLog })),
    ffmpegPath: writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}\nprocess.exit(0)`),
    maxConcurrent: 1,
  })
  const post = body => fetch(`${app.url}/api/download`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const url = `https://youtu.be/${TEST_VIDEO_ID}`
  try {
    const invalidResolution = await post({ url, resolution: '999' })
    assert.equal(invalidResolution.status, 400)
    assert.equal((await invalidResolution.json()).error.code, 'invalid_resolution')
    const invalidAudio = await post({ url, type: 'audio', audioQuality: 'lossless' })
    assert.equal(invalidAudio.status, 400)
    assert.equal((await invalidAudio.json()).error.code, 'invalid_audio_quality')

    const videoJob = (await (await post({ url, resolution: '1080', audioQuality: '128K' })).json()).job
    assert.equal(videoJob.resolution, '1080')
    assert.equal(videoJob.audioQuality, '128K')
    const audioJob = (await (await post({ url, type: 'audio', resolution: '720', audioQuality: '192K' })).json()).job
    assert.equal(audioJob.resolution, '720')
    assert.equal(audioJob.audioQuality, '192K')
    for (const job of [videoJob, audioJob]) {
      const completed = await waitForJob(app.url, job.id)
      assert.equal(completed.status, 'done', JSON.stringify(completed.error))
      assert.equal(completed.resolution, job.resolution)
      assert.equal(completed.audioQuality, job.audioQuality)
    }

    const invocations = readFileSync(argsLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const videoArgs = invocations.find(args => args.includes('--merge-output-format'))
    const audioArgs = invocations.find(args => args.includes('--extract-audio'))
    assert.ok(videoArgs)
    assert.ok(audioArgs)
    assert.match(videoArgs[videoArgs.indexOf('-f') + 1], /height<=1080/)
    assert.doesNotMatch(videoArgs[videoArgs.indexOf('-f') + 1], /height<=720/)
    assert.equal(audioArgs[audioArgs.indexOf('-f') + 1], 'bestaudio/best')
    assert.equal(audioArgs[audioArgs.indexOf('--audio-quality') + 1], '192K')
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('download settings control yt-dlp arguments and automatic task retries', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-viewer-retries-'))
  const dataDir = path.join(workspace, 'data')
  const argsLog = path.join(workspace, 'yt-dlp-args.jsonl')
  const stateFile = path.join(workspace, 'download-attempt')
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource({
      argsLog,
      stateFile,
      failuresBeforeSuccess: 2,
    })),
    ffmpegPath: writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}\nprocess.exit(0)`),
    downloadRetries: 0,
    maxConcurrent: 1,
  })
  try {
    const saved = await fetch(`${app.url}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        download: {
          retries: 2,
          ytDlpArgs: '["--proxy","http://127.0.0.1:7890"]',
        },
      }),
    })
    assert.equal(saved.status, 200)

    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    const completed = await waitForJob(app.url, started.job.id)
    assert.equal(completed.status, 'done', JSON.stringify(completed.error))
    assert.equal(completed.retryAttempt, 2)
    assert.equal(completed.retryLimit, 2)
    assert.equal(Number(readFileSync(stateFile, 'utf8')), 2)

    const invocations = readFileSync(argsLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const downloads = invocations.filter(args => args.includes('--merge-output-format'))
    assert.equal(downloads.length, 3, 'the initial attempt plus two automatic retries')
    for (const args of invocations) {
      if (args.includes('--version')) continue
      assert.equal(args[args.indexOf('--proxy') + 1], 'http://127.0.0.1:7890')
      if (args.includes('--retries')) {
        assert.equal(args[args.indexOf('--retries') + 1], '2')
        assert.equal(args[args.indexOf('--fragment-retries') + 1], '2')
      }
    }
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('library videos convert to reusable MP3 records with the existing cover', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-convert-'))
  const dataDir = path.join(workspace, 'data')
  const countFile = path.join(workspace, 'ffmpeg-conversions')
  const convertedMp3 = Buffer.from('FAKE-CONVERTED-MP3')
  const fakeFfmpeg = writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
const countFile = ${JSON.stringify(countFile)}
const count = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0
writeFileSync(countFile, String(count + 1))
writeFileSync(args[args.length - 1], ${JSON.stringify(convertedMp3.toString('utf8'))})
`)
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
  })
  try {
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    assert.equal((await waitForJob(app.url, started.job.id)).status, 'done')

    const response = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/audio`, { method: 'POST' })
    assert.equal(response.status, 201)
    const { audio, existing } = await response.json()
    assert.equal(existing, false)
    assert.equal(audio.id, `audio-${TEST_VIDEO_ID}`)
    assert.equal(audio.type, 'audio')
    assert.equal(audio.title, 'Test video')
    assert.equal(audio.channel, 'Test channel')
    assert.equal(audio.duration, 42)
    assert.equal(audio.mime, 'audio/mpeg')
    assert.equal(audio.size, convertedMp3.length)
    assert.equal(audio.hasThumbnail, true)

    const listed = await (await fetch(`${app.url}/api/videos`)).json()
    assert.equal(listed.videos.length, 2)
    assert.equal(listed.videos[0].id, audio.id)
    assert.equal((await fetch(`${app.url}/api/videos/${audio.id}/stream`)).headers.get('content-type'), 'audio/mpeg')
    assert.equal(await (await fetch(`${app.url}/api/videos/${audio.id}/stream`)).text(), convertedMp3.toString('utf8'))
    assert.deepEqual(
      Buffer.from(await (await fetch(`${app.url}/api/videos/${audio.id}/thumbnail`)).arrayBuffer()),
      FAKE_THUMBNAIL,
    )

    const duplicate = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/audio`, { method: 'POST' })
    assert.equal(duplicate.status, 200)
    assert.equal((await duplicate.json()).existing, true)
    assert.equal(readFileSync(countFile, 'utf8'), '1')
    const invalid = await fetch(`${app.url}/api/videos/${audio.id}/audio`, { method: 'POST' })
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).error.code, 'invalid_type')
    assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), [])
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
      assert.deepEqual(await (await post('upload', { id })).json(), { existing: false, recognitionUpdated: false })
      assert.deepEqual(await (await post('upload', { id })).json(), { existing: true, recognitionUpdated: false })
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

test('manual cloud sync uploads large subtitles and summaries and backfills existing cloud media', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ytb-sync-recognition-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const uploadToken = 'test-recognition-sync'
  let round = 1
  let segmentCount = 1200
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url === '/v1/audio/transcriptions') {
      const segments = Array.from({ length: segmentCount }, (_, i) => ({
        start: i * 1.5,
        end: i * 1.5 + 1.4,
        text: `第${i}段识别字幕带云搜暗号${round}，用于验证字幕通过请求体完整上传。`,
      }))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: segments.map(segment => segment.text).join(''), segments }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const systemPrompt = payload.messages?.[0]?.content ?? ''
      const content = systemPrompt.includes('思维导图')
        ? `<div class="mind-map-root"><strong>第${round}轮导图</strong></div>`
        : systemPrompt.includes('章节')
          ? `## 第${round}轮章节\n章节要点${round}`
          : `第${round}轮总结摘要 SUMMARY-MARK-${round}`
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => provider.close(resolve)))
  const modelBaseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const fakeFfmpeg = writeExecutable(base, 'fake-ffmpeg', `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
writeFileSync(args[args.length - 1], 'FAKE-EXTRACTED-MP3')
`)

  const destDataDir = path.join(base, 'dest')
  const srcDataDir = path.join(base, 'src')
  const dest = await launch({ dataDir: destDataDir, uploadToken })
  const src = await launch({
    dataDir: srcDataDir, uploadToken, cloudUrl: dest.url,
    ytDlpPath: writeExecutable(base, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
    asrBaseUrl: modelBaseUrl, asrApiKey: 'asr-secret', asrModel: 'whisper-1',
    chatBaseUrl: modelBaseUrl, chatApiKey: 'test-chat-key', chatModel: 'gpt-4o-mini',
  })
  const post = (root, route, body) => fetch(`${root}/api/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const runRecognition = async id => {
    const response = await fetch(`${src.url}/api/videos/${id}/summary`, { method: 'POST' })
    assert.equal(response.status, 200)
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)))
  }
  const getSummary = async (root, id) => {
    const response = await fetch(`${root}/api/videos/${id}/summary`)
    assert.equal(response.status, 200)
    return response.json()
  }

  try {
    const downloadedIds = {}
    for (const type of ['video', 'audio']) {
      const { job } = await (await post(src.url, 'download', { url: 'https://www.bilibili.com/video/BV18Ekxz5ENM', type })).json()
      assert.equal((await waitForJob(src.url, job.id)).status, 'done')
      downloadedIds[type] = job.videoId
    }
    const audioId = downloadedIds.audio
    const videoId = downloadedIds.video

    // 1. Media reaches the cloud before recognition exists; no summary is uploaded yet.
    assert.deepEqual(await (await post(src.url, 'upload', { id: audioId })).json(), {
      existing: false, recognitionUpdated: false,
    })
    assert.equal((await fetch(`${dest.url}/api/videos/${audioId}/summary`)).status, 404)
    const cloudMediaFile = path.join(destDataDir, 'videos', `${audioId}.mp3`)
    const cloudMediaIno = statSync(cloudMediaFile).ino
    const cloudLibraryBefore = readFileSync(path.join(destDataDir, 'library.json'), 'utf8')

    // 2. Recognition runs locally (>100 KB JSON, far beyond the ~16 KB HTTP header limit),
    //    then manual cloud sync backfills recognition onto the already-existing cloud media.
    await runRecognition(audioId)
    assert.ok(statSync(path.join(srcDataDir, 'summaries', `${audioId}.json`)).size > 100 * 1024)
    const srtContent = '1\n00:00:00,000 --> 00:00:01,400\n第0段中文字幕\n'
    writeFileSync(path.join(srcDataDir, 'subtitles', `${audioId}.zh-CN.srt`), srtContent, 'utf8')

    assert.deepEqual(await (await post(src.url, 'upload', { id: audioId })).json(), {
      existing: true, recognitionUpdated: true,
    })
    const localAudioSummary = await getSummary(src.url, audioId)
    assert.equal(localAudioSummary.subtitles.length, 1200)
    assert.deepEqual(await getSummary(dest.url, audioId), localAudioSummary)

    // Media bytes, cover, and library.json on the receiver were not rewritten or duplicated.
    assert.equal(statSync(cloudMediaFile).ino, cloudMediaIno)
    assert.equal(readFileSync(path.join(destDataDir, 'library.json'), 'utf8'), cloudLibraryBefore)
    assert.equal(readFileSync(path.join(destDataDir, 'subtitles', `${audioId}.zh-CN.srt`), 'utf8'), srtContent)
    const cloudList = (await (await fetch(`${dest.url}/api/videos`)).json()).videos
    assert.equal(cloudList.length, 1)
    assert.equal(cloudList[0].hasSummary, true)

    // Search on the receiver matches the synced subtitles.
    const search = await (await fetch(`${dest.url}/api/search?q=${encodeURIComponent('云搜暗号1')}`)).json()
    assert.deepEqual(search.results.map(item => item.id), [audioId])

    // 3. A brand-new video with recognition uploads media, cover, and recognition together.
    await runRecognition(videoId)
    assert.deepEqual(await (await post(src.url, 'upload', { id: videoId })).json(), {
      existing: false, recognitionUpdated: true,
    })
    assert.deepEqual(await getSummary(dest.url, videoId), await getSummary(src.url, videoId))
    assert.deepEqual(Buffer.from(await (await fetch(`${dest.url}/api/videos/${videoId}/stream`)).arrayBuffer()), FAKE_VIDEO)
    assert.deepEqual(Buffer.from(await (await fetch(`${dest.url}/api/videos/${videoId}/thumbnail`)).arrayBuffer()), FAKE_THUMBNAIL)
    assert.equal(JSON.parse(readFileSync(path.join(destDataDir, 'summaries', `${videoId}.json`), 'utf8')).version, 1)

    // 4. Re-running recognition and syncing again replaces the cloud copy with fresh results.
    round = 2
    segmentCount = 3
    await runRecognition(audioId)
    assert.deepEqual(await (await post(src.url, 'upload', { id: audioId })).json(), {
      existing: true, recognitionUpdated: true,
    })
    const refreshedCloudSummary = await getSummary(dest.url, audioId)
    assert.deepEqual(refreshedCloudSummary, await getSummary(src.url, audioId))
    assert.equal(refreshedCloudSummary.subtitles.length, 3)
    assert.match(refreshedCloudSummary.summary, /第2轮总结摘要/)
  } finally {
    await src.close()
    await dest.close()
  }
})

test('cloud recognition sync never clears receiver data with empty results and rejects bad payloads atomically', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ytb-sync-recognition-guard-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const uploadToken = 'test-recognition-guard'
  const destDataDir = path.join(base, 'dest')
  const srcDataDir = path.join(base, 'src')
  const dest = await launch({ dataDir: destDataDir, uploadToken })
  const src = await launch({
    dataDir: srcDataDir, uploadToken, cloudUrl: dest.url,
    ytDlpPath: writeExecutable(base, 'fake-yt-dlp', fakeYtDlpSource()),
  })
  const post = (root, route, body) => fetch(`${root}/api/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const cloudSummaryFile = path.join(destDataDir, 'summaries', `${TEST_VIDEO_ID}.json`)
  const readCloudSummary = async () => {
    const response = await fetch(`${dest.url}/api/videos/${TEST_VIDEO_ID}/summary`)
    assert.equal(response.status, 200)
    return response.json()
  }
  const importRaw = (meta, body) => fetch(`${dest.url}/api/import`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${uploadToken}`,
      'x-media': Buffer.from(JSON.stringify(meta)).toString('base64url'),
      'content-length': String(body.length),
    },
    body,
  })

  try {
    const { job } = await (await post(src.url, 'download', { url: `https://youtu.be/${TEST_VIDEO_ID}`, type: 'video' })).json()
    assert.equal((await waitForJob(src.url, job.id)).status, 'done')
    assert.deepEqual(await (await post(src.url, 'upload', { id: TEST_VIDEO_ID })).json(), {
      existing: false, recognitionUpdated: false,
    })

    // Recognition exists only on the receiver. Syncing a sender without recognition must not wipe it.
    writeFileSync(cloudSummaryFile, JSON.stringify({
      version: 1, id: TEST_VIDEO_ID, subtitles: [{ start: 0, end: 2, text: '云端本地字幕' }],
      summary: '仅云端存在的识别结果', chapterSummary: '', mindmap: '', updatedAt: '2026-12-29T00:00:00.000Z',
    }), 'utf8')
    assert.deepEqual(await (await post(src.url, 'upload', { id: TEST_VIDEO_ID })).json(), {
      existing: true, recognitionUpdated: false,
    })
    assert.equal((await readCloudSummary()).summary, '仅云端存在的识别结果')

    // A corrupt local recognition file fails visibly instead of silently uploading media without subtitles.
    const srcSummaryFile = path.join(srcDataDir, 'summaries', `${TEST_VIDEO_ID}.json`)
    writeFileSync(srcSummaryFile, '{not-json', 'utf8')
    const corruptUpload = await post(src.url, 'upload', { id: TEST_VIDEO_ID })
    assert.equal(corruptUpload.status, 500)
    assert.equal((await corruptUpload.json()).error.code, 'summary_corrupt')
    assert.equal((await readCloudSummary()).summary, '仅云端存在的识别结果')
    rmSync(srcSummaryFile, { force: true })

    const baseMeta = {
      id: TEST_VIDEO_ID, type: 'video', title: 'Test video', url: `https://www.youtube.com/watch?v=${TEST_VIDEO_ID}`,
      ext: '.mp4', size: FAKE_VIDEO.length, coverExt: '.webp', coverSize: FAKE_THUMBNAIL.length,
    }
    // Malformed recognition JSON for an existing cloud item is rejected before touching saved data.
    const badSegment = Buffer.from('{"summary": broken', 'utf8')
    const badExisting = await importRaw(
      { ...baseMeta, recognitionSize: badSegment.length },
      Buffer.concat([FAKE_THUMBNAIL, FAKE_VIDEO, badSegment]),
    )
    assert.equal(badExisting.status, 400)
    assert.equal((await badExisting.json()).error.code, 'invalid_upload')
    assert.equal((await readCloudSummary()).summary, '仅云端存在的识别结果')

    // Malformed recognition JSON for a brand-new item must not leave media, library rows, or temp files behind.
    const otherId = 'TestVideo02'
    const badNew = await importRaw(
      {
        ...baseMeta, id: otherId, url: `https://youtu.be/${otherId}`, recognitionSize: badSegment.length,
      },
      Buffer.concat([FAKE_THUMBNAIL, FAKE_VIDEO, badSegment]),
    )
    assert.equal(badNew.status, 400)
    assert.equal((await badNew.json()).error.code, 'invalid_upload')
    assert.equal((await (await fetch(`${dest.url}/api/videos`)).json()).videos.length, 1)
    assert.equal(existsSync(path.join(destDataDir, 'videos', `${otherId}.mp4`)), false)
    assert.equal(existsSync(path.join(destDataDir, 'summaries', `${otherId}.json`)), false)
    assert.deepEqual(readdirSync(path.join(destDataDir, 'tmp')), [])
    assert.ok(readdirSync(path.join(destDataDir, 'summaries')).every(name => !name.endsWith('.tmp')))

    // Invalid recognitionSize and spoofed inner id are rejected / normalized to the URL-derived id.
    const negativeSize = await importRaw({ ...baseMeta, recognitionSize: -1 }, Buffer.concat([FAKE_THUMBNAIL, FAKE_VIDEO]))
    assert.equal(negativeSize.status, 400)

    const goodSegment = Buffer.from(JSON.stringify({
      id: 'spoofed-id', summary: '更新后的摘要',
      subtitles: [{ start: -4, end: 3, text: '有效字幕' }, { start: null, end: null, text: '   ' }],
    }), 'utf8')
    const goodImport = await importRaw(
      { ...baseMeta, recognitionSize: goodSegment.length },
      Buffer.concat([FAKE_THUMBNAIL, FAKE_VIDEO, goodSegment]),
    )
    assert.equal(goodImport.status, 200)
    assert.deepEqual(await goodImport.json(), { id: TEST_VIDEO_ID, existing: true, recognitionUpdated: true })
    const normalized = await readCloudSummary()
    assert.equal(normalized.summary, '更新后的摘要')
    assert.deepEqual(normalized.subtitles, [{ start: 0, end: 3, text: '有效字幕' }])
    assert.equal(JSON.parse(readFileSync(cloudSummaryFile, 'utf8')).id, TEST_VIDEO_ID)
  } finally {
    await src.close()
    await dest.close()
  }
})

test('automatic sync uploads only downloads completed while the setting is enabled', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ytb-auto-sync-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const uploadToken = 'test-auto-sync'
  const dest = await launch({ dataDir: path.join(base, 'dest'), uploadToken })
  const src = await launch({
    dataDir: path.join(base, 'src'), uploadToken, cloudUrl: dest.url,
    ytDlpPath: writeExecutable(base, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: writeExecutable(base, 'fake-ffmpeg', `#!${process.execPath}\nprocess.exit(0)`),
  })
  const post = body => fetch(`${src.url}/api/download`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  try {
    const first = await (await post({ url: 'https://www.bilibili.com/video/BV18Ekxz5ENM', type: 'video' })).json()
    assert.equal((await waitForJob(src.url, first.job.id)).status, 'done')
    assert.deepEqual((await (await fetch(`${dest.url}/api/videos`)).json()).videos, [])

    const enabled = await fetch(`${src.url}/api/settings`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ download: { autoSync: true } }),
    })
    assert.equal(enabled.status, 200)
    assert.deepEqual((await enabled.json()).download, {
      autoSync: true, retries: 3, maxConcurrent: 2, metadataTimeoutMs: 60000,
      ytDlpArgs: '[]', overridden: true, cloudConfigured: true,
    })

    const second = await (await post({ url: 'https://www.bilibili.com/video/BV18Ekxz5ENM', type: 'audio' })).json()
    const completed = await waitForJob(src.url, second.job.id)
    assert.equal(completed.status, 'done', JSON.stringify(completed.syncError))
    assert.equal(completed.syncError, null)
    const cloud = (await (await fetch(`${dest.url}/api/videos`)).json()).videos
    assert.deepEqual(cloud.map(video => video.id), [second.job.videoId])
    assert.equal((await (await fetch(`${src.url}/api/videos`)).json()).videos.length, 2)
  } finally {
    await src.close()
    await dest.close()
  }
})

test('automatic sync failure preserves the local download and reports a separate error', async t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ytb-auto-sync-failure-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const app = await launch({
    dataDir: path.join(base, 'data'),
    ytDlpPath: writeExecutable(base, 'fake-yt-dlp', fakeYtDlpSource()),
  })
  try {
    const enabled = await fetch(`${app.url}/api/settings`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ download: { autoSync: true } }),
    })
    assert.equal(enabled.status, 200)
    assert.equal((await enabled.json()).download.cloudConfigured, false)
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    const completed = await waitForJob(app.url, started.job.id)
    assert.equal(completed.status, 'done')
    assert.equal(completed.error, null)
    assert.equal(completed.syncError.code, 'upload_config')
    assert.equal((await (await fetch(`${app.url}/api/videos`)).json()).videos.length, 1)
  } finally {
    await app.close()
  }
})

test('summary, chapter, and mindmap share one chat model with different system prompts', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-summary-'))
  const dataDir = path.join(workspace, 'data')
  const requests = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ url: req.url, headers: req.headers, body })
    if (req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        text: '第一句。第二句。',
        segments: [
          { start: 0, end: 1.4, text: '第一句。' },
          { start: 1.4, end: 2.8, text: '第二句。' },
        ],
      }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      const payload = JSON.parse(body.toString('utf8'))
      const systemPrompt = payload.messages?.[0]?.content ?? ''
      const chapters = systemPrompt.includes('章节')
      const mindmap = systemPrompt.includes('思维导图')
      const first = mindmap
        ? '<div class="mind-map-root"><strong>主题</strong></div>'
        : chapters ? '## 第一章\n' : '这是'
      const second = mindmap
        ? '<ul class="mind-map-branches"><li>要点</li></ul>'
        : chapters ? '章节要点。' : '内容总结。'
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: first } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: second } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const address = provider.address()
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const fakeFfmpeg = writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
writeFileSync(args[args.length - 1], 'FAKE-EXTRACTED-MP3')
`)
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
    asrBaseUrl: baseUrl,
    asrApiKey: 'asr-secret',
    asrModel: 'whisper-1',
    chatBaseUrl: baseUrl,
    chatApiKey: 'chat-secret',
    chatModel: 'gpt-4o-mini',
  })
  try {
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    assert.equal((await waitForJob(app.url, started.job.id)).status, 'done')

    const response = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`, { method: 'POST' })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /application\/x-ndjson/)
    assert.equal(response.headers.get('x-accel-buffering'), 'no')
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events.filter(event => event.type === 'status').map(event => event.phase), ['transcribing', 'summarizing', 'chapters', 'mindmap'], JSON.stringify(events))
    assert.deepEqual(events.filter(event => event.type === 'subtitle'), [
      { type: 'subtitle', start: 0, end: 1.4, text: '第一句。' },
      { type: 'subtitle', start: 1.4, end: 2.8, text: '第二句。' },
    ])
    assert.equal(events.filter(event => event.type === 'summary_delta').map(event => event.delta).join(''), '这是内容总结。')
    assert.equal(events.filter(event => event.type === 'chapter_delta').map(event => event.delta).join(''), '## 第一章\n章节要点。')
    assert.equal(events.filter(event => event.type === 'mindmap_delta').map(event => event.delta).join(''), '<div class="mind-map-root"><strong>主题</strong></div><ul class="mind-map-branches"><li>要点</li></ul>')
    assert.equal(events.at(-1).type, 'done')

    assert.equal(requests.length, 4)
    assert.equal(requests[0].url, '/v1/audio/transcriptions')
    assert.equal(requests[0].headers.authorization, 'Bearer asr-secret')
    const multipart = requests[0].body.toString('latin1')
    assert.match(multipart, /filename="audio\.mp3"/)
    assert.match(multipart, /name="model"\r\n\r\nwhisper-1/)
    assert.match(multipart, /name="response_format"\r\n\r\nverbose_json/)
    assert.doesNotMatch(multipart, /name="stream"/)
    assert.match(multipart, /FAKE-EXTRACTED-MP3/)
    assert.equal(requests[1].url, '/v1/chat/completions')
    assert.equal(requests[1].headers.authorization, 'Bearer chat-secret')
    const chat = JSON.parse(requests[1].body.toString('utf8'))
    assert.equal(chat.model, 'gpt-4o-mini')
    assert.equal(chat.stream, true)
    assert.match(chat.messages[0].content, /视频内容总结助手/)
    assert.match(chat.messages[1].content, /\[0 - 1.4\]: 第一句。\n\[1.4 - 2.8\]: 第二句。/)
    const chapterChat = JSON.parse(requests[2].body.toString('utf8'))
    assert.equal(chapterChat.model, chat.model)
    assert.equal(requests[2].headers.authorization, requests[1].headers.authorization)
    assert.match(chapterChat.messages[0].content, /视频章节总结助手/)
    assert.equal(chapterChat.messages[1].content, chat.messages[1].content)
    const mindmapChat = JSON.parse(requests[3].body.toString('utf8'))
    assert.equal(mindmapChat.model, chat.model)
    assert.equal(requests[3].headers.authorization, requests[1].headers.authorization)
    assert.match(mindmapChat.messages[0].content, /视频思维导图助手/)
    assert.match(mindmapChat.messages[0].content, /HTML/)
    assert.equal(mindmapChat.messages[1].content, chat.messages[1].content)
    const savedResponse = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`)
    assert.equal(savedResponse.status, 200)
    const saved = await savedResponse.json()
    assert.deepEqual(saved.subtitles.map(segment => segment.text), ['第一句。', '第二句。'])
    assert.equal(saved.summary, '这是内容总结。')
    assert.equal(saved.chapterSummary, '## 第一章\n章节要点。')
    assert.equal(saved.mindmap, '<div class="mind-map-root"><strong>主题</strong></div><ul class="mind-map-branches"><li>要点</li></ul>')
    assert.equal(saved.asrModel, 'whisper-1')
    assert.equal(saved.chatModel, 'gpt-4o-mini')
    assert.equal(typeof saved.updatedAt, 'string')
    const savedFile = path.join(dataDir, 'summaries', `${TEST_VIDEO_ID}.json`)
    assert.equal(existsSync(savedFile), true)
    const subtitleHit = await (await fetch(`${app.url}/api/search?q=${encodeURIComponent('第二句')}`)).json()
    assert.equal(subtitleHit.total, 1)
    assert.deepEqual(subtitleHit.results[0].matches.map(match => [match.field, match.start, match.end]), [['subtitle', 1.4, 2.8]])
    const summaryHit = await (await fetch(`${app.url}/api/search?q=${encodeURIComponent('内容总结')}`)).json()
    assert.deepEqual(summaryHit.results.map(result => result.id), [TEST_VIDEO_ID])
    assert.deepEqual(summaryHit.results[0].matches.map(match => match.text), ['这是内容总结。'])
    const listedWithSummary = await (await fetch(`${app.url}/api/videos`)).json()
    assert.equal(listedWithSummary.videos[0].hasSummary, true)
    assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), [])

    app.app.options.asrModel = 'gpt-4o-transcribe'
    app.app.options.asrPrompt = '术语：DeepSeek\\n第二行'
    app.app.options.chatSystemPrompt = '自定义系统\\n提示'
    app.app.options.chatChapterSystemPrompt = '自定义章节系统\\n提示'
    app.app.options.chatMindmapSystemPrompt = '自定义思维导图系统\\n提示'
    app.app.options.chatUserPrompt = '标题={{title}}\\n字幕={{transcript}}'
    const gptResponse = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`, { method: 'POST' })
    assert.equal(gptResponse.status, 200)
    const gptEvents = (await gptResponse.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(gptEvents.filter(event => event.type === 'subtitle'), [
      { type: 'subtitle', start: 0, end: 1.4, text: '第一句。' },
      { type: 'subtitle', start: 1.4, end: 2.8, text: '第二句。' },
    ])
    assert.equal(gptEvents.filter(event => event.type === 'summary_delta').map(event => event.delta).join(''), '这是内容总结。')
    assert.equal(gptEvents.at(-1).type, 'done')
    assert.equal(requests.length, 8)
    const gptMultipart = requests[4].body.toString('latin1')
    assert.match(gptMultipart, /name="model"\r\n\r\ngpt-4o-transcribe/)
    assert.match(gptMultipart, /name="response_format"\r\n\r\njson/)
    assert.doesNotMatch(gptMultipart, /name="stream"/)
    assert.match(requests[4].body.toString('utf8'), /name="prompt"\r\n\r\n术语：DeepSeek\r?\n第二行/)
    const customChat = JSON.parse(requests[5].body.toString('utf8'))
    assert.equal(customChat.messages[0].content, '自定义系统\n提示')
    assert.equal(customChat.messages[1].content, '标题=Test video\n字幕=[0 - 1.4]: 第一句。\n[1.4 - 2.8]: 第二句。')
    const customChapterChat = JSON.parse(requests[6].body.toString('utf8'))
    assert.equal(customChapterChat.model, customChat.model)
    assert.equal(customChapterChat.messages[0].content, '自定义章节系统\n提示')
    assert.equal(customChapterChat.messages[1].content, customChat.messages[1].content)
    const customMindmapChat = JSON.parse(requests[7].body.toString('utf8'))
    assert.equal(customMindmapChat.model, customChat.model)
    assert.equal(customMindmapChat.messages[0].content, '自定义思维导图系统\n提示')
    assert.equal(customMindmapChat.messages[1].content, customChat.messages[1].content)
    const deleted = await (await fetch(`${app.url}/api/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [TEST_VIDEO_ID] }),
    })).json()
    assert.equal(deleted.deleted, 1)
    assert.equal(existsSync(savedFile), false)
    assert.equal((await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`)).status, 404)
    assert.deepEqual((await (await fetch(`${app.url}/api/search?q=${encodeURIComponent('第二句')}`)).json()).results, [])
  } finally {
    await app.close()
    await new Promise(resolve => {
      provider.close(resolve)
      provider.closeAllConnections?.()
    })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('question endpoint answers from saved timestamped subtitles with streaming and history', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-question-'))
  const dataDir = path.join(workspace, 'data')
  mkdirSync(path.join(dataDir, 'videos'), { recursive: true })
  mkdirSync(path.join(dataDir, 'summaries'), { recursive: true })
  const id = 'audio-qa'
  writeFileSync(path.join(dataDir, 'videos', `${id}.mp3`), 'FAKE-SOURCE')
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
    version: 1,
    videos: [{
      id, type: 'audio', title: 'QA clip', channel: 'Demo', duration: 3, size: 11, mime: 'audio/mpeg',
      url: 'https://www.youtube.com/watch?v=audio-qa', filename: `videos/${id}.mp3`, createdAt: '2026-12-20T10:00:00.000Z',
    }],
  }))
  const requests = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ url: req.url, headers: req.headers, body })
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '回答' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '引用 [0 - 1.5]。' } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const app = await launch({
    dataDir,
    chatBaseUrl: baseUrl,
    chatApiKey: 'chat-secret',
    chatModel: 'gpt-4o-mini',
  })
  const ask = body => fetch(`${app.url}/api/videos/${id}/question`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  try {
    const notReady = await ask({ question: '第一句说了什么？' })
    assert.equal(notReady.status, 409)
    assert.equal((await notReady.json()).error.code, 'question_not_ready')

    writeFileSync(path.join(dataDir, 'summaries', `${id}.json`), JSON.stringify({
      version: 1,
      id,
      subtitles: [
        { start: 0, end: 1.5, text: '第一句。' },
        { start: 1.5, end: 3, text: '第二句。' },
      ],
      summary: 'saved',
      chapterSummary: '',
      updatedAt: '2026-12-20T10:00:00.000Z',
    }))
    const empty = await ask({ question: '   ' })
    assert.equal(empty.status, 400)
    assert.equal((await empty.json()).error.code, 'bad_request')

    const response = await ask({
      question: '第一句说了什么？',
      history: [{ question: '前一个问题', answer: '前一个回答' }],
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /application\/x-ndjson/)
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events, [
      { type: 'question_delta', delta: '回答' },
      { type: 'question_delta', delta: '引用 [0 - 1.5]。' },
      { type: 'done' },
    ])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/v1/chat/completions')
    assert.equal(requests[0].headers.authorization, 'Bearer chat-secret')
    const chat = JSON.parse(requests[0].body.toString('utf8'))
    assert.equal(chat.model, 'gpt-4o-mini')
    assert.equal(chat.stream, true)
    assert.match(chat.messages[0].content, /视频与音频内容问答助手/)
    assert.match(chat.messages[0].content, /时间戳/)
    const userContent = chat.messages[1].content
    assert.match(userContent, /视频标题：QA clip/)
    assert.match(userContent, /\[0 - 1.5\]: 第一句。/)
    assert.match(userContent, /\[1.5 - 3\]: 第二句。/)
    assert.match(userContent, /历史对话：\n用户：前一个问题\n助手：前一个回答/)
    assert.match(userContent, /用户问题：第一句说了什么？/)
  } finally {
    await app.close()
    await new Promise(resolve => {
      provider.close(resolve)
      provider.closeAllConnections?.()
    })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('MOSS-Transcribe-Diarize output becomes unified [start - end] lines and speaker labels stay out of dubbing', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-moss-'))
  const dataDir = path.join(workspace, 'data')
  mkdirSync(path.join(dataDir, 'videos'), { recursive: true })
  writeFileSync(path.join(dataDir, 'videos', 'audio-moss.mp3'), 'FAKE-SOURCE')
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
    version: 1,
    videos: [{
      id: 'audio-moss', type: 'audio', title: 'Moss clip', channel: 'Demo', duration: 13.22, size: 11, mime: 'audio/mpeg',
      url: 'https://www.youtube.com/watch?v=audio-moss', filename: 'videos/audio-moss.mp3', createdAt: '2026-12-20T10:00:00.000Z',
    }],
  }))
  const requests = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ url: req.url, headers: req.headers, body })
    if (req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      // The diarization service flattens everything into one text with inline "[0.06][S01]" markers;
      // only the segments carry clean lines, and each one is prefixed with its speaker label.
      res.end(JSON.stringify({
        text: '[0.06][S01]大家好，这里是Soul Sense TW电台[3.04][3.11][S01]今天为大家带来朗诵的选手是[5.82][12.35][S02]大家好[13.22]',
        language: 'zh',
        duration: 13.22,
        segments: [
          { start: 0.06, end: 3.04, text: '[S01] 大家好，这里是Soul Sense TW电台', speaker_id: 'S01' },
          { start: 3.11, end: 5.82, text: '[S01] 今天为大家带来朗诵的选手是', speaker_id: 'S01' },
          { start: 12.35, end: 13.22, text: '[S02] 大家好', speaker_id: 'S02' },
        ],
      }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      const payload = JSON.parse(body.toString('utf8'))
      const systemPrompt = payload.messages?.[0]?.content ?? ''
      res.writeHead(200, { 'content-type': 'application/json' })
      const content = payload.stream
        ? systemPrompt.includes('思维导图')
          ? '<div class="mind-map-root"><strong>MOSS</strong></div><ul><li>要点</li></ul>'
          : systemPrompt.includes('章节')
            ? '## 第一章\nMOSS 章节要点。'
            : '内容总结。'
        : '[1] 大家好，这里是电台。\n[2] 今天为大家带来朗诵的选手是\n[3] 大家好'
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
      return
    }
    if (req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      res.end(Buffer.from('FAKE-SPEECH'))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const fakeFfmpeg = writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
writeFileSync(args[args.length - 1], 'FAKE-EXTRACTED-MP3')
`)
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
    asrType: 'MOSS-Transcribe-Diarize',
    asrBaseUrl: baseUrl,
    asrApiKey: 'asr-secret',
    asrModel: 'MOSS-Transcribe-Diarize',
    chatBaseUrl: baseUrl,
    chatApiKey: 'chat-secret',
    chatModel: 'gpt-4o-mini',
    ttsBaseUrl: baseUrl,
    ttsApiKey: 'tts-secret',
    ttsModel: 'tts-1',
    ttsVoice: 'nova',
  })
  const readEvents = async response => (await response.text()).trim().split('\n').map(line => JSON.parse(line))
  const speechRequests = () => requests.filter(request => request.url === '/v1/audio/speech')
  try {
    const summary = await fetch(`${app.url}/api/videos/audio-moss/summary`, { method: 'POST' })
    assert.equal(summary.status, 200)
    const events = await readEvents(summary)
    assert.equal(events.at(-1).type, 'done')
    // The speaker label stays in the transcript; the segments keep their timestamps.
    assert.deepEqual(events.filter(event => event.type === 'subtitle'), [
      { type: 'subtitle', start: 0.06, end: 3.04, text: '[S01] 大家好，这里是Soul Sense TW电台' },
      { type: 'subtitle', start: 3.11, end: 5.82, text: '[S01] 今天为大家带来朗诵的选手是' },
      { type: 'subtitle', start: 12.35, end: 13.22, text: '[S02] 大家好' },
    ])
    assert.equal(requests[0].url, '/v1/audio/transcriptions')
    const multipart = requests[0].body.toString('utf8')
    assert.match(multipart, /name="model"\r\n\r\nMOSS-Transcribe-Diarize/)
    assert.match(multipart, /name="response_format"\r\n\r\njson/)
    // The chat model receives the unified layout, never the service's flattened text.
    const chat = JSON.parse(requests[1].body.toString('utf8'))
    assert.equal(chat.messages[1].content, [
      '视频标题：Moss clip',
      '',
      '字幕内容：',
      '[0.06 - 3.04]: [S01] 大家好，这里是Soul Sense TW电台',
      '[3.11 - 5.82]: [S01] 今天为大家带来朗诵的选手是',
      '[12.35 - 13.22]: [S02] 大家好',
    ].join('\n'))
    const chapterChat = JSON.parse(requests[2].body.toString('utf8'))
    assert.equal(chapterChat.model, chat.model)
    assert.match(chapterChat.messages[0].content, /视频章节总结助手/)
    assert.equal(chapterChat.messages[1].content, chat.messages[1].content)
    const mindmapChat = JSON.parse(requests[3].body.toString('utf8'))
    assert.equal(mindmapChat.model, chat.model)
    assert.match(mindmapChat.messages[0].content, /视频思维导图助手/)
    assert.equal(mindmapChat.messages[1].content, chat.messages[1].content)
    const saved = await (await fetch(`${app.url}/api/videos/audio-moss/summary`)).json()
    assert.deepEqual(saved.subtitles, [
      { start: 0.06, end: 3.04, text: '[S01] 大家好，这里是Soul Sense TW电台' },
      { start: 3.11, end: 5.82, text: '[S01] 今天为大家带来朗诵的选手是' },
      { start: 12.35, end: 13.22, text: '[S02] 大家好' },
    ])
    assert.equal(saved.asrModel, 'MOSS-Transcribe-Diarize')
    assert.equal(saved.chapterSummary, '## 第一章\nMOSS 章节要点。')
    assert.equal(saved.mindmap, '<div class="mind-map-root"><strong>MOSS</strong></div><ul><li>要点</li></ul>')

    // Dubbing reuses the saved subtitles, so the speaker labels must be stripped before translation and speech.
    const dub = await fetch(`${app.url}/api/videos/audio-moss/dub`, { method: 'POST' })
    assert.equal(dub.status, 200)
    const dubEvents = await readEvents(dub)
    assert.equal(dubEvents.at(-1).type, 'done')
    assert.equal(dubEvents.at(-1).audio.id, 'dub-audio-moss')
    assert.equal(requests.filter(request => request.url === '/v1/audio/transcriptions').length, 1, 'saved subtitles skip ASR')
    const translation = JSON.parse(requests[4].body.toString('utf8'))
    assert.equal(translation.messages[1].content, '[1] 大家好，这里是Soul Sense TW电台\n[2] 今天为大家带来朗诵的选手是\n[3] 大家好')
    const speechInputs = speechRequests().map(request => JSON.parse(request.body.toString('utf8')).input).sort()
    assert.deepEqual(speechInputs, ['大家好', '大家好，这里是电台。', '今天为大家带来朗诵的选手是'].sort())
    assert.equal(speechInputs.some(input => input.includes('[S')), false)
    const dubbedSubtitles = JSON.parse(readFileSync(path.join(dataDir, 'summaries', 'dub-audio-moss.json'), 'utf8'))
    assert.deepEqual(dubbedSubtitles.subtitles.map(segment => segment.text), ['大家好，这里是电台。', '今天为大家带来朗诵的选手是', '大家好'])
  } finally {
    await app.close()
    await new Promise(resolve => {
      provider.close(resolve)
      provider.closeAllConnections?.()
    })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('closing a content summary stops audio extraction and removes temporary files', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-summary-abort-'))
  const dataDir = path.join(workspace, 'data')
  const pidFile = path.join(workspace, 'ffmpeg.pid')
  const fakeFfmpeg = writeExecutable(workspace, 'stalling-ffmpeg', `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
setInterval(() => {}, 1000)
`)
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
  })
  const controller = new AbortController()
  try {
    const started = await (await fetch(`${app.url}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `https://youtu.be/${TEST_VIDEO_ID}` }),
    })).json()
    assert.equal((await waitForJob(app.url, started.job.id)).status, 'done')
    const response = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`, {
      method: 'POST', signal: controller.signal,
    })
    assert.equal(response.status, 200)
    const startDeadline = Date.now() + 2000
    while (!existsSync(pidFile) && Date.now() < startDeadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(existsSync(pidFile), true, 'ffmpeg did not start')
    const duplicate = await fetch(`${app.url}/api/videos/${TEST_VIDEO_ID}/summary`, { method: 'POST' })
    assert.equal(duplicate.status, 409)
    assert.equal((await duplicate.json()).error.code, 'summary_active')
    controller.abort()
    await assert.rejects(response.text())
    const cleanupDeadline = Date.now() + 2000
    while (readdirSync(path.join(dataDir, 'tmp')).length > 0 && Date.now() < cleanupDeadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), [])
  } finally {
    controller.abort()
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('Chinese dubbing reuses ASR subtitles, translates with chat fallback, synthesizes speech, and adds an audio record', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-dub-'))
  const dataDir = path.join(workspace, 'data')
  mkdirSync(path.join(dataDir, 'videos'), { recursive: true })
  mkdirSync(path.join(dataDir, 'summaries'), { recursive: true })
  const record = id => ({
    id, type: 'audio', title: `Clip ${id}`, channel: 'Demo', duration: 12, size: 12, mime: 'audio/mpeg',
    url: `https://www.youtube.com/watch?v=${id}`, filename: `videos/${id}.mp3`, createdAt: '2026-12-20T10:00:00.000Z',
  })
  for (const id of ['audio-a', 'audio-b', 'audio-c']) writeFileSync(path.join(dataDir, 'videos', `${id}.mp3`), `FAKE-SOURCE-${id}`)
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
    version: 1,
    videos: [record('audio-a'), record('audio-b'), record('audio-c')],
  }))
  // A saved recognition result lets the second dubbing skip ASR entirely.
  writeFileSync(path.join(dataDir, 'summaries', 'audio-b.json'), JSON.stringify({
    version: 1,
    id: 'audio-b',
    subtitles: [{ start: 0, end: 1, text: 'Saved line one.' }, { start: 1, end: 2, text: 'Saved line two.' }],
    summary: 'saved',
  }))

  const requests = []
  const translations = [
    '[1] 你好，世界。\n[2] 这是一个测试。',
    '[1] 重新生成的第一句。\n[2] 重新生成的第二句。',
    '[1] 衍生音频再次生成的第一句。\n[2] 衍生音频再次生成的第二句。',
    '[1] 保存的第一句。',
  ]
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    requests.push({ url: req.url, headers: req.headers, body })
    if (req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        text: 'Hello world. This is a test.',
        segments: [
          { start: 0, end: 1.5, text: 'Hello world.' },
          { start: 1.5, end: 3, text: 'This is a test.' },
        ],
      }))
      return
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: translations.shift() } }] }))
      return
    }
    if (req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      res.end(Buffer.from('FAKE-SPEECH'))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const ffmpegLog = path.join(workspace, 'ffmpeg-args.log')
  const concatListCopy = path.join(workspace, 'concat-list.txt')
  const fakeFfmpeg = writeExecutable(workspace, 'fake-ffmpeg', `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
appendFileSync(${JSON.stringify(ffmpegLog)}, JSON.stringify(args) + '\\n')
if (args.includes('concat') && args.includes('-f')) writeFileSync(${JSON.stringify(concatListCopy)}, readFileSync(args[args.indexOf('-i') + 1]))
writeFileSync(args[args.length - 1], 'FAKE-EXTRACTED-MP3')
`)
  const app = await launch({
    dataDir,
    ytDlpPath: writeExecutable(workspace, 'fake-yt-dlp', fakeYtDlpSource()),
    ffmpegPath: fakeFfmpeg,
    asrBaseUrl: baseUrl,
    asrApiKey: 'asr-secret',
    asrModel: 'whisper-1',
    chatBaseUrl: baseUrl,
    chatApiKey: 'chat-secret',
    chatModel: 'gpt-4o-mini',
    ttsBaseUrl: baseUrl,
    ttsApiKey: 'tts-secret',
    ttsModel: 'tts-1',
    ttsVoice: 'nova',
  })
  const readEvents = async response => (await response.text()).trim().split('\n').map(line => JSON.parse(line))
  const speechRequests = () => requests.filter(request => request.url === '/v1/audio/speech')
  try {
    const response = await fetch(`${app.url}/api/videos/audio-a/dub`, { method: 'POST' })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /application\/x-ndjson/)
    const events = await readEvents(response)
    assert.deepEqual(events.filter(event => event.type === 'status').map(event => event.phase), ['transcribing', 'translating', 'synthesizing', 'assembling'])
    assert.deepEqual(events.filter(event => event.type === 'subtitle'), [
      { type: 'subtitle', start: 0, end: 1.5, text: 'Hello world.' },
      { type: 'subtitle', start: 1.5, end: 3, text: 'This is a test.' },
    ])
    assert.deepEqual(events.filter(event => event.type === 'translation'), [
      { type: 'translation', index: 0, text: '你好，世界。' },
      { type: 'translation', index: 1, text: '这是一个测试。' },
    ])
    assert.deepEqual(events.filter(event => event.type === 'speech').map(event => [event.done, event.total]), [[1, 2], [2, 2]])
    const done = events.at(-1)
    assert.equal(done.type, 'done')
    assert.equal(done.existing, false)
    assert.equal(done.audio.id, 'dub-audio-a')
    assert.equal(done.audio.type, 'audio')
    assert.equal(done.audio.title, 'Clip audio-a（中文配音）')
    assert.equal(done.audio.hasSummary, true)
    assert.equal(done.audio.dubbed, true)
    assert.equal(requests[0].url, '/v1/audio/transcriptions')
    assert.equal(requests[0].headers.authorization, 'Bearer asr-secret')
    // Without TRANSLATE_* settings the chat model, key, and endpoint are reused.
    assert.equal(requests[1].url, '/v1/chat/completions')
    assert.equal(requests[1].headers.authorization, 'Bearer chat-secret')
    const translation = JSON.parse(requests[1].body.toString('utf8'))
    assert.equal(translation.model, 'gpt-4o-mini')
    assert.equal(translation.stream, false)
    assert.match(translation.messages[0].content, /翻译成简体中文/)
    assert.equal(translation.messages[1].content, '[1] Hello world.\n[2] This is a test.')
    assert.equal(speechRequests().length, 2)
    for (const request of speechRequests()) {
      assert.equal(request.headers.authorization, 'Bearer tts-secret')
      const speech = JSON.parse(request.body.toString('utf8'))
      assert.equal(speech.model, 'tts-1')
      assert.equal(speech.voice, 'nova')
      assert.equal(speech.response_format, 'mp3')
    }
    assert.deepEqual(speechRequests().map(request => JSON.parse(request.body.toString('utf8')).input).sort(), ['你好，世界。', '这是一个测试。'].sort())
    const dubbedFile = path.join(dataDir, 'videos', 'dub-audio-a.mp3')
    assert.equal(readFileSync(dubbedFile, 'utf8'), 'FAKE-EXTRACTED-MP3')
    const chineseSummaryFile = path.join(dataDir, 'summaries', 'dub-audio-a.json')
    const chineseSrtFile = path.join(dataDir, 'subtitles', 'dub-audio-a.zh-CN.srt')
    const chineseSummary = JSON.parse(readFileSync(chineseSummaryFile, 'utf8'))
    assert.equal(chineseSummary.id, 'dub-audio-a')
    assert.equal(chineseSummary.sourceId, 'audio-a')
    assert.equal(chineseSummary.language, 'zh-CN')
    assert.equal(chineseSummary.summary, '')
    assert.deepEqual(chineseSummary.subtitles, [
      { start: 0, end: 1.5, text: '你好，世界。' },
      { start: 1.5, end: 3, text: '这是一个测试。' },
    ])
    assert.equal(readFileSync(chineseSrtFile, 'utf8'), [
      '1',
      '00:00:00,000 --> 00:00:01,500',
      '你好，世界。',
      '',
      '2',
      '00:00:01,500 --> 00:00:03,000',
      '这是一个测试。',
      '',
    ].join('\n'))
    const savedChinese = await (await fetch(`${app.url}/api/videos/dub-audio-a/summary`)).json()
    assert.deepEqual(savedChinese.subtitles, chineseSummary.subtitles)
    const listed = await (await fetch(`${app.url}/api/videos`)).json()
    assert.deepEqual(listed.videos.map(video => video.id), ['dub-audio-a', 'audio-a', 'audio-b', 'audio-c'])
    assert.equal(listed.videos[0].duration, null)
    const ffmpegCalls = readFileSync(ffmpegLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(ffmpegCalls.some(args => args.includes('anullsrc=r=24000:cl=mono')), 'a silence gap is generated')
    assert.equal(ffmpegCalls.filter(args => args[args.indexOf('-ar') + 1] === '24000').length, 2, 'each clip is normalized')
    const concat = ffmpegCalls.find(args => args.includes('concat') && args.includes('-f'))
    assert.ok(concat, 'clips are joined with the concat demuxer')
    const concatList = readFileSync(concatListCopy, 'utf8')
    assert.equal(concatList.trim().split('\n').length, 3, 'clip, gap, clip')
    assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), [])

    const again = await fetch(`${app.url}/api/videos/audio-a/dub`, { method: 'POST' })
    assert.equal(again.status, 200)
    assert.match(again.headers.get('content-type') || '', /application\/json/)
    assert.equal((await again.json()).existing, true)
    assert.equal(requests.length, 4)

    // The UI explicitly refreshes an existing dub and replaces it without adding a duplicate record.
    writeFileSync(dubbedFile, 'OLD-DUB')
    const refreshedEvents = await readEvents(await fetch(`${app.url}/api/videos/audio-a/dub?refresh=1`, { method: 'POST' }))
    assert.equal(refreshedEvents.at(-1).type, 'done')
    assert.equal(refreshedEvents.at(-1).existing, false)
    assert.equal(refreshedEvents.at(-1).audio.id, 'dub-audio-a')
    assert.equal(requests.length, 8, 'refreshing runs translation and speech synthesis again')
    assert.equal(readFileSync(dubbedFile, 'utf8'), 'FAKE-EXTRACTED-MP3')
    assert.deepEqual(JSON.parse(readFileSync(chineseSummaryFile, 'utf8')).subtitles.map(segment => segment.text), [
      '重新生成的第一句。', '重新生成的第二句。',
    ])
    const refreshedLibrary = await (await fetch(`${app.url}/api/videos`)).json()
    assert.equal(refreshedLibrary.videos.filter(video => video.id === 'dub-audio-a').length, 1)

    // Refreshing the derived item itself also replaces it from the original source.
    const derivedEvents = await readEvents(await fetch(`${app.url}/api/videos/dub-audio-a/dub?refresh=1`, { method: 'POST' }))
    assert.equal(derivedEvents.at(-1).type, 'done')
    assert.equal(derivedEvents.at(-1).audio.id, 'dub-audio-a')
    assert.equal(requests.length, 12)
    const derivedLibrary = await (await fetch(`${app.url}/api/videos`)).json()
    assert.equal(derivedLibrary.videos.some(video => video.id === 'dub-dub-audio-a'), false)
    assert.equal(derivedLibrary.videos.filter(video => video.id === 'dub-audio-a').length, 1)
    assert.equal(JSON.parse(readFileSync(chineseSummaryFile, 'utf8')).sourceId, 'audio-a')
    assert.deepEqual(JSON.parse(readFileSync(chineseSummaryFile, 'utf8')).subtitles.map(segment => segment.text), [
      '衍生音频再次生成的第一句。', '衍生音频再次生成的第二句。',
    ])

    app.app.options.translateBaseUrl = baseUrl
    app.app.options.translateApiKey = 'tr-key'
    app.app.options.translateModel = 'translator'
    app.app.options.translateSystemPrompt = '自定义翻译提示词：保留编号。'
    const savedEvents = await readEvents(await fetch(`${app.url}/api/videos/audio-b/dub`, { method: 'POST' }))
    assert.equal(savedEvents.at(-1).type, 'done')
    assert.equal(savedEvents.at(-1).audio.id, 'dub-audio-b')
    assert.equal(requests.filter(request => request.url === '/v1/audio/transcriptions').length, 3, 'saved subtitles skip ASR after the explicit refreshes')
    const dedicated = requests[requests.length - 3]
    assert.equal(dedicated.url, '/v1/chat/completions')
    assert.equal(dedicated.headers.authorization, 'Bearer tr-key')
    assert.equal(JSON.parse(dedicated.body.toString('utf8')).model, 'translator')
    assert.equal(JSON.parse(dedicated.body.toString('utf8')).messages[0].content, '自定义翻译提示词：保留编号。')
    // A line the model dropped falls back to its original text.
    assert.deepEqual(savedEvents.filter(event => event.type === 'translation'), [
      { type: 'translation', index: 0, text: '保存的第一句。' },
      { type: 'translation', index: 1, text: 'Saved line two.' },
    ])
    assert.deepEqual(speechRequests().slice(-2).map(request => JSON.parse(request.body.toString('utf8')).input).sort(), ['保存的第一句。', 'Saved line two.'].sort())

    app.app.options.ttsModel = ''
    const unconfigured = await fetch(`${app.url}/api/videos/audio-c/dub`, { method: 'POST' })
    assert.equal(unconfigured.status, 400)
    assert.equal((await unconfigured.json()).error.code, 'tts_config')
    const deleted = await fetch(`${app.url}/api/delete`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['dub-audio-a'] }),
    })
    assert.equal(deleted.status, 200)
    assert.equal(existsSync(chineseSummaryFile), false)
    assert.equal(existsSync(chineseSrtFile), false)
  } finally {
    await app.close()
    await new Promise(resolve => {
      provider.close(resolve)
      provider.closeAllConnections?.()
    })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('search matches titles, subtitles, and summaries of videos and audio', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-search-'))
  const dataDir = path.join(workspace, 'data')
  const summaries = path.join(dataDir, 'summaries')
  mkdirSync(summaries, { recursive: true })
  const video = {
    id: 'vid-1',
    type: 'video',
    title: 'Google 免费 GPU 微调 90 亿参数模型',
    channel: 'AI 频道',
    duration: 600,
    size: 10,
    mime: 'video/mp4',
    url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    filename: 'videos/vid-1.mp4',
    thumbnail: null,
    createdAt: '2026-12-24T01:00:00.000Z',
  }
  const audio = {
    ...video,
    id: 'audio-vid-1',
    type: 'audio',
    mime: 'audio/mpeg',
    filename: 'videos/audio-vid-1.mp3',
    createdAt: '2026-12-24T02:00:00.000Z',
  }
  const other = {
    ...audio,
    id: 'audio-vid-2',
    title: '图片插件更新',
    channel: 'Kada玩AI',
    duration: 71,
    filename: 'videos/audio-vid-2.mp3',
    createdAt: '2026-12-24T03:00:00.000Z',
  }
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({ version: 1, videos: [video, audio, other] }), 'utf8')
  const recognitionFile = id => path.join(summaries, `${id}.json`)
  const recognition = (id, subtitles, summary) => writeFileSync(
    recognitionFile(id),
    JSON.stringify({ version: 1, id, subtitles, summary, updatedAt: '2026-12-24T02:10:00.000Z' }),
    'utf8',
  )
  recognition('audio-vid-1', [
    { start: 0, end: 8.08, text: '今天我们用Google上的免费的GPU T4乘2来微调一个90亿参数的模型' },
    { start: 8.08, end: 15.5, text: '模型参数需要约18GB显存，单个T4显卡最多16GB' },
    { start: 15.5, end: 22, text: '所以要用两张T4显卡来分散模型' },
  ], '### 主题概括\n本视频介绍了如何使用免费的 GPU 资源来微调模型。\n\n### 核心要点\n1. 使用两个 16GB 的 T4 显卡。')
  recognition('audio-vid-2', [
    { start: 0, end: 3, text: 'DSA直抓，AI 0.4.0 更新了' },
    { start: 3, end: 9, text: '新增了四十个内置玩法' },
  ], '主题概括：视频介绍了图片插件的更新，可在 GPU 上运行。')
  const app = await launch({ dataDir })
  const search = async (query, type) => {
    const params = new URLSearchParams()
    if (query !== undefined) params.set('q', query)
    if (type !== undefined) params.set('type', type)
    const response = await fetch(`${app.url}/api/search?${params.toString()}`)
    return { status: response.status, body: await response.json() }
  }
  const highlighted = match => match.ranges.map(([start, end]) => match.text.slice(start, end))
  try {
    // Title hits come first; inside each group the newest item wins.
    const gpu = await search('gpu')
    assert.equal(gpu.status, 200)
    assert.equal(gpu.body.query, 'gpu')
    assert.equal(gpu.body.total, 3)
    assert.equal(gpu.body.truncated, false)
    assert.deepEqual(gpu.body.results.map(result => result.id), ['audio-vid-1', 'vid-1', 'audio-vid-2'])
    assert.deepEqual(gpu.body.results.map(result => result.type), ['audio', 'video', 'audio'])
    assert.deepEqual(gpu.body.results.map(result => result.counts), [
      { title: 1, subtitle: 1, summary: 1 },
      { title: 1, subtitle: 0, summary: 0 },
      { title: 0, subtitle: 0, summary: 1 },
    ])
    assert.equal(gpu.body.results[0].hasSummary, true)
    assert.equal(gpu.body.results[0].hasThumbnail, false)
    assert.deepEqual(gpu.body.results[0].matches.map(match => match.field), ['title', 'subtitle', 'summary'])
    assert.deepEqual(gpu.body.results[1].matches, [{
      field: 'title',
      text: 'Google 免费 GPU 微调 90 亿参数模型',
      ranges: [[10, 13]],
      occurrences: 1,
      start: null,
      end: null,
    }])

    // Subtitle hits carry the timestamp of their segment and a trimmed snippet.
    const memory = await search('16GB')
    assert.deepEqual(memory.body.results.map(result => result.id), ['audio-vid-1'])
    const subtitle = memory.body.results[0].matches.find(match => match.field === 'subtitle')
    assert.equal(subtitle.start, 8.08)
    assert.equal(subtitle.end, 15.5)
    assert.equal(subtitle.occurrences, 1)
    assert.deepEqual(highlighted(subtitle), ['16GB'])
    assert.equal(subtitle.text.startsWith('…'), true)
    assert.equal(subtitle.text.endsWith('所以要用两张T4显卡来分散模型'), true)
    assert.equal(subtitle.text.length < 80, true)
    const summary = memory.body.results[0].matches.find(match => match.field === 'summary')
    assert.equal(summary.start, null)
    assert.equal(summary.end, null)
    assert.deepEqual(highlighted(summary), ['16GB'])

    // Every term must match somewhere in the item, ignoring case and spaces.
    const both = await search('  微调   显卡  ')
    assert.equal(both.body.query, '微调 显卡')
    assert.deepEqual(both.body.results.map(result => result.id), ['audio-vid-1'])
    assert.deepEqual(both.body.results[0].counts, { title: 1, subtitle: 3, summary: 2 })
    const joined = await search('GPUT4')
    assert.deepEqual(joined.body.results.map(result => result.id), ['audio-vid-1'])
    assert.deepEqual(joined.body.results[0].counts, { title: 0, subtitle: 1, summary: 0 })
    assert.deepEqual(highlighted(joined.body.results[0].matches[0]), ['GPU T4'])
    assert.equal(joined.body.results[0].matches[0].start, 0)

    // Nearby occurrences share one snippet; the count still reports every hit.
    const repeated = await search('T4')
    assert.deepEqual(repeated.body.results[0].counts, { title: 0, subtitle: 3, summary: 1 })
    assert.deepEqual(repeated.body.results[0].matches.map(match => match.occurrences), [1, 1])

    const scope = await search('微调')
    assert.deepEqual(scope.body.results.map(result => result.id), ['audio-vid-1', 'vid-1'])
    assert.deepEqual((await search('微调', 'all')).body.results.map(result => result.id), ['audio-vid-1', 'vid-1'])
    assert.deepEqual((await search('微调', 'video')).body.results.map(result => result.id), ['vid-1'])
    assert.deepEqual((await search('微调', 'audio')).body.results.map(result => result.id), ['audio-vid-1'])
    assert.deepEqual((await search('主题概括')).body.results.map(result => result.id), ['audio-vid-2', 'audio-vid-1'])
    assert.deepEqual((await search('不存在的词')).body, { query: '不存在的词', total: 0, truncated: false, results: [] })

    for (const query of [undefined, '', '   ', 'x'.repeat(101), Array.from({ length: 9 }, (_, index) => `t${index}`).join(' ')]) {
      const invalid = await search(query)
      assert.equal(invalid.status, 400)
      assert.equal(invalid.body.error.code, 'invalid_query')
    }
    const badType = await search('gpu', 'book')
    assert.equal(badType.status, 400)
    assert.equal(badType.body.error.code, 'invalid_type')

    // An unreadable recognition result only removes that item's subtitles and summary.
    writeFileSync(recognitionFile('audio-vid-2'), '{ not json', 'utf8')
    assert.deepEqual((await search('图片插件')).body.results.map(result => result.id), ['audio-vid-2'])
    assert.deepEqual((await search('内置玩法')).body.results, [])

    // A re-saved result replaces what a previous search cached.
    recognition('audio-vid-2', [], '主题概括：现在支持导出 SVG。')
    const updated = await search('SVG')
    assert.deepEqual(updated.body.results.map(result => result.id), ['audio-vid-2'])
    assert.deepEqual(updated.body.results[0].matches.map(match => [match.field, match.text]), [['summary', '主题概括：现在支持导出 SVG。']])
    assert.deepEqual((await search('内置玩法')).body.results, [])

    const deleted = await (await fetch(`${app.url}/api/delete`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['vid-1'] }),
    })).json()
    assert.equal(deleted.deleted, 1)
    assert.deepEqual((await search('微调')).body.results.map(result => result.id), ['audio-vid-1'])
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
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
    assert.equal((await fetch(`${app.url}/api/search?q=test`)).status, 401)
    const api = await fetch(`${app.url}/api/videos`, { headers: { authorization } })
    assert.equal(api.status, 200)
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})
