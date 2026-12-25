import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8')
const channelSource = readFileSync(new URL('../public/channels.js', import.meta.url), 'utf8')
const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const serverSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const testableSource = source.replace(
  '  globalThis.YtbI18n = Object.freeze',
  '  globalThis.__testDictionaries = dictionaries\n  globalThis.YtbI18n = Object.freeze',
)

function initializeI18n(savedLanguage = null, { blockReads = false, blockWrites = false } = {}) {
  const writes = []
  const description = { content: '' }
  const context = {
    document: {
      documentElement: { lang: '' },
      title: '',
      querySelector(selector) {
        assert.equal(selector, 'meta[name="description"]')
        return description
      },
    },
    localStorage: {
      getItem(key) {
        assert.equal(key, 'ytb-viewer-language')
        if (blockReads) throw new Error('storage read blocked')
        return savedLanguage
      },
      setItem(key, value) {
        if (blockWrites) throw new Error('storage write blocked')
        writes.push([key, value])
      },
    },
  }
  vm.runInNewContext(testableSource, context)
  return { i18n: context.YtbI18n, dictionaries: context.__testDictionaries, context, description, writes }
}

test('language preference defaults to Chinese and valid saved English wins', () => {
  for (const saved of [null, '', 'fr', 'english']) {
    const { i18n, context, description, writes } = initializeI18n(saved)
    assert.equal(i18n.getLanguage(), 'zh')
    assert.equal(context.document.documentElement.lang, 'zh-CN')
    assert.equal(context.document.title, 'YouTube 与 Bilibili 视频库')
    assert.equal(description.content, '下载、观看和管理 YouTube 和 Bilibili 视频的独立视频库。')
    assert.equal(i18n.t('language.toggleText'), 'EN')
    assert.deepEqual(writes, [])
  }

  const english = initializeI18n('en')
  assert.equal(english.i18n.getLanguage(), 'en')
  assert.equal(english.context.document.documentElement.lang, 'en')
  assert.equal(english.context.document.title, 'YouTube & Bilibili Media Library')
  assert.equal(english.i18n.t('language.toggleText'), '中')
  assert.equal(english.i18n.t('language.toggleLabel'), 'Switch to Chinese')
})

test('switching language updates metadata immediately and persists across initialization', () => {
  const { i18n, context, writes } = initializeI18n()
  assert.equal(i18n.setLanguage('en'), 'en')
  assert.equal(i18n.setLanguage('fr'), 'en')
  assert.equal(context.document.documentElement.lang, 'en')
  assert.equal(context.document.title, 'YouTube & Bilibili Media Library')
  assert.deepEqual(writes, [['ytb-viewer-language', 'en']])

  const reloaded = initializeI18n(writes[0][1])
  assert.equal(reloaded.i18n.getLanguage(), 'en')
  assert.equal(reloaded.i18n.setLanguage('zh'), 'zh')
  assert.equal(reloaded.context.document.documentElement.lang, 'zh-CN')
  assert.equal(reloaded.i18n.t('language.toggleText'), 'EN')
  assert.deepEqual(reloaded.writes, [['ytb-viewer-language', 'zh']])
})

test('blocked storage does not prevent initialization or in-memory switching', () => {
  const { i18n, context } = initializeI18n(null, { blockReads: true, blockWrites: true })
  assert.equal(i18n.getLanguage(), 'zh')
  assert.doesNotThrow(() => i18n.setLanguage('en'))
  assert.equal(i18n.getLanguage(), 'en')
  assert.equal(context.document.documentElement.lang, 'en')
  assert.equal(context.document.title, 'YouTube & Bilibili Media Library')
})

test('core messages translate and interpolation preserves user and media text verbatim', () => {
  const { i18n } = initializeI18n()
  assert.equal(i18n.t('download.title'), '新建下载')
  assert.equal(i18n.t('library.itemCount', { count: 3 }), '共 3 项')
  assert.equal(i18n.t('phase.downloading'), '正在下载')
  assert.equal(i18n.t('error.network'), '无法连接到服务，请检查网络或确认服务正在运行。')

  i18n.setLanguage('en')
  assert.equal(i18n.t('download.title'), 'New download')
  assert.equal(i18n.t('library.itemCount', { count: 3 }), '3 items')
  assert.equal(i18n.t('phase.downloading'), 'Downloading')
  assert.equal(i18n.t('error.network'), 'Unable to connect. Check your network and make sure the service is running.')

  const title = '原始标题 Original Title {doNotTranslate}'
  const query = 'GPU 微调 <raw query>'
  const detail = '服务器 detail: keep 原文 {verbatim}'
  assert.equal(i18n.t('notice.downloadComplete', { title }), `Download complete: ${title}`)
  assert.equal(i18n.t('search.statusNoResults', { query }), `No content found for “${query}”`)
  assert.equal(i18n.t('error.download_failed') + `\n${detail}`, 'Download failed. If the server network is restricted, configure --proxy in YTDLP_ARGS.\n服务器 detail: keep 原文 {verbatim}')
})

