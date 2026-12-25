import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startServer } from '../index.js'

const silentLogger = { warn() {}, info() {} }

function workspace(t, prefix = 'ytb-channels-') {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

async function launch(options) {
  // The public profile APIs are never reached from tests.
  const feedFetchText = async () => { throw new Error('offline in tests') }
  return startServer({ host: '127.0.0.1', port: 0, logger: silentLogger, feedFetchText, ...options })
}

async function request(app, method, route, body, headers = {}) {
  const response = await fetch(`${app.url}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  let responseBody
  try { responseBody = JSON.parse(text) } catch { responseBody = text }
  return { status: response.status, body: responseBody }
}

function channel(name, handle, createdAt = Date.now()) {
  return {
    key: `youtube:handle:${handle.toLowerCase()}`,
    name,
    url: `https://www.youtube.com/@${handle}`,
    platform: 'youtube',
    createdAt,
  }
}

function fakeMetadataYtDlp(t) {
  const directory = workspace(t, 'ytb-channel-ytdlp-')
  const log = path.join(directory, 'args.jsonl')
  const executable = path.join(directory, 'fake-yt-dlp')
  writeFileSync(executable, `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) process.exit(0)
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
const url = args.at(-1)
if (url.includes('Timeout')) {
  setInterval(() => {}, 1000)
} else if (url.includes('Failure')) {
  process.stderr.write('simulated metadata failure\\n')
  process.exit(1)
} else if (url.includes('Invalid')) {
  process.stdout.write('not json')
} else if (url.includes('NoName')) {
  process.stdout.write(JSON.stringify({ id: 'missing-channel-name' }))
} else if (url.includes('space.bilibili.com')) {
  process.stdout.write(JSON.stringify({ uploader: '  B 站 \\n 自动名称  ' }))
} else {
  process.stdout.write(JSON.stringify({ channel: '  YouTube 自动 <名>  ' }))
}
`, 'utf8')
  chmodSync(executable, 0o755)
  return {
    executable,
    calls() {
      if (!existsSync(log)) return []
      return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    },
  }
}

test('URL-only channel additions fetch names with bounded yt-dlp metadata and skip it for duplicates and complete records', async t => {
  const fake = fakeMetadataYtDlp(t)
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({
    dataDir,
    ytDlpPath: fake.executable,
    ytDlpArgs: ['--proxy', 'http://proxy.invalid:7890', '--cookies', '/tmp/channel-cookies.txt'],
  })
  try {
    const youtube = await request(app, 'POST', '/api/channels', { url: 'https://www.youtube.com/@DeepSeek' })
    assert.equal(youtube.status, 201)
    assert.equal(youtube.body.channel.name, 'YouTube 自动 <名>')
    assert.equal(youtube.body.channel.key, 'youtube:handle:deepseek')
    assert.equal(Number.isSafeInteger(youtube.body.channel.createdAt), true)

    const bilibili = await request(app, 'POST', '/api/channels', { url: 'https://space.bilibili.com/123456' })
    assert.equal(bilibili.status, 201)
    assert.equal(bilibili.body.channel.name, 'B 站 自动名称')
    assert.equal(bilibili.body.channel.platform, 'bilibili')
    assert.equal(fake.calls().length, 2)
    for (const args of fake.calls()) {
      assert.equal(args.includes('--flat-playlist'), true)
      assert.deepEqual(args.slice(args.indexOf('--playlist-end'), args.indexOf('--playlist-end') + 2), ['--playlist-end', '1'])
      assert.equal(args.includes('--skip-download'), true)
      assert.equal(args.includes('--proxy'), true)
      assert.equal(args.includes('http://proxy.invalid:7890'), true)
      assert.equal(args.includes('--cookies'), true)
      assert.equal(args.includes('/tmp/channel-cookies.txt'), true)
      assert.equal(args.includes('--no-playlist'), false)
      assert.equal(args.includes('--extract-audio'), false)
      assert.equal(args.includes('-o'), false)
      assert.equal(args.includes('--output'), false)
    }

    const duplicate = await request(app, 'POST', '/api/channels', { url: 'https://youtube.com/@deepseek/?utm_source=duplicate' })
    assert.equal(duplicate.status, 200)
    assert.equal(duplicate.body.existing, true)
    assert.equal(duplicate.body.channel.name, 'YouTube 自动 <名>')
    const legacy = channel('完整旧记录', 'Legacy', Date.now())
    const migrated = await request(app, 'POST', '/api/channels', legacy)
    assert.equal(migrated.status, 201)
    assert.equal(migrated.body.channel.name, '完整旧记录')
    assert.equal(fake.calls().length, 2)

    const stored = JSON.parse(readFileSync(path.join(dataDir, 'channels.json'), 'utf8'))
    assert.equal(stored.channels.length, 3)
  } finally {
    await app.close()
  }
})

test('channel metadata missing names, failures, invalid JSON, and timeouts never create a store', async t => {
  const fake = fakeMetadataYtDlp(t)
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({ dataDir, ytDlpPath: fake.executable, metadataTimeoutMs: 1000 })
  try {
    for (const handle of ['NoName', 'Failure', 'Invalid', 'Timeout']) {
      const result = await request(app, 'POST', '/api/channels', { url: `https://www.youtube.com/@${handle}` })
      assert.equal(result.status, 400, handle)
      assert.equal(result.body.error.code, 'channel_metadata_failed', handle)
      assert.equal(existsSync(path.join(dataDir, 'channels.json')), false, handle)
    }
    assert.equal(fake.calls().length, 4)
  } finally {
    await app.close()
  }
})

test('channel store validates, deduplicates, persists across restarts, and uses page Basic Auth', async t => {
  const directory = workspace(t)
  const dataDir = path.join(directory, 'data')
  const credentials = { authorization: `Basic ${Buffer.from('alice:s3cret').toString('base64')}` }
  const options = { dataDir, basicAuthUser: 'alice', basicAuthPassword: 's3cret', uploadToken: 'never-return-this' }
  const app = await launch(options)
  const first = channel('作者 <一>', 'DeepSeek', Date.now() - 1000)
  try {
    assert.equal((await request(app, 'GET', '/api/channels')).status, 401)
    assert.equal((await request(app, 'POST', '/api/channels', first)).status, 401)
    const empty = await request(app, 'GET', '/api/channels', undefined, credentials)
    assert.deepEqual(empty.body, { channels: [], cloudConfigured: false, avatarsPending: false })

    const added = await request(app, 'POST', '/api/channels', first, credentials)
    assert.equal(added.status, 201)
    assert.equal(added.body.existing, false)
    assert.deepEqual(added.body.cloud, { configured: false, status: 'not_configured' })
    assert.deepEqual(added.body.channel, first)
    assert.equal(JSON.stringify(added.body).includes('never-return-this'), false)

    const duplicate = channel('重复名称', 'deepseek', Date.now())
    duplicate.url = 'https://youtube.com/@deepseek/?utm_source=duplicate'
    const repeated = await request(app, 'POST', '/api/channels', duplicate, credentials)
    assert.equal(repeated.status, 200)
    assert.equal(repeated.body.existing, true)
    assert.equal(repeated.body.channel.name, first.name)

    const second = channel('新频道', 'Second', Date.now())
    assert.equal((await request(app, 'POST', '/api/channels', second, credentials)).status, 201)
    const stored = JSON.parse(readFileSync(path.join(dataDir, 'channels.json'), 'utf8'))
    assert.equal(stored.version, 1)
    assert.equal(stored.channels.length, 2)
    assert.deepEqual(stored.channels.map(item => item.name), ['新频道', '作者 <一>'])
  } finally {
    await app.close()
  }

  const restarted = await launch(options)
  try {
    const restored = await request(restarted, 'GET', '/api/channels', undefined, credentials)
    assert.deepEqual(restored.body.channels.map(item => item.name), ['新频道', '作者 <一>'])
    const removed = await request(restarted, 'DELETE', `/api/channels/${encodeURIComponent(first.key)}`, undefined, credentials)
    assert.equal(removed.status, 200)
    assert.equal(removed.body.deleted, true)
    assert.deepEqual(removed.body.cloud, { configured: false, status: 'not_configured' })

    const second = channel('新频道', 'Second', Date.now())
    const invalidCases = [
      [{ ...second, name: ' ' }, 'channel_name_required'],
      [{ ...second, name: 'x'.repeat(201) }, 'channel_name_too_long'],
      [{ ...second, url: 'not a URL' }, 'channel_invalid_url'],
      [{ ...second, url: 'https://example.com/@Second' }, 'channel_unsupported'],
      [{ ...second, platform: 'bilibili' }, 'channel_invalid'],
      [{ ...second, key: 'wrong' }, 'channel_invalid'],
      [{ ...second, createdAt: 'now' }, 'channel_invalid'],
      [{ ...second, createdAt: Date.now() + 10 * 60 * 1000 }, 'channel_invalid'],
    ]
    for (const [body, code] of invalidCases) {
      const result = await request(restarted, 'POST', '/api/channels', body, credentials)
      assert.equal(result.status, 400, code)
      assert.equal(result.body.error.code, code)
    }
    assert.equal((await request(restarted, 'GET', '/api/channels', undefined, credentials)).body.channels.length, 1)
  } finally {
    await restarted.close()
  }

  writeFileSync(path.join(dataDir, 'channels.json'), '{not json', 'utf8')
  const corrupt = await launch({ dataDir })
  try {
    const result = await request(corrupt, 'GET', '/api/channels')
    assert.equal(result.status, 500)
    assert.equal(result.body.error.code, 'channels_corrupt')
  } finally {
    await corrupt.close()
  }
})

test('cloud channel receiver uses Bearer independently of global Basic Auth', async t => {
  const fake = fakeMetadataYtDlp(t)
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({
    dataDir,
    ytDlpPath: fake.executable,
    basicAuthUser: 'alice',
    basicAuthPassword: 'page-secret',
    uploadToken: 'cloud-secret',
  })
  const record = channel('云端接收', 'Receiver', Date.now())
  const bearer = { authorization: 'Bearer cloud-secret' }
  const basic = { authorization: `Basic ${Buffer.from('alice:page-secret').toString('base64')}` }
  try {
    const denied = await request(app, 'POST', '/api/channel-import', record, { authorization: 'Bearer wrong' })
    assert.equal(denied.status, 401)
    const added = await request(app, 'POST', '/api/channel-import', record, bearer)
    assert.equal(added.status, 201)
    assert.equal(added.body.key, record.key)
    assert.equal(added.body.existing, false)
    assert.equal(JSON.stringify(added.body).includes('cloud-secret'), false)

    const listed = await request(app, 'GET', '/api/channels', undefined, basic)
    assert.deepEqual(listed.body.channels, [record])
    const removed = await request(app, 'DELETE', '/api/channel-import', { key: record.key }, bearer)
    assert.equal(removed.status, 200)
    assert.deepEqual(removed.body, { key: record.key, deleted: true })
    assert.deepEqual((await request(app, 'GET', '/api/channels', undefined, basic)).body.channels, [])
    assert.deepEqual(fake.calls(), [])
  } finally {
    await app.close()
  }
})

test('concurrent channel writes are atomic and retain every distinct addition', async t => {
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({ dataDir })
  try {
    const base = Date.now() - 1000
    const additions = Array.from({ length: 25 }, (_, index) => (
      request(app, 'POST', '/api/channels', channel(`频道 ${index}`, `Handle${index}`, base + index))
    ))
    const results = await Promise.all(additions)
    assert.equal(results.every(result => result.status === 201), true)

    const duplicateWrites = await Promise.all(Array.from({ length: 6 }, () => (
      request(app, 'POST', '/api/channels', channel('并发防重', 'SameHandle', base + 100))
    )))
    assert.equal(duplicateWrites.filter(result => result.status === 201).length, 1)
    assert.equal(duplicateWrites.filter(result => result.status === 200).length, 5)

    const listed = await request(app, 'GET', '/api/channels')
    assert.equal(listed.body.channels.length, 26)
    assert.equal(new Set(listed.body.channels.map(item => item.key)).size, 26)
    const saved = JSON.parse(readFileSync(path.join(dataDir, 'channels.json'), 'utf8'))
    assert.equal(saved.channels.length, 26)
    assert.deepEqual(saved.channels.map(item => item.createdAt), [...saved.channels.map(item => item.createdAt)].sort((a, b) => b - a))
    assert.deepEqual(readdirSync(dataDir).filter(name => /channels\.json\..*\.tmp$/.test(name)), [])
  } finally {
    await app.close()
  }
})

test('channel count limit rejects new items without replacing the existing file', async t => {
  const dataDir = path.join(workspace(t), 'data')
  mkdirSync(dataDir, { recursive: true })
  const records = Array.from({ length: 500 }, (_, index) => channel(`频道 ${index}`, `Handle${index}`, index))
  writeFileSync(path.join(dataDir, 'channels.json'), JSON.stringify({ version: 1, channels: records }), 'utf8')
  const before = readFileSync(path.join(dataDir, 'channels.json'), 'utf8')
  const app = await launch({ dataDir })
  try {
    const result = await request(app, 'POST', '/api/channels', channel('超限', 'Overflow', 501))
    assert.equal(result.status, 409)
    assert.equal(result.body.error.code, 'channel_limit')
    assert.equal(readFileSync(path.join(dataDir, 'channels.json'), 'utf8'), before)
  } finally {
    await app.close()
  }
})

async function fakeCloud(t) {
  const channels = new Map()
  const requests = []
  const failKeys = new Set()
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    requests.push({ method: req.method, body, authorization: req.headers.authorization })
    const json = (status, value) => {
      const data = JSON.stringify(value)
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) })
      res.end(data)
    }
    if (req.headers.authorization !== 'Bearer cloud-secret') {
      json(401, { error: { code: 'unauthorized' } })
      return
    }
    if (req.method === 'POST') {
      if (failKeys.has(body.key)) {
        json(500, { error: { code: 'upload_failed' } })
        return
      }
      const existing = channels.has(body.key)
      if (!existing) channels.set(body.key, body)
      json(existing ? 200 : 201, { key: body.key, existing, channel: channels.get(body.key) })
      return
    }
    if (req.method === 'DELETE') {
      if (!channels.has(body.key)) {
        json(404, { error: { code: 'not_found' } })
        return
      }
      channels.delete(body.key)
      json(200, { key: body.key, deleted: true })
      return
    }
    json(404, {})
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  t.after(async () => {
    await new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections?.()
    })
  })
  return { channels, requests, failKeys, url: `http://127.0.0.1:${address.port}` }
}

