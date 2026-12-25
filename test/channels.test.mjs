import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../public/channels.js', import.meta.url), 'utf8')
const context = { URL }
vm.runInNewContext(source, context)
const { parseChannelUrl, normalizeFavorites } = context.YtbChannels

test('channel parser accepts common YouTube and Bilibili channel URLs verbatim', () => {
  const cases = [
    ['https://www.youtube.com/@DeepSeek', 'youtube', 'youtube:handle:deepseek'],
    ['https://youtube.com/channel/UCabcdefghijklmnopqrs', 'youtube', 'youtube:channel:UCabcdefghijklmnopqrs'],
    ['https://m.youtube.com/c/MyChannel/?utm_source=test', 'youtube', 'youtube:c:mychannel'],
    ['https://www.youtube.com/user/Some_User', 'youtube', 'youtube:user:some_user'],
    ['http://space.bilibili.com/123456', 'bilibili', 'bilibili:123456'],
    ['https://space.bilibili.com/987654321/?spm_id_from=333.1007', 'bilibili', 'bilibili:987654321'],
  ]
  for (const [input, platform, key] of cases) {
    const parsed = parseChannelUrl(`  ${input}  `)
    assert.equal(parsed.ok, true, input)
    assert.equal(parsed.platform, platform, input)
    assert.equal(parsed.key, key, input)
    assert.equal(parsed.url, input, input)
  }
})

test('channel parser rejects empty, invalid, unsupported, and non-channel URLs', () => {
  const cases = new Map([
    ['', 'urlRequired'],
    ['   ', 'urlRequired'],
    [null, 'urlRequired'],
    ['not a URL', 'invalidUrl'],
    ['javascript:alert(1)', 'invalidUrl'],
    ['ftp://youtube.com/@name', 'invalidUrl'],
    ['https://example.com/@name', 'unsupportedPlatform'],
    ['https://www.youtube.com/watch?v=aaaaaaaaaaa', 'unsupportedPlatform'],
    ['https://www.youtube.com/@name/videos', 'unsupportedPlatform'],
    ['https://www.youtube.com/channel/', 'unsupportedPlatform'],
    ['https://www.bilibili.com/video/BV18Ekxz5ENM', 'unsupportedPlatform'],
    ['https://space.bilibili.com/not-a-uid', 'unsupportedPlatform'],
    ['https://space.bilibili.com/0', 'unsupportedPlatform'],
    ['https://space.bilibili.com/00123', 'unsupportedPlatform'],
  ])
  for (const [input, code] of cases) {
    assert.deepEqual({ ...parseChannelUrl(input) }, { ok: false, code }, String(input))
  }
})

test('canonical channel keys deduplicate equivalent links without rewriting originals', () => {
  const original = 'https://www.youtube.com/@DeepSeek'
  const duplicate = 'https://youtube.com/@deepseek/?utm_source=duplicate'
  assert.equal(parseChannelUrl(original).key, parseChannelUrl(duplicate).key)
  assert.equal(parseChannelUrl(original).url, original)
  assert.equal(parseChannelUrl(duplicate).url, duplicate)

  assert.equal(
    parseChannelUrl('https://space.bilibili.com/123?from=search').key,
    parseChannelUrl('https://space.bilibili.com/123/').key,
  )
})

test('favorite normalization sorts newest first, removes duplicates, and skips invalid fields', () => {
  const olderUrl = 'https://www.youtube.com/@DeepSeek'
  const newerUrl = 'https://youtube.com/@deepseek/?utm_source=new'
  const bilibiliUrl = 'https://space.bilibili.com/123456'
  const older = {
    ...parseChannelUrl(olderUrl), name: '旧名称', createdAt: 100,
  }
  const newest = {
    ...parseChannelUrl(newerUrl), name: '最新 <Name>', createdAt: 300,
  }
  const middle = {
    ...parseChannelUrl(bilibiliUrl), name: 'B 站作者', createdAt: 200,
  }
  const input = [
    older,
    middle,
    null,
    'invalid',
    { ...older, name: ' ' },
    { ...older, createdAt: '100' },
    { ...older, createdAt: -1 },
    { ...older, key: 'wrong-key' },
    { ...older, platform: 'bilibili' },
    { ...older, url: 'https://example.com/channel' },
    newest,
  ]
  const normalized = normalizeFavorites(input)
  assert.equal(normalized.length, 2)
  assert.deepEqual(Array.from(normalized, channel => channel.name), ['最新 <Name>', 'B 站作者'])
  assert.deepEqual(Array.from(normalized, channel => channel.createdAt), [300, 200])
  assert.equal(normalized[0].url, newerUrl)
  assert.equal(normalized[0].key, 'youtube:handle:deepseek')
  assert.equal(normalized[1].url, bilibiliUrl)
  assert.equal(Object.hasOwn(normalized[0], 'ok'), false)

  for (const invalid of [null, {}, 'invalid', 42]) assert.equal(normalizeFavorites(invalid).length, 0)
})