test('Chinese and English dictionaries have matching keys and cover app and server messages', () => {
  const { i18n, dictionaries } = initializeI18n()
  assert.ok(dictionaries)
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())

  const staticKeys = new Set()
  for (const match of appSource.matchAll(/\bt\('([^']+)'/g)) staticKeys.add(match[1])
  for (const match of appSource.matchAll(/\bmessage\('([^']+)'/g)) {
    if (match[1] !== 'error') staticKeys.add(match[1])
  }
  for (const key of staticKeys) {
    assert.equal(i18n.has(key, 'zh'), true, `missing Chinese message ${key}`)
    assert.equal(i18n.has(key, 'en'), true, `missing English message ${key}`)
  }
  for (const match of serverSource.matchAll(/new AppError\('([^']+)'/g)) {
    assert.equal(i18n.has(`error.${match[1]}`, 'zh'), true, `missing Chinese server error ${match[1]}`)
    assert.equal(i18n.has(`error.${match[1]}`, 'en'), true, `missing English server error ${match[1]}`)
  }
  assert.doesNotMatch(appSource, /MutationObserver/)
})

class FakeElement {
  constructor(id = '') {
    this.id = id
    this.dataset = {}
    this.attributes = {}
    this.textContent = ''
    this.innerHTML = ''
    this.hidden = false
    this.scrollTop = 0
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }
  addEventListener() {}
  closest() { return this }
  focus() {}
}

class FakeInputElement extends FakeElement {}
class FakeFormElement extends FakeElement {}
class FakeMediaElement extends FakeElement {}

function bootApp(savedLanguage = null, {
  existingDownload = null,
  savedTabs = null,
  blockTabStorage = false,
  savedChannels = null,
  blockChannelStorage = false,
} = {}) {
  const ids = [
    'content', 'main-scroll', 'notice-area', 'live-status', 'live-alert',
    'tab-channels', 'tab-download', 'tab-library', 'tab-search', 'library-count', 'theme-toggle',
    'language-toggle', 'brand-title', 'brand-tagline', 'main-tabs',
    'tab-channels-label', 'tab-download-label', 'tab-library-label', 'tab-search-label', 'initial-loading',
  ]
  const elements = new Map(ids.map(id => [id, new FakeElement(id)]))
  const languageToggle = elements.get('language-toggle')
  languageToggle.dataset = { action: 'toggle-language', focus: 'language-toggle' }
  for (const tab of ['channels', 'download', 'library', 'search']) {
    elements.get(`tab-${tab}`).dataset = { action: 'tab', tab, focus: `tab-${tab}` }
  }
  const listeners = {}
  const writes = []
  const description = { content: '' }
  const document = {
    documentElement: { lang: '', dataset: { theme: 'light' } },
    title: '',
    activeElement: null,
    getElementById(id) { return elements.get(id) || null },
    querySelector(selector) {
      if (selector === 'meta[name="description"]') return description
      return null
    },
    querySelectorAll() { return [] },
    addEventListener(type, handler) { listeners[type] = handler },
  }
  const context = {
    document,
    window: { setInterval() {} },
    setTimeout() { return 1 },
    clearTimeout() {},
    localStorage: {
      getItem(key) {
        if (key === 'ytb-viewer-language') return savedLanguage
        if (key === 'ytb-viewer-theme') return null
        if (key === 'ytb-viewer-tabs') {
          if (blockTabStorage) throw new Error('tab storage read blocked')
          return savedTabs
        }
        if (key === 'ytb-viewer-favorite-channels') {
          if (blockChannelStorage) throw new Error('channel storage read blocked')
          return savedChannels
        }
        throw new Error(`unexpected storage key ${key}`)
      },
      setItem(key, value) {
        if (key === 'ytb-viewer-tabs' && blockTabStorage) throw new Error('tab storage write blocked')
        if (key === 'ytb-viewer-favorite-channels' && blockChannelStorage) throw new Error('channel storage write blocked')
        writes.push([key, value])
      },
    },
    fetch(url) {
      if (url === '/api/download') {
        return Promise.resolve({
          ok: existingDownload !== null,
          status: existingDownload === null ? 400 : 200,
          async json() {
            if (existingDownload !== null) return { existing: existingDownload }
            return { error: { code: 'invalid_url', detail: '原始 server detail {keep}' } }
          },
        })
      }
      return new Promise(() => {})
    },
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeInputElement,
    HTMLFormElement: FakeFormElement,
    HTMLMediaElement: FakeMediaElement,
    HTMLImageElement: class extends FakeElement {},
    URL,
  }
  vm.runInNewContext(source, context)
  vm.runInNewContext(channelSource, context)
  vm.runInNewContext(appSource, context)
  return { context, elements, listeners, writes }
}