test('favoriting and unfollowing stay local while manual backfill follows Bearer rules', async t => {
  const cloud = await fakeCloud(t)
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({ dataDir })
  const records = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name, index) => channel(name, name, Date.now() - 1000 + index))
  try {
    for (const record of records) {
      const result = await request(app, 'POST', '/api/channels', record)
      assert.equal(result.status, 201)
      assert.equal(result.body.cloud.configured, false)
    }
    const unconfigured = await request(app, 'POST', '/api/channels/sync')
    assert.deepEqual(unconfigured.body, { configured: false, uploaded: 0, skipped: 0, failed: 0, total: 4 })

    cloud.channels.set(records[0].key, records[0])
    const extra = channel('云端额外频道', 'CloudOnly', Date.now())
    cloud.channels.set(extra.key, extra)
    app.app.options.cloudUrl = cloud.url
    app.app.options.uploadToken = 'cloud-secret'

    const auto = channel('手动补传', 'Auto', Date.now())
    const added = await request(app, 'POST', '/api/channels', auto)
    assert.deepEqual(added.body.cloud, { configured: true, status: 'manual' })
    assert.equal(cloud.channels.has(auto.key), false)
    assert.deepEqual(cloud.requests, [], 'following a channel sends nothing to the cloud')
    const duplicate = await request(app, 'POST', '/api/channels', auto)
    assert.equal(duplicate.body.cloud.status, 'manual')

    app.app.options.uploadToken = 'wrong-token'
    const localOnly = await request(app, 'POST', '/api/channels', channel('本地保留', 'LocalOnly', Date.now()))
    assert.equal(localOnly.status, 201)
    assert.deepEqual(localOnly.body.cloud, { configured: true, status: 'manual' })
    assert.deepEqual(cloud.requests, [])
    const denied = await request(app, 'POST', '/api/channels/sync')
    assert.deepEqual(denied.body, { configured: true, uploaded: 0, skipped: 0, failed: 6, total: 6 })
    app.app.options.uploadToken = 'cloud-secret'

    cloud.failKeys.add(records[2].key)
    const synced = await request(app, 'POST', '/api/channels/sync')
    assert.deepEqual(synced.body, { configured: true, uploaded: 4, skipped: 1, failed: 1, total: 6 })
    assert.equal(cloud.channels.has(extra.key), true)
    assert.equal(cloud.channels.has(auto.key), true)
    assert.equal(cloud.channels.has(records[1].key), true)
    assert.equal(cloud.channels.has(records[3].key), true)
    assert.equal(cloud.channels.has(records[2].key), false)

    const requestsBeforeRemoval = cloud.requests.length
    const removed = await request(app, 'DELETE', `/api/channels/${encodeURIComponent(records[1].key)}`)
    assert.equal(removed.body.deleted, true)
    assert.deepEqual(removed.body.cloud, { configured: true, status: 'manual' })
    assert.equal(cloud.channels.has(records[1].key), true, 'unfollowing leaves the cloud copy alone')
    assert.equal(cloud.requests.length, requestsBeforeRemoval, 'unfollowing sends nothing to the cloud')
    assert.equal(cloud.channels.has(extra.key), true)

    const wrongAuth = await fetch(`${cloud.url}/api/channel-import`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' }, body: JSON.stringify(auto),
    })
    assert.equal(wrongAuth.status, 401)
    assert.equal(cloud.requests.every(item => item.authorization?.startsWith('Bearer ')), true)
    assert.equal(JSON.stringify(added.body).includes('cloud-secret'), false)
  } finally {
    await app.close()
  }
})

test('an unreachable cloud URL does not affect favoriting', async t => {
  const dataDir = path.join(workspace(t), 'data')
  const app = await launch({ dataDir, cloudUrl: 'http://localhost:3000', uploadToken: 'secret' })
  try {
    const result = await request(app, 'POST', '/api/channels', channel('仍保存在本地', 'StillLocal', Date.now()))
    assert.equal(result.status, 201)
    assert.deepEqual(result.body.cloud, { configured: true, status: 'manual' })
    const listed = await request(app, 'GET', '/api/channels')
    assert.equal(listed.body.channels.length, 1)
    assert.equal(listed.body.cloudConfigured, true)
    assert.equal(JSON.stringify(listed.body).includes('secret'), false)
  } finally {
    await app.close()
  }
})