function clickLanguage(booted) {
  booted.listeners.click({ target: booted.elements.get('language-toggle') })
}

function clickMainTab(booted, tab) {
  booted.listeners.click({ target: booted.elements.get(`tab-${tab}`) })
}

function clickDataAction(booted, dataset) {
  const target = new FakeElement()
  target.dataset = dataset
  booted.listeners.click({ target })
}

function lastSavedTabs(booted) {
  const writes = booted.writes.filter(([key]) => key === 'ytb-viewer-tabs')
  assert.ok(writes.length > 0, 'expected a tab preference write')
  return JSON.parse(writes.at(-1)[1])
}

function lastSavedChannels(booted) {
  const writes = booted.writes.filter(([key]) => key === 'ytb-viewer-favorite-channels')
  assert.ok(writes.length > 0, 'expected a favorite channel write')
  return JSON.parse(writes.at(-1)[1])
}

function setChannelInput(booted, field, value) {
  const input = new FakeInputElement(`channel-${field}`)
  input.value = value
  booted.listeners.input({ target: input, isComposing: false })
}

function submitChannel(booted) {
  const form = new FakeFormElement('channel-form')
  booted.listeners.submit({ target: form, preventDefault() {} })
}

test('language button updates the real app UI, dynamic errors, storage, and accessibility text', async () => {
  const booted = bootApp()
  const { context, elements, listeners, writes } = booted
  assert.match(elements.get('content').innerHTML, /新建下载/)
  assert.equal(elements.get('language-toggle').textContent, 'EN')

  clickLanguage(booted)
  assert.equal(context.document.documentElement.lang, 'en')
  assert.equal(context.document.title, 'YouTube & Bilibili Media Library')
  assert.equal(elements.get('brand-title').textContent, 'Media Library')
  assert.equal(elements.get('tab-download-label').textContent, 'Download')
  assert.equal(elements.get('language-toggle').textContent, '中')
  assert.equal(elements.get('language-toggle').attributes['aria-label'], 'Switch to Chinese')
  assert.equal(elements.get('language-toggle').title, 'Switch to Chinese')
  assert.match(elements.get('content').innerHTML, /New download/)
  assert.match(elements.get('content').innerHTML, /Download video/)
  assert.deepEqual(writes, [['ytb-viewer-language', 'en']])

  const input = new FakeInputElement('video-url')
  input.value = 'not a URL'
  listeners.input({ target: input, isComposing: false })
  const form = new FakeFormElement('download-form')
  listeners.submit({ target: form, submitter: { value: 'video' }, preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(elements.get('content').innerHTML, /Enter a YouTube video URL/)
  assert.match(elements.get('content').innerHTML, /原始 server detail \{keep\}/)

  clickLanguage(booted)
  assert.match(elements.get('content').innerHTML, /请输入 YouTube 视频链接/)
  assert.match(elements.get('content').innerHTML, /原始 server detail \{keep\}/)
  assert.equal(elements.get('language-toggle').textContent, 'EN')
  assert.equal(elements.get('language-toggle').attributes['aria-label'], '切换到英文')
  assert.equal(writes.at(-1)[1], 'zh')
})

test('app boot honors saved English without changing the saved theme preference', () => {
  const booted = bootApp('en')
  assert.match(booted.elements.get('content').innerHTML, /New download/)
  assert.equal(booted.context.document.documentElement.lang, 'en')
  assert.equal(booted.context.document.documentElement.dataset.theme, 'light')
  assert.equal(booted.elements.get('language-toggle').textContent, '中')
  assert.deepEqual(booted.writes, [])
})

test('dynamic notifications retranslate without translating the media title', async () => {
  const title = '未翻译媒体 Original media {title}'
  const booted = bootApp(null, { existingDownload: { id: 'video-1', type: 'video', title } })
  const { elements, listeners } = booted
  const input = new FakeInputElement('video-url')
  input.value = 'https://youtu.be/TestVideo01'
  listeners.input({ target: input, isComposing: false })
  const form = new FakeFormElement('download-form')
  listeners.submit({ target: form, submitter: { value: 'video' }, preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))

  assert.match(elements.get('notice-area').innerHTML, /已在库存中：/)
  assert.match(elements.get('notice-area').innerHTML, /未翻译媒体 Original media \{title\}/)
  clickLanguage(booted)
  assert.match(elements.get('notice-area').innerHTML, /Already in your library:/)
  assert.match(elements.get('notice-area').innerHTML, /未翻译媒体 Original media \{title\}/)
  assert.doesNotMatch(elements.get('notice-area').innerHTML, /已在库存中/)
  assert.equal(elements.get('live-status').textContent, `Already in your library: ${title}`)
})

test('saved tab selections restore without restoring player or search text', () => {
  const savedTabs = JSON.stringify({ tab: 'search', libraryType: 'audio', searchType: 'video' })
  const booted = bootApp('en', { savedTabs })
  const { elements } = booted
  assert.match(elements.get('content').innerHTML, /Search library/)
  assert.match(elements.get('content').innerHTML, /id="search-input"[\s\S]*?value=""/)
  assert.match(elements.get('content').innerHTML, /id="search-type-video"[\s\S]*?aria-selected="true"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="player-video"/)
  assert.equal(elements.get('tab-search').attributes['aria-selected'], 'true')
  assert.deepEqual(booted.writes, [])

  clickMainTab(booted, 'library')
  assert.deepEqual(lastSavedTabs(booted), { tab: 'library', libraryType: 'audio', searchType: 'video' })
  assert.equal(elements.get('tab-library').attributes['aria-selected'], 'true')
  assert.doesNotMatch(elements.get('content').innerHTML, /id="player-video"/)
})

test('main, library, and search tab changes save immediately with independent fallback', () => {
  const savedTabs = JSON.stringify({ tab: 'invalid', libraryType: 'audio', searchType: 'invalid' })
  const booted = bootApp(null, { savedTabs })
  assert.equal(booted.elements.get('tab-download').attributes['aria-selected'], 'true')

  clickMainTab(booted, 'search')
  assert.deepEqual(lastSavedTabs(booted), { tab: 'search', libraryType: 'audio', searchType: 'all' })
  clickDataAction(booted, { action: 'search-type', searchType: 'video' })
  assert.deepEqual(lastSavedTabs(booted), { tab: 'search', libraryType: 'audio', searchType: 'video' })

  clickMainTab(booted, 'library')
  assert.deepEqual(lastSavedTabs(booted), { tab: 'library', libraryType: 'audio', searchType: 'video' })
  clickDataAction(booted, { action: 'library-type', libraryType: 'video' })
  assert.deepEqual(lastSavedTabs(booted), { tab: 'library', libraryType: 'video', searchType: 'video' })
})

test('malformed or blocked tab storage falls back safely without blocking navigation', () => {
  const malformed = bootApp(null, { savedTabs: '{not json' })
  assert.equal(malformed.elements.get('tab-download').attributes['aria-selected'], 'true')
  clickMainTab(malformed, 'search')
  assert.deepEqual(lastSavedTabs(malformed), { tab: 'search', libraryType: 'video', searchType: 'all' })

  const blocked = bootApp(null, { blockTabStorage: true })
  assert.equal(blocked.elements.get('tab-download').attributes['aria-selected'], 'true')
  assert.doesNotThrow(() => clickMainTab(blocked, 'search'))
  assert.match(blocked.elements.get('content').innerHTML, /搜索库存/)
  assert.deepEqual(blocked.writes, [])
})

test('favorite channel form validates, adds, deduplicates, sorts, removes, and translates', () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, writes } = booted
  assert.match(elements.get('content').innerHTML, /收藏频道/)
  assert.match(elements.get('content').innerHTML, /还没有收藏频道/)

  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /请输入频道名称/)
  setChannelInput(booted, 'name', '  作者 <Original> {name}  ')
  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /请输入频道链接/)
  setChannelInput(booted, 'url', 'not a URL')
  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /请输入有效的 HTTP 或 HTTPS 频道链接/)
  setChannelInput(booted, 'url', 'https://example.com/channel')
  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /仅支持 YouTube/)

  const originalUrl = 'https://www.youtube.com/@DeepSeek'
  setChannelInput(booted, 'url', originalUrl)
  submitChannel(booted)
  let html = elements.get('content').innerHTML
  assert.match(html, /作者 &lt;Original&gt; \{name\}/)
  assert.match(html, /href="https:\/\/www\.youtube\.com\/@DeepSeek"/)
  assert.match(html, /target="_blank"/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.match(html, />YouTube<\/span>/)
  assert.match(html, /id="channel-name"[\s\S]*?value=""/)
  let saved = lastSavedChannels(booted)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].name, '作者 <Original> {name}')
  assert.equal(saved[0].url, originalUrl)
  assert.equal(saved[0].key, 'youtube:handle:deepseek')

  setChannelInput(booted, 'name', '重复频道')
  setChannelInput(booted, 'url', 'https://youtube.com/@deepseek/?utm_source=duplicate')
  const writeCount = writes.filter(([key]) => key === 'ytb-viewer-favorite-channels').length
  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /该频道已在收藏中/)
  assert.equal(writes.filter(([key]) => key === 'ytb-viewer-favorite-channels').length, writeCount)
  clickLanguage(booted)
  assert.match(elements.get('content').innerHTML, /Follow a channel/)
  assert.match(elements.get('content').innerHTML, /This channel is already in your favorites/)
  assert.equal(elements.get('tab-channels-label').textContent, 'Following')
  clickLanguage(booted)

  setChannelInput(booted, 'name', 'B 站作者')
  setChannelInput(booted, 'url', 'https://space.bilibili.com/123456')
  submitChannel(booted)
  html = elements.get('content').innerHTML
  assert.ok(html.indexOf('B 站作者') < html.indexOf('作者 &lt;Original&gt;'))
  saved = lastSavedChannels(booted)
  assert.equal(saved.length, 2)
  assert.equal(saved[0].platform, 'bilibili')

  clickDataAction(booted, { action: 'remove-channel', channelKey: 'youtube:handle:deepseek' })
  assert.doesNotMatch(elements.get('content').innerHTML, /作者 &lt;Original&gt;/)
  assert.match(elements.get('content').innerHTML, /B 站作者/)
  assert.equal(lastSavedChannels(booted).length, 1)
  clickDataAction(booted, { action: 'remove-channel', channelKey: 'bilibili:123456' })
  assert.match(elements.get('content').innerHTML, /还没有收藏频道/)
  assert.deepEqual(lastSavedChannels(booted), [])
})

test('favorite channels restore in newest-first order and damaged storage falls back safely', () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const savedChannels = JSON.stringify([
    { key: 'youtube:handle:deepseek', name: '旧频道', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 100 },
    { key: 'bilibili:123456', name: '新频道', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 200 },
    { key: 'wrong', name: '非法记录', url: 'https://example.com', platform: 'youtube', createdAt: 300 },
  ])
  const restored = bootApp(null, { savedTabs, savedChannels })
  const html = restored.elements.get('content').innerHTML
  assert.ok(html.indexOf('新频道') < html.indexOf('旧频道'))
  assert.doesNotMatch(html, /非法记录/)
  assert.match(html, /2 个频道/)
  assert.deepEqual(restored.writes, [])

  for (const damaged of ['{not json', '{}', '[{"name":"missing fields"}]']) {
    const fallback = bootApp(null, { savedTabs, savedChannels: damaged })
    assert.match(fallback.elements.get('content').innerHTML, /还没有收藏频道/)
  }
})

test('blocked favorite storage still allows session add and remove', () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, blockChannelStorage: true })
  setChannelInput(booted, 'name', '临时频道')
  setChannelInput(booted, 'url', 'https://space.bilibili.com/123456')
  assert.doesNotThrow(() => submitChannel(booted))
  assert.match(booted.elements.get('content').innerHTML, /临时频道/)
  assert.doesNotThrow(() => clickDataAction(booted, { action: 'remove-channel', channelKey: 'bilibili:123456' }))
  assert.match(booted.elements.get('content').innerHTML, /还没有收藏频道/)
  assert.deepEqual(booted.writes, [])
})

test('channels is the first keyboard tab and participates in tab persistence', () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'audio', searchType: 'video' })
  const booted = bootApp('en', { savedTabs })
  assert.match(booted.elements.get('content').innerHTML, /Follow a channel/)
  assert.equal(booted.elements.get('tab-channels').attributes['aria-selected'], 'true')
  clickMainTab(booted, 'download')
  assert.deepEqual(lastSavedTabs(booted), { tab: 'download', libraryType: 'audio', searchType: 'video' })
  clickMainTab(booted, 'channels')
  assert.deepEqual(lastSavedTabs(booted), { tab: 'channels', libraryType: 'audio', searchType: 'video' })

  booted.listeners.keydown({ target: booted.elements.get('tab-search'), key: 'Home', preventDefault() {} })
  assert.deepEqual(lastSavedTabs(booted), { tab: 'channels', libraryType: 'audio', searchType: 'video' })
  assert.equal(booted.elements.get('tab-channels').attributes['aria-selected'], 'true')
})
