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
  assert.equal(i18n.t('download.title'), '本地下载')
  assert.equal(i18n.t('download.thirdPartyTitle'), '第三方下载')
  assert.equal(i18n.t('library.itemCount', { count: 3 }), '共 3 项')
  assert.equal(i18n.t('phase.downloading'), '正在下载')
  assert.equal(i18n.t('error.network'), '无法连接到服务，请检查网络或确认服务正在运行。')

  i18n.setLanguage('en')
  assert.equal(i18n.t('download.title'), 'Local download')
  assert.equal(i18n.t('download.thirdPartyTitle'), 'Third-party download')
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
class FakeTextAreaElement extends FakeElement {}
class FakeSelectElement extends FakeElement {}
class FakeFormElement extends FakeElement {}
class FakeMediaElement extends FakeElement {}

function bootApp(savedLanguage = null, {
  existingDownload = null,
  savedTabs = null,
  savedPlayback = null,
  blockTabStorage = false,
  savedChannels = null,
  blockChannelStorage = false,
  channelServer = {},
  jobs = null,
  videos = null,
  dubEvents = null,
  summaryEvents = null,
  questionEvents = null,
  playerSummary = null,
  uploadResults = null,
  settingsServer = {},
} = {}) {
  const ids = [
    'content', 'main-scroll', 'notice-area', 'live-status', 'live-alert',
    'tab-channels', 'tab-download', 'tab-library', 'tab-search', 'tab-settings', 'library-count', 'download-count', 'theme-toggle',
    'language-toggle', 'brand-title', 'brand-tagline', 'main-tabs',
    'tab-channels-label', 'tab-download-label', 'tab-library-label', 'tab-search-label', 'tab-settings-label', 'initial-loading',
    'channel-url', 'channel-submit', 'sync-channels',
  ]
  const elements = new Map(ids.map(id => [id, new FakeElement(id)]))
  const languageToggle = elements.get('language-toggle')
  languageToggle.dataset = { action: 'toggle-language', focus: 'language-toggle' }
  for (const tab of ['channels', 'download', 'library', 'search', 'settings']) {
    elements.get(`tab-${tab}`).dataset = { action: 'tab', tab, focus: `tab-${tab}` }
  }
  const listeners = {}
  const writes = []
  const removals = []
  const channelApi = {
    channels: (channelServer.channels || []).map(record => ({ ...record })),
    cloudConfigured: channelServer.cloudConfigured === true,
    getFailures: channelServer.getFailures || 0,
    postFailures: channelServer.postFailures || 0,
    syncFailures: channelServer.syncFailures || 0,
    failKeys: new Set(channelServer.failKeys || []),
    syncResults: [...(channelServer.syncResults || [])],
    metadataRequests: [],
    feedRequests: [],
    requests: [],
  }
  const settingsApi = {
    requests: [],
    getFailures: settingsServer.getFailures || 0,
    snapshot: settingsServer.snapshot || {
      models: {
        asr: {
          values: { baseUrl: 'https://asr.example/v1', apiKey: '', model: 'whisper-1', responseFormat: '', prompt: '' },
          apiKeySet: true, apiKeyStored: false, overridden: [],
        },
        chat: {
          values: {
            baseUrl: 'https://chat.example/v1', apiKey: '', model: 'gpt-4o-mini',
            systemPrompt: '总结字幕', chapterSystemPrompt: '按章节总结字幕',
            mindmapSystemPrompt: '按思维导图输出 HTML', questionSystemPrompt: '根据时间戳字幕回答问题',
            userPrompt: '{{title}}\n{{transcript}}',
          },
          apiKeySet: false, apiKeyStored: false, overridden: [],
        },
        translate: {
          values: { baseUrl: '', apiKey: '', model: '', systemPrompt: '保留编号并逐行翻译。' },
          apiKeySet: false, apiKeyStored: false, overridden: [],
        },
        tts: {
          values: { provider: 'openai', baseUrl: '', apiKey: '', model: '', voice: 'alloy', stylePrompt: '自然、清晰、稳定地朗读。' },
          apiKeySet: false, apiKeyStored: false, overridden: [],
        },
      },
    },
  }
  const downloadRequests = []
  const playerSummaryRequests = []
  const summaryRequests = []
  const dubRequests = []
  const questionRequests = []
  const uploadRequests = []
  const respond = (body, status = 200) => Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    async json() { return body },
  })
  const apiError = (code, status = 500) => respond({ error: { code, detail: null } }, status)
  // Following and unfollowing a channel never reach the cloud; only backfill does.
  const localCloud = () => ({
    configured: channelApi.cloudConfigured,
    status: channelApi.cloudConfigured ? 'manual' : 'not_configured',
  })
  const description = { content: '' }
  const document = {
    documentElement: { lang: '', dataset: { theme: 'light' } },
    title: '',
    activeElement: null,
    getElementById(id) { return elements.get(id) || null },
      querySelector(selector) {
        if (selector === 'meta[name="description"]') return description
        if (selector === '[data-action="summarize-current"]') return elements.get('summarize-current-button') || null
        return null
      },
    querySelectorAll() { return [] },
    addEventListener(type, handler) { listeners[type] = handler },
  }
  document.querySelectorAll = selector => {
    if (selector === '[data-focus]') return [...elements.values()].filter(element => element.dataset.focus)
    if (selector === '[data-player-section]') return [...elements.values()].filter(element => element.dataset.playerSection)
    return []
  }
  for (const id of ['channel-url', 'channel-submit', 'sync-channels']) {
    elements.get(id).dataset.focus = id
  }
  for (const element of elements.values()) {
    element.focus = () => { document.activeElement = element }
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
        if (key === 'ytb-viewer-playback') return savedPlayback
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
      removeItem(key) {
        if (key === 'ytb-viewer-favorite-channels' && blockChannelStorage) throw new Error('channel storage removal blocked')
        removals.push(key)
      },
    },
    fetch(url, options = {}) {
      const method = options.method || 'GET'
      const body = typeof options.body === 'string' ? JSON.parse(options.body) : null
      if (url === '/api/settings' && method === 'GET') {
        settingsApi.requests.push({ method, url })
        if (settingsApi.getFailures > 0) {
          settingsApi.getFailures -= 1
          return apiError('network', 503)
        }
        return respond(settingsApi.snapshot)
      }
      if (url === '/api/settings' && method === 'PUT') {
        settingsApi.requests.push({ method, url, body })
        if (settingsServer.saveError) return apiError(settingsServer.saveError, 400)
        return respond(settingsServer.saveResponse || settingsApi.snapshot)
      }
      if (url === '/api/settings' && method === 'DELETE') {
        settingsApi.requests.push({ method, url })
        if (settingsServer.resetError) return apiError(settingsServer.resetError, 500)
        return respond(settingsServer.resetResponse || settingsApi.snapshot)
      }
      if (url === '/api/settings/test' && method === 'POST') {
        settingsApi.requests.push({ method, url, body })
        if (settingsServer.testError) return apiError(settingsServer.testError, 502)
        return respond({ ok: true })
      }
      if (url === '/api/channels' && method === 'GET') {
        channelApi.requests.push({ method, url })
        if (channelApi.getFailures > 0) {
          channelApi.getFailures -= 1
          return apiError('network')
        }
        return respond({ channels: channelApi.channels, cloudConfigured: channelApi.cloudConfigured })
      }
      if (url === '/api/channels' && method === 'POST') {
        channelApi.requests.push({ method, url, body })
        let record = body
        if (!Object.hasOwn(body, 'name') && !Object.hasOwn(body, 'createdAt')) {
          const parsed = context.YtbChannels.parseChannelUrl(body.url)
          if (!parsed.ok) return apiError('channel_invalid_url', 400)
          const existing = channelApi.channels.find(candidate => candidate.key === parsed.key)
          if (existing) return respond({ channel: existing, existing: true, cloud: localCloud() })
          channelApi.metadataRequests.push(parsed.url)
          if (channelServer.metadataError) return apiError(channelServer.metadataError, 400)
          const name = typeof channelServer.metadataName === 'function'
            ? channelServer.metadataName(parsed.url)
            : channelServer.metadataName || '自动频道'
          if (!name) return apiError('channel_metadata_failed', 400)
          record = { ...parsed, name, createdAt: Date.now() }
        }
        if (channelApi.postFailures > 0 || channelApi.failKeys.has(body.key)) {
          channelApi.postFailures = Math.max(0, channelApi.postFailures - 1)
          return apiError('network')
        }
        const existing = channelApi.channels.find(candidate => candidate.key === record.key)
        if (existing) return respond({ channel: existing, existing: true, cloud: localCloud() })
        channelApi.channels.push({ ...record })
        channelApi.channels.sort((left, right) => right.createdAt - left.createdAt)
        return respond({ channel: record, existing: false, cloud: localCloud() }, 201)
      }
      if (url.startsWith('/api/channels/') && method === 'DELETE') {
        const key = decodeURIComponent(url.slice('/api/channels/'.length))
        channelApi.requests.push({ method, url, key })
        const existing = channelApi.channels.find(record => record.key === key)
        if (!existing) return apiError('not_found', 404)
        channelApi.channels = channelApi.channels.filter(record => record.key !== key)
        return respond({ deleted: true, channel: existing, cloud: localCloud() })
      }
      if (url === '/api/channels/sync' && method === 'POST') {
        channelApi.requests.push({ method, url })
        if (channelApi.syncFailures > 0) {
          channelApi.syncFailures -= 1
          return apiError('network')
        }
        const result = channelApi.syncResults.shift() || {
          configured: channelApi.cloudConfigured,
          uploaded: 0,
          skipped: 0,
          failed: 0,
          total: channelApi.channels.length,
        }
        return respond(result)
      }
      const channelFeedMatch = /^\/api\/channels\/([^/]+)\/videos(?:\?.*)?$/.exec(url)
      if (method === 'GET' && channelFeedMatch) {
        const key = decodeURIComponent(channelFeedMatch[1])
        const refresh = url.includes('refresh=1')
        channelApi.feedRequests.push({ key, refresh })
        return respond({
          videos: channelServer.feedVideos?.[key] || [],
          source: 'test-feed',
          fetchedAt: '2026-12-27T08:00:00.000Z',
        })
      }
      if (url === '/api/download') {
        downloadRequests.push(body)
        return Promise.resolve({
          ok: existingDownload !== null,
          status: existingDownload === null ? 400 : 200,
          async json() {
            if (existingDownload !== null) return { existing: existingDownload }
            return { error: { code: 'invalid_url', detail: '原始 server detail {keep}' } }
          },
        })
      }
      const playerSummaryMatch = /^\/api\/videos\/([^/]+)\/summary$/.exec(url)
      if (method === 'GET' && playerSummaryMatch && playerSummary !== null) {
        playerSummaryRequests.push(decodeURIComponent(playerSummaryMatch[1]))
        return respond(playerSummary)
      }
      if (method === 'POST' && playerSummaryMatch && summaryEvents !== null) {
        summaryRequests.push(decodeURIComponent(playerSummaryMatch[1]))
        return ndjsonStream(summaryEvents)
      }
      const questionMatch = /^\/api\/videos\/([^/]+)\/question$/.exec(url)
      if (method === 'POST' && questionMatch && questionEvents !== null) {
        questionRequests.push({ id: decodeURIComponent(questionMatch[1]), body })
        return ndjsonStream(questionEvents)
      }
      if (method === 'POST' && /^\/api\/jobs\/[^/]+\/dismiss$/.test(url)) {
        return respond({ dismissed: true })
      }
      if (url === '/api/jobs' && jobs !== null) return respond({ jobs })
      if (url === '/api/videos' && videos !== null) return respond({ videos })
      if (url === '/api/upload' && method === 'POST' && uploadResults !== null) {
        uploadRequests.push(body)
        const next = uploadResults.shift() || { existing: true, recognitionUpdated: false }
        return next.error ? apiError(next.error, next.status || 500) : respond(next)
      }
      const dubMatch = /^\/api\/videos\/([^/]+)\/dub(\?refresh=1)?$/.exec(url)
      if (method === 'POST' && dubMatch && dubEvents !== null) {
        dubRequests.push({ id: decodeURIComponent(dubMatch[1]), refresh: dubMatch[2] === '?refresh=1' })
        return ndjsonStream(dubEvents)
      }
      return new Promise(() => {})
    },
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeInputElement,
    HTMLTextAreaElement: FakeTextAreaElement,
    HTMLSelectElement: FakeSelectElement,
    HTMLFormElement: FakeFormElement,
    HTMLMediaElement: FakeMediaElement,
    HTMLImageElement: class extends FakeElement {},
    URL,
    TextDecoder,
    AbortController,
  }
  vm.runInNewContext(source, context)
  vm.runInNewContext(channelSource, context)
  vm.runInNewContext(appSource, context)
  return { context, elements, listeners, writes, removals, channelApi, settingsApi, downloadRequests, playerSummaryRequests, summaryRequests, dubRequests, questionRequests, uploadRequests }
}

// The summary and dubbing endpoints stream NDJSON progress events.
function ndjsonStream(events) {
  const chunks = events.map(event => new TextEncoder().encode(`${JSON.stringify(event)}\n`))
  let index = 0
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: name => (name === 'content-type' ? 'application/x-ndjson; charset=utf-8' : null) },
    body: {
      getReader: () => ({
        // One chunk per macrotask, so a test can observe the panel between phases.
        read: async () => {
          await new Promise(resolve => setImmediate(resolve))
          return index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined }
        },
      }),
    },
  })
}

async function settle() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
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

function lastSavedPlayback(booted) {
  const writes = booted.writes.filter(([key]) => key === 'ytb-viewer-playback')
  assert.ok(writes.length > 0, 'expected a playback preference write')
  return JSON.parse(writes.at(-1)[1])
}

function mountPlaybackControls(booted) {
  const controls = new FakeElement('playback-controls')
  booted.elements.set(controls.id, controls)
  return controls
}

function changePlaybackOption(booted, option, value) {
  const select = new FakeSelectElement(`playback-${option}`)
  select.dataset = { playbackOption: option }
  select.value = value
  booted.listeners.change({ target: select })
}

function setStopMinutes(booted, value) {
  const input = new FakeInputElement('playback-stop')
  input.dataset = { playbackOption: 'stop' }
  input.value = value
  booted.listeners.change({ target: input })
}

function setStopToggle(booted, checked) {
  const input = new FakeInputElement('playback-stop-toggle')
  input.dataset = { playbackOption: 'stopToggle' }
  input.checked = checked
  booted.listeners.change({ target: input })
}

// The sandbox clock is replaced so deadlines can be reached without waiting.
function mockDate(booted, start) {
  const clock = { now: start.getTime() }
  const RealDate = Date
  booted.context.Date = class extends RealDate {
    static now() { return clock.now }
  }
  clock.advance = milliseconds => { clock.now += milliseconds }
  return clock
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

function setSettingsInput(booted, model, field, value, textarea = false) {
  const input = textarea ? new FakeTextAreaElement(`settings-${model}-${field}`) : new FakeInputElement(`settings-${model}-${field}`)
  input.dataset = { settingModel: model, settingField: field }
  input.value = value
  booted.listeners.input({ target: input, isComposing: false })
}

function setDownloadSettingInput(booted, field, value, textarea = false) {
  const input = textarea ? new FakeTextAreaElement(`download-${field}`) : new FakeInputElement(`download-${field}`)
  input.dataset = { downloadSetting: field }
  input.value = value
  booted.listeners.input({ target: input, isComposing: false })
}

function clickSettingsSection(booted, section) {
  clickDataAction(booted, { action: 'settings-section', settingsSection: section })
}

function mountPlayerAnalysis(booted) {
  const panel = new FakeElement('player-analysis-panel')
  booted.elements.set(panel.id, panel)
  for (const section of ['subtitles', 'summary', 'chapters', 'mindmap', 'question']) {
    const tab = new FakeElement(`player-section-${section}`)
    tab.dataset = { action: 'player-section', playerSection: section, focus: `player-section-${section}` }
    booted.elements.set(tab.id, tab)
  }
  return panel
}

function mountSummaryAnalysis(booted) {
  const panel = new FakeElement('summary-analysis-panel')
  booted.elements.set(panel.id, panel)
  for (const section of ['subtitles', 'summary', 'chapters', 'mindmap', 'question']) {
    const tab = new FakeElement(`summary-section-${section}`)
    tab.dataset = { action: 'summary-section', summarySection: section, focus: `summary-section-${section}` }
    booted.elements.set(tab.id, tab)
  }
  return panel
}

function selectTtsProvider(booted, value) {
  const select = new FakeSelectElement('settings-tts-provider')
  select.dataset = { settingModel: 'tts', settingField: 'provider' }
  select.value = value
  booted.listeners.change({ target: select })
}

function selectAsrType(booted, value) {
  const select = new FakeSelectElement('settings-asr-type')
  select.dataset = { settingModel: 'asr', settingField: 'type' }
  select.value = value
  booted.listeners.change({ target: select })
}

function selectTtsVoice(booted, value) {
  const select = new FakeSelectElement('settings-tts-voice')
  select.dataset = { settingModel: 'tts', settingField: 'voice' }
  select.value = value
  booted.listeners.change({ target: select })
}

function submitSettings(booted) {
  const form = new FakeFormElement('settings-form')
  booted.listeners.submit({ target: form, preventDefault() {} })
}

test('language button updates the real app UI, dynamic errors, storage, and accessibility text', async () => {
  const booted = bootApp()
  const { context, elements, listeners, writes } = booted
  assert.match(elements.get('content').innerHTML, /本地下载/)
  assert.match(elements.get('content').innerHTML, /第三方下载/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="third-party-video-url"/)
  clickDataAction(booted, { action: 'download-section', downloadSection: 'thirdParty' })
  assert.match(elements.get('content').innerHTML, /id="third-party-video-url"/)
  assert.equal(elements.get('language-toggle').textContent, 'EN')

  clickLanguage(booted)
  assert.equal(context.document.documentElement.lang, 'en')
  assert.equal(context.document.title, 'YouTube & Bilibili Media Library')
  assert.equal(elements.get('brand-title').textContent, 'Media Library')
  assert.equal(elements.get('tab-download-label').textContent, 'Download')
  assert.equal(elements.get('language-toggle').textContent, '中')
  assert.equal(elements.get('language-toggle').attributes['aria-label'], 'Switch to Chinese')
  assert.equal(elements.get('language-toggle').title, 'Switch to Chinese')
  assert.match(elements.get('content').innerHTML, /Local download/)
  assert.match(elements.get('content').innerHTML, /Third-party download/)
  assert.match(elements.get('content').innerHTML, /Download video/)
  assert.deepEqual(writes.filter(([key]) => key === 'ytb-viewer-language'), [['ytb-viewer-language', 'en']])

  clickDataAction(booted, { action: 'download-section', downloadSection: 'local' })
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
  assert.match(booted.elements.get('content').innerHTML, /Local download/)
  assert.match(booted.elements.get('content').innerHTML, /Third-party download/)
  assert.equal(booted.context.document.documentElement.lang, 'en')
  assert.equal(booted.context.document.documentElement.dataset.theme, 'light')
  assert.equal(booted.elements.get('language-toggle').textContent, '中')
  assert.deepEqual(booted.writes, [])
  clickDataAction(booted, { action: 'download-section', downloadSection: 'thirdParty' })
  assert.match(booted.elements.get('content').innerHTML, /id="third-party-video-url"/)
})

test('static helper text stays hidden across tabs while input placeholders remain', async () => {
  const videos = [{ id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-01T00:00:00.000Z', hasSummary: false }]
  const channels = [{ key: 'youtube:handle:alpha', name: 'Alpha', url: 'https://www.youtube.com/@Alpha', platform: 'youtube', createdAt: 200 }]
  const booted = bootApp(null, { videos, channelServer: { channels } })
  const { elements } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /placeholder="粘贴 YouTube 或 B 站视频链接"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)

  clickMainTab(booted, 'channels')
  await settle()
  assert.match(elements.get('content').innerHTML, /placeholder="粘贴 YouTube 或 B 站频道链接"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /更新于|1 个频道|未配置云端/)

  clickMainTab(booted, 'library')
  assert.match(elements.get('content').innerHTML, /Video one/)
  assert.doesNotMatch(elements.get('content').innerHTML, /共 1 项|class="hint"/)

  clickMainTab(booted, 'search')
  assert.match(elements.get('content').innerHTML, /placeholder="输入关键词，例如：GPU 微调"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)

  clickMainTab(booted, 'settings')
  await settle()
  clickSettingsSection(booted, 'models')
  assert.match(elements.get('content').innerHTML, /placeholder="https:\/\/api\.openai\.com\/v1"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)
})

test('download, library, and settings use vertical secondary tabs with independent panels', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-02T00:00:00.000Z', hasSummary: false },
    { id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', hasSummary: false },
  ]
  const booted = bootApp(null, { videos })
  const { elements } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /class="section-layout section-layout-wide"/)
  assert.match(elements.get('content').innerHTML, /class="tabs section-tabs-vertical download-section-tabs"/)
  assert.match(elements.get('content').innerHTML, /id="download-tab-local"[\s\S]*?aria-selected="true"/)
  clickDataAction(booted, { action: 'download-section', downloadSection: 'thirdParty' })
  assert.match(elements.get('content').innerHTML, /id="third-party-download-form"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="download-form"/)
  const downloadTab = new FakeElement()
  downloadTab.dataset = { action: 'download-section', downloadSection: 'thirdParty' }
  booted.listeners.keydown({ target: downloadTab, key: 'ArrowDown', preventDefault() {} })
  assert.match(elements.get('content').innerHTML, /id="download-form"/)

  clickMainTab(booted, 'library')
  assert.match(elements.get('content').innerHTML, /class="section-layout section-layout-wide"/)
  assert.match(elements.get('content').innerHTML, /class="tabs section-tabs-vertical library-type-tabs"/)
  clickDataAction(booted, { action: 'library-type', libraryType: 'audio' })
  assert.match(elements.get('content').innerHTML, /id="library-panel" role="tabpanel" aria-labelledby="library-tab-audio"/)
  assert.match(elements.get('content').innerHTML, /Audio one/)
  assert.doesNotMatch(elements.get('content').innerHTML, /Video one/)

  clickMainTab(booted, 'settings')
  await settle()
  assert.match(elements.get('content').innerHTML, /class="section-layout"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /section-layout-wide/)
  assert.match(elements.get('content').innerHTML, /class="tabs section-tabs-vertical settings-section-tabs"/)
  clickSettingsSection(booted, 'models')
  assert.match(elements.get('content').innerHTML, /id="settings-section-panel" role="tabpanel" aria-labelledby="settings-tab-models"/)
  assert.match(elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)
})

test('settings actions move into every card without overview or bottom save regions', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements } = booted
  await settle()
  let html = elements.get('content').innerHTML
  assert.doesNotMatch(html, /settings-overview|settings-bottom-actions|settings-unsaved/)
  assert.doesNotMatch(html, /settings-source|包含页面配置|环境变量/)
  assert.match(html, /settings-card-head[\s\S]*?settings-card-actions[\s\S]*?data-focus="settings-save-download"/)
  assert.match(html, /data-focus="settings-reset-download"/)
  assert.equal((html.match(/class="btn btn-primary settings-save"/g) || []).length, 1)

  clickSettingsSection(booted, 'models')
  html = elements.get('content').innerHTML
  assert.doesNotMatch(html, /settings-overview|settings-bottom-actions|settings-unsaved/)
  assert.doesNotMatch(html, /settings-source|包含页面配置|环境变量/)
  for (const model of ['asr', 'chat', 'translate', 'tts']) {
    assert.match(html, new RegExp(`data-focus="settings-save-${model}"`))
    assert.match(html, new RegExp(`data-focus="settings-reset-${model}"`))
  }
  assert.equal((html.match(/class="btn btn-primary settings-save"/g) || []).length, 4)
  assert.equal((html.match(/data-action="reset-settings"/g) || []).length, 4)
})

test('download form renders and submits the selected video resolution and audio quality', async () => {
  const booted = bootApp()
  const { elements, listeners, downloadRequests } = booted
  assert.match(elements.get('content').innerHTML, /id="video-resolution"/)
  assert.match(elements.get('content').innerHTML, /id="audio-quality"/)
  assert.match(elements.get('content').innerHTML, /最佳（源站可用最高）/)
  assert.match(elements.get('content').innerHTML, /最佳（VBR）/)

  const resolution = new FakeSelectElement('video-resolution')
  resolution.dataset = { downloadOption: 'resolution' }
  resolution.value = '1080'
  listeners.change({ target: resolution })
  const quality = new FakeSelectElement('audio-quality')
  quality.dataset = { downloadOption: 'audioQuality' }
  quality.value = '192K'
  listeners.change({ target: quality })
  const input = new FakeInputElement('video-url')
  input.value = 'https://youtu.be/TestVideo01'
  listeners.input({ target: input, isComposing: false })

  const form = new FakeFormElement('download-form')
  listeners.submit({ target: form, submitter: { value: 'video' }, preventDefault() {} })
  await settle()
  listeners.submit({ target: form, submitter: { value: 'audio' }, preventDefault() {} })
  await settle()
  const expected = {
    url: 'https://youtu.be/TestVideo01', resolution: '1080', audioQuality: '192K',
  }
  assert.deepEqual(downloadRequests, [
    { ...expected, type: 'video' },
    { ...expected, type: 'audio' },
  ])
  assert.match(elements.get('content').innerHTML, /value="1080" selected/)
  assert.match(elements.get('content').innerHTML, /value="192K" selected/)
})

test('retrying a failed download preserves its original quality options', async () => {
  const job = {
    id: 'job-quality', videoId: 'TestVideo01', type: 'video', url: 'https://www.youtube.com/watch?v=TestVideo01',
    resolution: '720', audioQuality: '128K', status: 'error', phase: 'error', progress: 0, title: 'Quality test',
    error: { code: 'download_failed', detail: null }, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:01.000Z',
  }
  const booted = bootApp(null, { jobs: [job] })
  await settle()
  clickDataAction(booted, { action: 'retry-job', jobId: job.id })
  await settle()
  assert.deepEqual(booted.downloadRequests[0], {
    url: job.url, type: 'video', resolution: '720', audioQuality: '128K',
  })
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
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'library', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
  assert.equal(elements.get('tab-library').attributes['aria-selected'], 'true')
  assert.doesNotMatch(elements.get('content').innerHTML, /id="player-video"/)
})

test('main, library, and search tab changes save immediately with independent fallback', () => {
  const savedTabs = JSON.stringify({
    tab: 'invalid', libraryType: 'audio', searchType: 'invalid', downloadSection: 'invalid', settingsSection: 'invalid',
  })
  const booted = bootApp(null, { savedTabs })
  assert.equal(booted.elements.get('tab-download').attributes['aria-selected'], 'true')

  clickMainTab(booted, 'search')
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'search', libraryType: 'audio', searchType: 'all', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
  clickDataAction(booted, { action: 'search-type', searchType: 'video' })
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'search', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })

  clickMainTab(booted, 'library')
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'library', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
  clickDataAction(booted, { action: 'library-type', libraryType: 'video' })
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'library', libraryType: 'video', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
})

test('malformed or blocked tab storage falls back safely without blocking navigation', () => {
  const malformed = bootApp(null, { savedTabs: '{not json' })
  assert.equal(malformed.elements.get('tab-download').attributes['aria-selected'], 'true')
  clickMainTab(malformed, 'search')
  assert.deepEqual(lastSavedTabs(malformed), {
    tab: 'search', libraryType: 'video', searchType: 'all', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })

  const blocked = bootApp(null, { blockTabStorage: true })
  assert.equal(blocked.elements.get('tab-download').attributes['aria-selected'], 'true')
  assert.doesNotThrow(() => clickMainTab(blocked, 'search'))
  assert.match(blocked.elements.get('content').innerHTML, /搜索库存/)
  assert.deepEqual(blocked.writes, [])
})

test('download and settings secondary tabs persist and restore independently', async () => {
  const savedTabs = JSON.stringify({
    tab: 'download',
    libraryType: 'video',
    searchType: 'all',
    downloadSection: 'thirdParty',
    settingsSection: 'models',
  })
  const booted = bootApp(null, { savedTabs })
  const { elements } = booted
  assert.match(elements.get('content').innerHTML, /id="third-party-download-form"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="download-form"/)

  clickMainTab(booted, 'settings')
  await settle()
  assert.match(elements.get('content').innerHTML, /id="settings-tab-models"[\s\S]*?aria-selected="true"/)
  assert.match(elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="download-retries"/)

  clickSettingsSection(booted, 'download')
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'settings', libraryType: 'video', searchType: 'all', downloadSection: 'thirdParty', settingsSection: 'download', channelKey: null,
  })
  clickMainTab(booted, 'download')
  clickDataAction(booted, { action: 'download-section', downloadSection: 'local' })
  const latest = lastSavedTabs(booted)
  assert.deepEqual(latest, {
    tab: 'download', libraryType: 'video', searchType: 'all', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })

  const reloaded = bootApp(null, { savedTabs: JSON.stringify(latest) })
  assert.match(reloaded.elements.get('content').innerHTML, /id="download-form"/)
  assert.doesNotMatch(reloaded.elements.get('content').innerHTML, /id="third-party-download-form"/)
  clickMainTab(reloaded, 'settings')
  await settle()
  assert.match(reloaded.elements.get('content').innerHTML, /id="download-retries"/)
  assert.doesNotMatch(reloaded.elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)
})

test('favorite channel form validates and asynchronously adds, deduplicates, and removes via the server', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const metadataName = url => url.includes('bilibili.com') ? 'B 站作者' : '作者 <Original> {name}'
  const booted = bootApp(null, { savedTabs, channelServer: { metadataName } })
  const { elements, channelApi } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /收藏频道/)
  assert.match(elements.get('content').innerHTML, /还没有收藏频道/)
  assert.doesNotMatch(elements.get('content').innerHTML, /未配置云端/)
  assert.doesNotMatch(elements.get('content').innerHTML, /<label class="field-label" for="channel-url">/)
  assert.match(elements.get('content').innerHTML, /aria-label="频道链接"/)
  assert.match(elements.get('content').innerHTML, /placeholder="粘贴 YouTube 或 B 站频道链接"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="channel-name"/)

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
  assert.match(elements.get('content').innerHTML, /正在获取频道信息…/)
  await settle()
  let html = elements.get('content').innerHTML
  assert.match(html, /作者 &lt;Original&gt; \{name\}/)
  assert.match(html, /href="https:\/\/www\.youtube\.com\/@DeepSeek"/)
  assert.match(html, /target="_blank"/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.match(html, />YouTube<\/span>/)
  assert.match(html, /id="channel-url"[\s\S]*?value=""/)
  assert.equal(booted.context.document.activeElement.id, 'channel-url')
  const addition = channelApi.requests.find(request => request.method === 'POST' && request.url === '/api/channels')
  assert.deepEqual({ ...addition.body }, { url: originalUrl })
  assert.deepEqual(channelApi.metadataRequests, [originalUrl])
  assert.equal(channelApi.channels.length, 1)
  assert.equal(channelApi.channels[0].name, '作者 <Original> {name}')
  assert.equal(channelApi.channels[0].url, originalUrl)
  assert.equal(channelApi.channels[0].key, 'youtube:handle:deepseek')
  assert.match(elements.get('notice-area').innerHTML, /已保存到本地数据库/)
  assert.equal(booted.writes.some(([key]) => key === 'ytb-viewer-favorite-channels'), false)

  setChannelInput(booted, 'url', 'https://youtube.com/@deepseek/?utm_source=duplicate')
  const requestCount = channelApi.requests.filter(request => request.method === 'POST' && request.url === '/api/channels').length
  submitChannel(booted)
  assert.match(elements.get('content').innerHTML, /该频道已在收藏中/)
  assert.equal(channelApi.requests.filter(request => request.method === 'POST' && request.url === '/api/channels').length, requestCount)
  clickLanguage(booted)
  assert.match(elements.get('content').innerHTML, /Follow a channel/)
  assert.match(elements.get('content').innerHTML, /This channel is already in your favorites/)
  assert.equal(elements.get('tab-channels-label').textContent, 'Following')
  clickLanguage(booted)

  setChannelInput(booted, 'url', 'https://space.bilibili.com/123456')
  submitChannel(booted)
  await settle()
  html = elements.get('content').innerHTML
  assert.equal(channelApi.channels.length, 2)
  assert.equal(channelApi.channels[0].createdAt >= channelApi.channels[1].createdAt, true)
  assert.match(html, /B 站作者/)

  clickDataAction(booted, { action: 'remove-channel', channelKey: 'youtube:handle:deepseek' })
  await settle()
  assert.doesNotMatch(elements.get('content').innerHTML, /作者 &lt;Original&gt;/)
  assert.match(elements.get('content').innerHTML, /B 站作者/)
  assert.equal(channelApi.channels.length, 1)
  clickDataAction(booted, { action: 'remove-channel', channelKey: 'bilibili:123456' })
  await settle()
  assert.match(elements.get('content').innerHTML, /还没有收藏频道/)
  assert.equal(booted.context.document.activeElement.id, 'channel-url')
  assert.deepEqual(channelApi.channels, [])
})

test('channel metadata errors keep the URL and restore focus to the link field', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const originalUrl = 'https://www.youtube.com/@MetadataFailure'
  const booted = bootApp(null, {
    savedTabs,
    channelServer: { metadataError: 'channel_metadata_failed' },
  })
  await settle()
  setChannelInput(booted, 'url', originalUrl)
  submitChannel(booted)
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /无法获取频道名称/)
  assert.match(booted.elements.get('content').innerHTML, new RegExp(`value="${originalUrl}"`))
  assert.equal(booted.context.document.activeElement.id, 'channel-url')
  assert.deepEqual(booted.channelApi.channels, [])
  assert.deepEqual(booted.channelApi.metadataRequests, [originalUrl])
})

test('server channels load asynchronously in newest-first order without using localStorage as a data source', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const channels = [
    { key: 'youtube:handle:deepseek', name: '旧频道', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 100 },
    { key: 'bilibili:123456', name: '新频道', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 200 },
  ]
  const restored = bootApp(null, { savedTabs, channelServer: { channels } })
  await settle()
  const html = restored.elements.get('content').innerHTML
  assert.ok(html.indexOf('新频道') < html.indexOf('旧频道'))
  assert.equal((html.match(/role="tab"/g) || []).length, 2)
  assert.equal(lastSavedTabs(restored).channelKey, 'bilibili:123456')
  assert.equal(restored.writes.some(([key]) => key === 'ytb-viewer-favorite-channels'), false)
  assert.deepEqual(restored.removals, [])
})

test('favorite channels fill the left column with the form and videos on the right', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const channels = [
    { key: 'youtube:handle:alpha', name: 'Alpha', url: 'https://www.youtube.com/@Alpha', platform: 'youtube', createdAt: 200 },
    { key: 'bilibili:123456', name: 'Beta', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 100 },
  ]
  const feedVideos = {
    'youtube:handle:alpha': [{ id: 'alpha-video', title: 'Alpha latest video', url: 'https://youtu.be/TestVideo01', duration: 12, views: 100, publishedAt: '2026-12-01T00:00:00.000Z', libraryId: 'TestVideo01' }],
    'bilibili:123456': [{ id: 'beta-video', title: 'Beta latest video', url: 'https://www.bilibili.com/video/BV18Ekxz5ENM', duration: 20, views: 200, publishedAt: '2026-12-02T00:00:00.000Z', libraryId: 'bilibili-BV18Ekxz5ENM' }],
  }
  const booted = bootApp(null, { savedTabs, channelServer: { channels, feedVideos } })
  const { elements, channelApi } = booted
  await settle()
  let html = elements.get('content').innerHTML
  assert.match(html, /class="channel-tabs" role="tablist"/)
  assert.match(html, /<section class="channel-browser"[\s\S]*?<aside class="channel-sidebar">[\s\S]*?<div class="channel-content">[\s\S]*?<div class="card channel-form-card">[\s\S]*?<section class="channel-feed"/)
  assert.ok(html.indexOf('class="channel-browser"') < html.indexOf('class="card channel-form-card"'))
  assert.match(html, /id="channel-youtube-handle-alpha"[\s\S]*?role="tab"[\s\S]*?aria-selected="true"/)
  assert.match(html, /role="tabpanel"[\s\S]*?Alpha latest video/)
  assert.doesNotMatch(html, /Beta latest video/)
  assert.deepEqual(channelApi.feedRequests, [{ key: 'youtube:handle:alpha', refresh: false }])

  clickDataAction(booted, { action: 'toggle-channel', channelKey: 'bilibili:123456' })
  await settle()
  html = elements.get('content').innerHTML
  assert.match(html, /id="channel-bilibili-123456"[\s\S]*?role="tab"[\s\S]*?aria-selected="true"/)
  assert.match(html, /Beta latest video/)
  assert.doesNotMatch(html, /Alpha latest video/)
  assert.deepEqual(channelApi.feedRequests, [
    { key: 'youtube:handle:alpha', refresh: false },
    { key: 'bilibili:123456', refresh: false },
  ])

  const keyboardTab = new FakeElement()
  keyboardTab.dataset = { action: 'toggle-channel', channelKey: 'bilibili:123456' }
  booted.listeners.keydown({ target: keyboardTab, key: 'ArrowUp', preventDefault() {} })
  assert.match(elements.get('content').innerHTML, /Alpha latest video/)
  assert.equal(channelApi.feedRequests.length, 2, 'cached channel videos are reused')

  clickDataAction(booted, { action: 'remove-channel', channelKey: 'youtube:handle:alpha' })
  await settle()
  html = elements.get('content').innerHTML
  assert.match(html, /id="channel-bilibili-123456"[\s\S]*?role="tab"[\s\S]*?aria-selected="true"/)
  assert.match(html, /Beta latest video/)
  assert.equal(channelApi.channels.length, 1)
  assert.equal(channelApi.feedRequests.length, 2)
})

test('selected channel restores from tab preferences and updates after switching or removal', async () => {
  const channels = [
    { key: 'youtube:handle:alpha', name: 'Alpha', url: 'https://www.youtube.com/@Alpha', platform: 'youtube', createdAt: 200 },
    { key: 'bilibili:123456', name: 'Beta', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 100 },
  ]
  const feedVideos = {
    'youtube:handle:alpha': [{ id: 'alpha-video', title: 'Alpha latest video', url: 'https://youtu.be/TestVideo01' }],
    'bilibili:123456': [{ id: 'beta-video', title: 'Beta latest video', url: 'https://www.bilibili.com/video/BV18Ekxz5ENM' }],
  }
  const savedTabs = JSON.stringify({
    tab: 'channels', libraryType: 'video', searchType: 'all', channelKey: 'bilibili:123456',
  })
  const booted = bootApp(null, { savedTabs, channelServer: { channels, feedVideos } })
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /id="channel-bilibili-123456"[\s\S]*?aria-selected="true"/)
  assert.match(booted.elements.get('content').innerHTML, /Beta latest video/)
  assert.doesNotMatch(booted.elements.get('content').innerHTML, /Alpha latest video/)
  assert.deepEqual(booted.channelApi.feedRequests, [{ key: 'bilibili:123456', refresh: false }])
  assert.deepEqual(booted.writes, [])

  clickDataAction(booted, { action: 'toggle-channel', channelKey: 'youtube:handle:alpha' })
  await settle()
  assert.equal(lastSavedTabs(booted).channelKey, 'youtube:handle:alpha')

  const reloaded = bootApp(null, {
    savedTabs: JSON.stringify(lastSavedTabs(booted)),
    channelServer: { channels, feedVideos },
  })
  await settle()
  assert.match(reloaded.elements.get('content').innerHTML, /id="channel-youtube-handle-alpha"[\s\S]*?aria-selected="true"/)
  assert.match(reloaded.elements.get('content').innerHTML, /Alpha latest video/)
  assert.deepEqual(reloaded.channelApi.feedRequests, [{ key: 'youtube:handle:alpha', refresh: false }])

  clickDataAction(reloaded, { action: 'remove-channel', channelKey: 'youtube:handle:alpha' })
  await settle()
  assert.equal(lastSavedTabs(reloaded).channelKey, 'bilibili:123456')
  assert.match(reloaded.elements.get('content').innerHTML, /Beta latest video/)

  const missing = bootApp(null, {
    savedTabs: JSON.stringify({ ...JSON.parse(savedTabs), channelKey: 'youtube:handle:missing' }),
    channelServer: { channels, feedVideos },
  })
  await settle()
  assert.equal(lastSavedTabs(missing).channelKey, 'youtube:handle:alpha')
  assert.match(missing.elements.get('content').innerHTML, /id="channel-youtube-handle-alpha"[\s\S]*?aria-selected="true"/)
})

test('favoriting and unfollowing stay local without any cloud request', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const key = 'youtube:handle:deepseek'
  const booted = bootApp(null, {
    savedTabs,
    channelServer: { cloudConfigured: true, metadataName: '本地成功' },
  })
  await settle()
  setChannelInput(booted, 'url', 'https://www.youtube.com/@DeepSeek')
  submitChannel(booted)
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /本地成功/)
  assert.match(booted.elements.get('notice-area').innerHTML, /收藏不会自动同步云端/)
  assert.equal(booted.channelApi.channels.length, 1)

  clickDataAction(booted, { action: 'remove-channel', channelKey: key })
  await settle()
  assert.equal(booted.channelApi.channels.length, 0)
  assert.match(booted.elements.get('notice-area').innerHTML, /已从本地数据库取消收藏/)
  assert.match(booted.elements.get('notice-area').innerHTML, /不会同步到云端/)
  assert.deepEqual(booted.channelApi.requests.filter(request => request.url === '/api/channels/sync'), [])
})

test('cloud backfill shows busy, partial success, and retry feedback', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const channels = [
    { key: 'youtube:handle:deepseek', name: '频道一', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 200 },
    { key: 'bilibili:123456', name: '频道二', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 100 },
  ]
  const syncResults = [
    { configured: true, uploaded: 1, skipped: 1, failed: 1, total: 3 },
    { configured: true, uploaded: 1, skipped: 0, failed: 0, total: 1 },
  ]
  const booted = bootApp(null, { savedTabs, channelServer: { channels, cloudConfigured: true, syncResults } })
  await settle()
  assert.match(booted.elements.get('content').innerHTML, />同步云端<\/button>/)
  clickDataAction(booted, { action: 'sync-channels' })
  assert.match(booted.elements.get('content').innerHTML, /正在补传…/)
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /上次补传：上传 1 项，跳过已有 1 项，失败 1 项/)
  assert.equal(booted.context.document.activeElement.id, 'sync-channels')
  assert.match(booted.elements.get('notice-area').innerHTML, /补传部分完成/)
  assert.match(booted.elements.get('notice-area').innerHTML, /云端额外收藏未删除/)

  clickDataAction(booted, { action: 'sync-channels' })
  await settle()
  assert.match(booted.elements.get('notice-area').innerHTML, /补传完成：上传 1 项，跳过已有 0 项/)
  assert.match(booted.elements.get('content').innerHTML, /上次补传：上传 1 项，跳过已有 0 项，失败 0 项/)
})

test('legacy migration clears browser data only after every item succeeds', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const savedChannels = JSON.stringify([
    { key: 'youtube:handle:deepseek', name: '旧频道', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 100 },
    { key: 'bilibili:123456', name: '新频道', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 200 },
  ])
  const booted = bootApp(null, { savedTabs, savedChannels })
  await settle()
  assert.equal(booted.channelApi.channels.length, 2)
  assert.equal(booted.channelApi.channels[0].name, '新频道')
  assert.deepEqual(booted.removals, ['ytb-viewer-favorite-channels'])
  assert.equal(booted.writes.some(([key]) => key === 'ytb-viewer-favorite-channels'), false)
  assert.deepEqual(booted.channelApi.metadataRequests, [])
  assert.match(booted.elements.get('content').innerHTML, /已将 2 个旧收藏迁移到本地数据库/)
})

test('failed migration retains legacy data and a later retry completes it', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const savedChannels = JSON.stringify([
    { key: 'youtube:handle:deepseek', name: '重试频道', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 200 },
    { key: 'bilibili:123456', name: '已迁频道', url: 'https://space.bilibili.com/123456', platform: 'bilibili', createdAt: 100 },
  ])
  const booted = bootApp(null, {
    savedTabs,
    savedChannels,
    channelServer: { failKeys: ['youtube:handle:deepseek'] },
  })
  await settle()
  assert.deepEqual(booted.removals, [])
  assert.equal(booted.channelApi.channels.length, 1)
  assert.match(booted.elements.get('content').innerHTML, /原浏览器数据已保留/)

  booted.channelApi.failKeys.clear()
  clickDataAction(booted, { action: 'retry-channels' })
  await settle()
  assert.equal(booted.channelApi.channels.length, 2)
  assert.deepEqual(booted.removals, ['ytb-viewer-favorite-channels'])
  assert.match(booted.elements.get('content').innerHTML, /已将 2 个旧收藏迁移到本地数据库/)
})

test('channel loading errors keep legacy data until loading and migration succeed', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const savedChannels = JSON.stringify([
    { key: 'youtube:handle:deepseek', name: '等待迁移', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 100 },
  ])
  const booted = bootApp(null, { savedTabs, savedChannels, channelServer: { getFailures: 1 } })
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /无法加载收藏频道/)
  assert.deepEqual(booted.removals, [])
  assert.equal(booted.channelApi.requests.some(request => request.method === 'POST'), false)

  clickDataAction(booted, { action: 'retry-channels' })
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /等待迁移/)
  assert.deepEqual(booted.removals, ['ytb-viewer-favorite-channels'])
})

test('migration never reports a cloud failure and invalid or blocked storage is safe', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'video', searchType: 'all' })
  const savedChannels = JSON.stringify([
    { key: 'youtube:handle:deepseek', name: '本地迁移成功', url: 'https://www.youtube.com/@DeepSeek', platform: 'youtube', createdAt: 100 },
  ])
  const withCloud = bootApp(null, {
    savedTabs,
    savedChannels,
    channelServer: { cloudConfigured: true },
  })
  await settle()
  assert.deepEqual(withCloud.removals, ['ytb-viewer-favorite-channels'])
  assert.match(withCloud.elements.get('content').innerHTML, /已将 1 个旧收藏迁移到本地数据库/)
  assert.doesNotMatch(withCloud.elements.get('content').innerHTML, /云端同步失败/)

  const invalid = bootApp(null, { savedTabs, savedChannels: '{not json' })
  await settle()
  assert.deepEqual(invalid.removals, [])
  assert.match(invalid.elements.get('content').innerHTML, /旧收藏记录无效/)

  const blocked = bootApp(null, { savedTabs, savedChannels, blockChannelStorage: true })
  await settle()
  assert.deepEqual(blocked.removals, [])
  assert.match(blocked.elements.get('content').innerHTML, /无法读取浏览器旧收藏/)
})

test('channels is the first keyboard tab and participates in tab persistence', async () => {
  const savedTabs = JSON.stringify({ tab: 'channels', libraryType: 'audio', searchType: 'video' })
  const booted = bootApp('en', { savedTabs })
  await settle()
  assert.match(booted.elements.get('content').innerHTML, /Follow a channel/)
  assert.equal(booted.elements.get('tab-channels').attributes['aria-selected'], 'true')
  clickMainTab(booted, 'download')
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'download', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
  clickMainTab(booted, 'channels')
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'channels', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })

  booted.listeners.keydown({ target: booted.elements.get('tab-search'), key: 'Home', preventDefault() {} })
  assert.deepEqual(lastSavedTabs(booted), {
    tab: 'channels', libraryType: 'audio', searchType: 'video', downloadSection: 'local', settingsSection: 'download', channelKey: null,
  })
  assert.equal(booted.elements.get('tab-channels').attributes['aria-selected'], 'true')
})

test('model settings load safely and save only changed fields without retaining secrets', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)
  assert.match(elements.get('content').innerHTML, /id="settings-asr-title"/)
  assert.match(elements.get('content').innerHTML, /语音识别/)
  assert.match(elements.get('content').innerHTML, /内容总结/)
  assert.match(elements.get('content').innerHTML, /字幕翻译/)
  assert.match(elements.get('content').innerHTML, /语音合成/)
  assert.match(elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)
  assert.match(elements.get('content').innerHTML, /id="settings-translate-systemPrompt"/)
  assert.match(elements.get('content').innerHTML, /type="password"/)
  assert.equal(elements.get('tab-settings').attributes['aria-selected'], 'true')

  setSettingsInput(booted, 'chat', 'model', 'summary-v2')
  setSettingsInput(booted, 'asr', 'prompt', 'GPU、专有名词 <原文>', true)
  setSettingsInput(booted, 'asr', 'apiKey', 'new-secret')
  setSettingsInput(booted, 'translate', 'systemPrompt', '保留编号，按指定风格翻译。', true)
  submitSettings(booted)
  await settle()
  const save = settingsApi.requests.find(request => request.method === 'PUT')
  assert.ok(save)
  assert.deepEqual(JSON.parse(JSON.stringify(save.body)), {
    models: {
      asr: { apiKey: 'new-secret', prompt: 'GPU、专有名词 <原文>' },
      chat: { model: 'summary-v2' },
      translate: { systemPrompt: '保留编号，按指定风格翻译。' },
    },
  })
  assert.doesNotMatch(elements.get('content').innerHTML, /new-secret/)
  assert.match(elements.get('notice-area').innerHTML, /设置已保存/)
  assert.equal(settingsApi.requests.some(request => request.url === '/api/settings/test'), false)

  clickLanguage(booted)
  assert.match(elements.get('content').innerHTML, /Save changes/)
  assert.match(elements.get('content').innerHTML, /Speech recognition/)
  assert.equal(elements.get('tab-settings-label').textContent, 'Settings')
})

test('download auto-sync saves independently and keeps model settings unchanged', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi, listeners } = booted
  settingsApi.snapshot.download = { autoSync: false, overridden: false, cloudConfigured: true }
  await settle()
  assert.match(elements.get('content').innerHTML, /下载设置/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="hint"/)
  assert.match(elements.get('content').innerHTML, /id="download-auto-sync"/)
  assert.match(
    elements.get('content').innerHTML,
    /<div class="settings-grid download-settings-grid">[\s\S]*?id="download-metadata-timeout-ms"[\s\S]*?<div class="settings-field download-sync-setting">[\s\S]*?id="download-auto-sync"/,
  )
  assert.doesNotMatch(elements.get('content').innerHTML, /class="download-sync-settings"/)

  const toggle = new FakeInputElement('download-auto-sync')
  toggle.checked = true
  listeners.change({ target: toggle })
  settingsApi.snapshot.download = { autoSync: true, overridden: true, cloudConfigured: true }
  submitSettings(booted)
  await settle()

  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.ok(saved)
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), { download: { autoSync: true } })
  assert.equal(Object.hasOwn(saved.body, 'models'), false)
  assert.match(elements.get('notice-area').innerHTML, /设置已保存/)
  assert.match(elements.get('content').innerHTML, /id="download-auto-sync"[\s\S]*?checked/)
})

test('download and model tabs retain drafts, validate values, and save all download settings', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  const ytDlpArgs = '["--proxy","http://127.0.0.1:7890"]'
  settingsApi.snapshot.download = {
    autoSync: false,
    retries: 3,
    maxConcurrent: 2,
    metadataTimeoutMs: 60000,
    ytDlpArgs,
    overridden: false,
    cloudConfigured: true,
  }
  await settle()
  assert.match(elements.get('content').innerHTML, /id="settings-tab-download"[^>]*aria-selected="true"/)
  assert.match(elements.get('content').innerHTML, /id="download-retries"[^>]*value="3"/)
  assert.match(elements.get('content').innerHTML, /id="download-max-concurrent"[^>]*value="2"/)
  assert.match(elements.get('content').innerHTML, /id="download-metadata-timeout-ms"[^>]*value="60000"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="download-yt-dlp-args"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /额外 yt-dlp 参数/)
  assert.doesNotMatch(elements.get('content').innerHTML, /127\.0\.0\.1:7890/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)

  setDownloadSettingInput(booted, 'retries', '11')
  submitSettings(booted)
  assert.match(elements.get('content').innerHTML, /请输入 0 到 10 之间的整数/)
  assert.equal(settingsApi.requests.some(request => request.method === 'PUT'), false)

  setDownloadSettingInput(booted, 'retries', '5')
  setDownloadSettingInput(booted, 'maxConcurrent', '4')
  setDownloadSettingInput(booted, 'metadataTimeoutMs', '120000')
  clickSettingsSection(booted, 'models')
  assert.match(elements.get('content').innerHTML, /id="settings-chat-userPrompt"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="download-retries"/)
  clickSettingsSection(booted, 'download')
  assert.match(elements.get('content').innerHTML, /id="download-retries"[^>]*value="5"/)
  assert.match(elements.get('content').innerHTML, /id="download-max-concurrent"[^>]*value="4"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /127\.0\.0\.1:7890/)

  settingsApi.snapshot.download = {
    ...settingsApi.snapshot.download,
    retries: 5,
    maxConcurrent: 4,
    metadataTimeoutMs: 120000,
    ytDlpArgs,
    overridden: true,
  }
  submitSettings(booted)
  await settle()
  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.ok(saved)
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), {
    download: { retries: 5, maxConcurrent: 4, metadataTimeoutMs: 120000 },
  })
  assert.match(elements.get('notice-area').innerHTML, /设置已保存/)
  assert.doesNotMatch(elements.get('content').innerHTML, /127\.0\.0\.1:7890/)
})

test('model settings validate URLs and test the current unsaved provider values', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  setSettingsInput(booted, 'tts', 'baseUrl', 'ftp://invalid.example/v1')
  clickDataAction(booted, { action: 'test-settings', model: 'tts' })
  assert.match(elements.get('content').innerHTML, /请输入有效的 HTTP 或 HTTPS 服务地址/)
  assert.equal(settingsApi.requests.some(request => request.url === '/api/settings/test'), false)

  setSettingsInput(booted, 'tts', 'baseUrl', 'http://localhost:9000/v1')
  setSettingsInput(booted, 'tts', 'model', 'tts-local')
  setSettingsInput(booted, 'tts', 'voice', 'zh-CN')
  setSettingsInput(booted, 'tts', 'apiKey', 'test-key')
  clickDataAction(booted, { action: 'test-settings', model: 'tts' })
  await settle()
  const tested = settingsApi.requests.find(request => request.url === '/api/settings/test')
  assert.ok(tested)
  assert.equal(tested.body.model, 'tts')
  assert.equal(tested.body.values.baseUrl, 'http://localhost:9000/v1')
  assert.equal(tested.body.values.model, 'tts-local')
  assert.equal(tested.body.values.voice, 'zh-CN')
  assert.equal(tested.body.values.apiKey, 'test-key')
  assert.match(elements.get('content').innerHTML, /连接测试成功/)

  setSettingsInput(booted, 'chat', 'userPrompt', '缺少占位符', true)
  submitSettings(booted)
  assert.match(elements.get('content').innerHTML, /必须包含 \{\{transcript\}\}/)
  assert.equal(settingsApi.requests.some(request => request.method === 'PUT'), false)
})

test('TTS provider select lists MIMO first, applies presets, and tests the selected format', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  const initial = elements.get('content').innerHTML
  assert.ok(initial.indexOf('value="mimo"') < initial.indexOf('value="openai"'))
  assert.match(initial, /value="openai" selected>OpenAI 兼容/)
  assert.doesNotMatch(initial, /id="settings-tts-stylePrompt"/)

  selectTtsProvider(booted, 'mimo')
  const mimo = elements.get('content').innerHTML
  assert.match(mimo, /value="mimo" selected>小米 MIMO/)
  assert.match(mimo, /id="settings-tts-baseUrl"[^>]*value="https:\/\/api\.xiaomimimo\.com\/v1"/)
  assert.match(mimo, /id="settings-tts-model"[^>]*value="mimo-v2\.5-tts"/)
  assert.match(mimo, /id="settings-tts-voice"[\s\S]*?value="Chloe" selected>Chloe/)
  assert.match(mimo, /id="settings-tts-stylePrompt"/)
  const voiceSelect = mimo.match(/<select id="settings-tts-voice"[\s\S]*?<\/select>/)[0]
  assert.deepEqual(
    [...voiceSelect.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]),
    ['mimo_default', '冰糖', '茉莉', '苏打', '白桦', 'Mia', 'Chloe', 'Milo', 'Dean'],
  )

  clickDataAction(booted, { action: 'test-settings', model: 'tts' })
  await settle()
  const tested = settingsApi.requests.find(request => request.url === '/api/settings/test')
  assert.equal(tested.body.values.provider, 'mimo')
  assert.equal(tested.body.values.baseUrl, 'https://api.xiaomimimo.com/v1')
  assert.equal(tested.body.values.model, 'mimo-v2.5-tts')

  selectTtsProvider(booted, 'openai')
  assert.match(elements.get('content').innerHTML, /id="settings-tts-baseUrl"[^>]*value=""/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="settings-tts-stylePrompt"/)
  selectTtsProvider(booted, 'mimo')
  selectTtsVoice(booted, 'mimo_default')
  submitSettings(booted)
  await settle()
  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body.models.tts)), {
    provider: 'mimo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.5-tts',
    voice: 'mimo_default',
  })
})

test('ASR type select defaults to whisper, fills the deployed model name, and subtitles render as [start - end]:', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  const initial = elements.get('content').innerHTML
  assert.match(initial, /id="settings-asr-type"/)
  assert.match(initial, /<label class="field-label" for="settings-asr-type">模型类型<\/label>/)
  assert.ok(initial.indexOf('value="whisper-large-v3-turbo"') < initial.indexOf('value="MOSS-Transcribe-Diarize"'))
  assert.match(initial, /value="whisper-large-v3-turbo" selected>whisper-large-v3-turbo/)
  assert.match(initial, /value="MOSS-Transcribe-Diarize">MOSS-Transcribe-Diarize/)
  assert.match(initial, /id="settings-asr-model"[^>]*placeholder="whisper-large-v3-turbo"/)
  // The fixture model "whisper-1" is a custom deployment name, so the type change keeps it.
  selectAsrType(booted, 'MOSS-Transcribe-Diarize')
  const moss = elements.get('content').innerHTML
  assert.match(moss, /value="MOSS-Transcribe-Diarize" selected>/)
  assert.match(moss, /id="settings-asr-model"[^>]*value="whisper-1"/)
  assert.match(moss, /id="settings-asr-model"[^>]*placeholder="MOSS-Transcribe-Diarize"/)

  // An empty model is filled with the type, and a model still named after a type follows the selection.
  setSettingsInput(booted, 'asr', 'model', '')
  selectAsrType(booted, 'whisper-large-v3-turbo')
  assert.match(elements.get('content').innerHTML, /id="settings-asr-model"[^>]*value="whisper-large-v3-turbo"/)
  selectAsrType(booted, 'MOSS-Transcribe-Diarize')
  assert.match(elements.get('content').innerHTML, /id="settings-asr-model"[^>]*value="MOSS-Transcribe-Diarize"/)
  // An unknown value is ignored.
  selectAsrType(booted, 'gpt-4o-transcribe')
  assert.match(elements.get('content').innerHTML, /value="MOSS-Transcribe-Diarize" selected>/)

  clickDataAction(booted, { action: 'test-settings', model: 'asr' })
  await settle()
  const tested = settingsApi.requests.find(request => request.url === '/api/settings/test')
  assert.equal(tested.body.values.type, 'MOSS-Transcribe-Diarize')
  assert.equal(tested.body.values.model, 'MOSS-Transcribe-Diarize')

  // The fake API echoes its snapshot on save, so mirror the saved values before submitting.
  settingsApi.snapshot.models.asr.values.type = 'MOSS-Transcribe-Diarize'
  settingsApi.snapshot.models.asr.values.model = 'MOSS-Transcribe-Diarize'
  submitSettings(booted)
  await settle()
  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), {
    models: { asr: { type: 'MOSS-Transcribe-Diarize', model: 'MOSS-Transcribe-Diarize' } },
  })

  clickLanguage(booted)
  const english = elements.get('content').innerHTML
  assert.match(english, /for="settings-asr-type">Model type<\/label>/)
  assert.match(english, /selected>MOSS-Transcribe-Diarize \(with speaker labels such as \[S01\]\)/)
})

test('model settings retry loading and reset overrides directly without confirmation', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, settingsServer: { getFailures: 1 } })
  const { elements, settingsApi } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /无法加载设置/)
  clickDataAction(booted, { action: 'retry-settings' })
  await settle()
  assert.match(elements.get('content').innerHTML, /id="settings-download-title"/)

  clickDataAction(booted, { action: 'reset-settings', focus: 'settings-reset-download' })
  await settle()
  assert.equal(settingsApi.requests.some(request => request.method === 'DELETE'), true)
  assert.doesNotMatch(elements.get('content').innerHTML, /恢复默认配置？|settings-reset-confirm/)
  assert.match(elements.get('notice-area').innerHTML, /已恢复默认配置/)
})

test('translation tests include unsaved chat fallbacks and chat edits invalidate their result', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  setSettingsInput(booted, 'chat', 'model', 'unsaved-chat-model')
  setSettingsInput(booted, 'chat', 'apiKey', 'unsaved-chat-key')
  clickDataAction(booted, { action: 'test-settings', model: 'translate' })
  await settle()
  const tested = settingsApi.requests.find(request => request.url === '/api/settings/test')
  assert.equal(tested.body.model, 'translate')
  assert.equal(tested.body.values.model, '')
  assert.equal(tested.body.chatValues.model, 'unsaved-chat-model')
  assert.equal(tested.body.chatValues.apiKey, 'unsaved-chat-key')
  assert.match(elements.get('content').innerHTML, /连接测试成功/)

  setSettingsInput(booted, 'chat', 'model', 'another-chat-model')
  clickLanguage(booted)
  assert.doesNotMatch(elements.get('content').innerHTML, /Connection test succeeded/)
  assert.equal(settingsApi.requests.some(request => request.method === 'PUT'), false)
})

test('summary, chapter, mindmap, and question system prompts are edited and saved independently within the shared chat model settings', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  const html = elements.get('content').innerHTML
  assert.match(html, /for="settings-chat-systemPrompt">总结摘要系统提示词<\/label>/)
  assert.match(elements.get('content').innerHTML, /for="settings-chat-chapterSystemPrompt">章节总结系统提示词<\/label>/)
  assert.match(elements.get('content').innerHTML, /id="settings-chat-chapterSystemPrompt"[^>]*>按章节总结字幕<\/textarea>/)
  assert.match(html, /for="settings-chat-mindmapSystemPrompt">思维导图系统提示词<\/label>/)
  assert.match(html, /id="settings-chat-mindmapSystemPrompt"[^>]*>按思维导图输出 HTML<\/textarea>/)
  assert.match(html, /for="settings-chat-questionSystemPrompt">提问系统提示词<\/label>/)
  assert.match(html, /id="settings-chat-questionSystemPrompt"[^>]*>根据时间戳字幕回答问题<\/textarea>/)
  assert.match(html, /class="settings-prompt-group"[\s\S]*?总结摘要[\s\S]*?class="settings-prompt-group"[\s\S]*?章节总结[\s\S]*?class="settings-prompt-group"[\s\S]*?思维导图[\s\S]*?class="settings-prompt-group"[\s\S]*?视频\/音频提问/)
  setSettingsInput(booted, 'chat', 'systemPrompt', '生成总结摘要', true)
  setSettingsInput(booted, 'chat', 'chapterSystemPrompt', '按内容脉络生成独立章节', true)
  setSettingsInput(booted, 'chat', 'mindmapSystemPrompt', '输出层级清晰的 HTML 思维导图', true)
  setSettingsInput(booted, 'chat', 'questionSystemPrompt', '根据时间戳字幕简洁作答', true)
  submitSettings(booted)
  await settle()
  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), {
    models: {
      chat: {
        systemPrompt: '生成总结摘要',
        chapterSystemPrompt: '按内容脉络生成独立章节',
        mindmapSystemPrompt: '输出层级清晰的 HTML 思维导图',
        questionSystemPrompt: '根据时间戳字幕简洁作答',
      },
    },
  })
})

test('saving a changed model is not blocked by invalid unchanged provider defaults', async () => {
  const savedTabs = JSON.stringify({ tab: 'settings', libraryType: 'video', searchType: 'all' })
  const snapshot = {
    models: {
      chat: { values: { userPrompt: 'invalid unchanged prompt' } },
      tts: { values: { baseUrl: 'ftp://invalid-unchanged-provider' } },
    },
  }
  const booted = bootApp(null, { savedTabs, settingsServer: { snapshot } })
  const { elements, settingsApi } = booted
  await settle()
  clickSettingsSection(booted, 'models')
  setSettingsInput(booted, 'asr', 'model', 'new-asr-model')
  submitSettings(booted)
  await settle()
  const saved = settingsApi.requests.find(request => request.method === 'PUT')
  assert.ok(saved)
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), { models: { asr: { model: 'new-asr-model' } } })
  assert.match(elements.get('notice-area').innerHTML, /设置已保存/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="inline-error settings-form-error"/)
})

test('download tab badge counts only queued and running jobs', async () => {
  const job = (id, status) => ({
    id, status, title: `Media ${id}`, createdAt: `2026-01-0${id}T00:00:00.000Z`,
    progress: status === 'done' ? 100 : 0,
    phase: status === 'done' ? 'done' : 'queued',
  })
  const active = bootApp(null, { jobs: [job(1, 'running'), job(2, 'queued'), job(3, 'done'), job(4, 'error')] })
  await settle()
  const badge = active.elements.get('download-count')
  assert.equal(badge.hidden, false)
  assert.equal(badge.textContent, '2')
  assert.equal(badge.title, '2 个下载任务进行中')
  assert.match(active.elements.get('content').innerHTML, /下载任务/)

  const idle = bootApp('en', { jobs: [job(3, 'done'), job(4, 'error')] })
  await settle()
  assert.equal(idle.elements.get('download-count').hidden, true)
  assert.equal(idle.elements.get('download-count').textContent, '')
})

test('library cards badge recognized audio and video, dubbed audio, or the one being recognized', async () => {
  const video = (id, type, hasSummary) => ({
    id, type, hasSummary, title: `Item ${id}`, createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false,
  })
  const videos = [
    video('v1', 'video', false),
    video('v2', 'video', true),
    video('a1', 'audio', true),
    video('a2', 'audio', false),
    { ...video('dub-a1', 'audio', true), dubbed: true },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'audio', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos })
  await settle()
  const audioHtml = booted.elements.get('content').innerHTML
  assert.match(audioHtml, /id="library-tab-audio"[^]*?aria-selected="true"/)
  assert.equal(audioHtml.match(/class="cover-badge/g)?.length, 2, 'recognized and dubbed audio use different badges')
  assert.match(audioHtml, /cover-badge cover-badge-recognized">[^]*?已识别/)
  assert.match(audioHtml, /cover-badge cover-badge-dubbed">已配音/)
  assert.doesNotMatch(audioHtml, /未识别/)
  assert.match(audioHtml, /data-action="upload-selected"[\s\S]*?同步云端/)

  clickDataAction(booted, { action: 'library-type', libraryType: 'video' })
  const videoHtml = booted.elements.get('content').innerHTML
  assert.match(videoHtml, /id="library-tab-video"[^]*?aria-selected="true"/)
  assert.equal(videoHtml.match(/class="cover-badge/g)?.length, 1)
  assert.match(videoHtml, /cover-badge cover-badge-recognized">[^]*?已识别/)

  clickDataAction(booted, { action: 'library-type', libraryType: 'audio' })
  booted.listeners.click({ target: booted.elements.get('language-toggle') })
  const englishHtml = booted.elements.get('content').innerHTML
  assert.match(englishHtml, /cover-badge cover-badge-recognized">[^]*?Recognized/)
  assert.match(englishHtml, /cover-badge cover-badge-dubbed">Dubbed/)
  assert.match(englishHtml, /data-action="upload-selected"[\s\S]*?Sync to cloud/)
})

test('recognized videos and audio can regenerate summaries and Chinese dubbing with clock-style timestamps', async () => {
  for (const [libraryType, id] of [['video', 'v1'], ['audio', 'a1']]) {
    const videos = [
      { id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-02T00:00:00.000Z', size: 2048, hasThumbnail: false, hasSummary: true },
      { id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: true },
    ]
    const saved = {
      subtitles: [{ start: 72.06, end: 74.08, text: 'Already recognized' }],
      summary: 'Saved summary',
    }
    const summaryEvents = [
      { type: 'status', phase: 'transcribing' },
      { type: 'subtitle', start: 72.06, end: 74.08, text: 'Recognized again' },
      { type: 'status', phase: 'summarizing' },
      { type: 'summary_delta', delta: 'Regenerated summary' },
      { type: 'status', phase: 'chapters' },
      { type: 'chapter_delta', delta: '## 第一章\n独立章节总结' },
      { type: 'status', phase: 'mindmap' },
      { type: 'mindmap_delta', delta: '<div class="mind-map-root"><strong>主题</strong></div><script>alert(1)</script><ul class="mind-map-branches"><li><strong>分支</strong><ul><li>要点</li></ul></li></ul>' },
      { type: 'done', updatedAt: '2026-01-03T00:00:00.000Z' },
    ]
    const dubbed = {
      id: `dub-${id}`, type: 'audio', title: `${id}（中文配音）`, createdAt: '2026-01-03T00:00:00.000Z',
      size: 2048, hasThumbnail: false, hasSummary: true, dubbed: true,
    }
    const dubEvents = [
      { type: 'status', phase: 'transcribing' },
      { type: 'subtitle', start: 72.06, end: 74.08, text: 'Already recognized' },
      { type: 'status', phase: 'translating' },
      { type: 'translation', index: 0, text: '已重新配音' },
      { type: 'status', phase: 'synthesizing', total: 1 },
      { type: 'speech', done: 1, total: 1 },
      { type: 'status', phase: 'assembling' },
      { type: 'done', audio: dubbed, existing: false },
    ]
    const savedTabs = JSON.stringify({ tab: 'library', libraryType, searchType: 'all' })
    const booted = bootApp(null, { savedTabs, videos, playerSummary: saved, summaryEvents, dubEvents })
    await settle()
    const checkbox = new FakeInputElement()
    checkbox.dataset = { select: 'video', videoId: id }
    checkbox.checked = true
    booted.listeners.change({ target: checkbox })
    await settle()
    const selectedHtml = booted.elements.get('content').innerHTML
    assert.doesNotMatch(selectedHtml, /data-action="summarize-selected"[^>]* disabled/)
    assert.doesNotMatch(selectedHtml, /data-action="dub-selected"[^>]* disabled/)
    for (const label of ['时间戳字幕', '总结摘要', '章节总结', '思维导图']) assert.match(selectedHtml, new RegExp(label))
    assert.match(selectedHtml, new RegExp(libraryType === 'audio' ? '音频提问' : '视频提问'))
    assert.match(selectedHtml, /id="summary-section-subtitles"[^>]*aria-selected="true"/)
    assert.match(selectedHtml, /subtitle-time">\[00:01:12 - 00:01:14\]:<\/span><span>Already recognized/)
    assert.doesNotMatch(selectedHtml, /\[72\.06 - 74\.08\]/)

    const summaryPanel = mountSummaryAnalysis(booted)
    clickDataAction(booted, { action: 'summary-section', summarySection: 'summary' })
    assert.match(summaryPanel.innerHTML, /id="summary-output"/)
    assert.match(summaryPanel.innerHTML, /Saved summary/)
    assert.match(summaryPanel.innerHTML, /class="player-summary-output markdown-body" id="summary-output"><p>Saved summary<\/p>/)
    clickDataAction(booted, { action: 'summary-section', summarySection: 'chapters' })
    assert.match(summaryPanel.innerHTML, /class="player-chapters"/)
    assert.match(summaryPanel.innerHTML, /Saved summary/, 'legacy results derive chapters from the saved summary')
    clickDataAction(booted, { action: 'summary-section', summarySection: 'mindmap' })
    assert.match(summaryPanel.innerHTML, /class="mind-map-root"/)
    clickDataAction(booted, { action: 'summary-section', summarySection: 'subtitles' })
    assert.match(summaryPanel.innerHTML, /\[00:01:12 - 00:01:14\]/)

    clickDataAction(booted, { action: 'summarize-selected' })
    for (let round = 0; round < 12; round += 1) await settle()
    assert.deepEqual(booted.summaryRequests, [id])
    assert.match(booted.elements.get('content').innerHTML, /字幕、总结摘要、章节总结与思维导图已保存/)
    clickDataAction(booted, { action: 'summary-section', summarySection: 'summary' })
    assert.match(summaryPanel.innerHTML, /Regenerated summary/)
    clickDataAction(booted, { action: 'summary-section', summarySection: 'chapters' })
    assert.match(summaryPanel.innerHTML, /独立章节总结/)
    assert.doesNotMatch(summaryPanel.innerHTML, /Regenerated summary/, 'new chapters come from their own stream')
    clickDataAction(booted, { action: 'summary-section', summarySection: 'mindmap' })
    assert.match(summaryPanel.innerHTML, /class="mind-map-html"/)
    assert.match(summaryPanel.innerHTML, /class="mind-map-root"><strong>主题<\/strong>/)
    assert.match(summaryPanel.innerHTML, /class="mind-map-branches"><li><strong>分支<\/strong><ul><li>要点<\/li><\/ul><\/li><\/ul>/)
    assert.doesNotMatch(summaryPanel.innerHTML, /<script|alert\(1\)/)

    videos.push(dubbed)
    clickDataAction(booted, { action: 'dub-selected' })
    for (let round = 0; round < 16; round += 1) await settle()
    assert.deepEqual(booted.dubRequests, [{ id, refresh: true }])
    assert.match(booted.elements.get('notice-area').innerHTML, /已生成中文配音/)
  }
})

test('library player shows only the playing item with media above the analysis, defaults to subtitles, and switches tabs without rebuilding the player', async () => {
  const videos = [{
    id: 'a1', type: 'audio', title: 'Episode <One>', createdAt: '2026-01-01T00:00:00.000Z',
    size: 1024, duration: 60, hasThumbnail: true, hasSummary: true,
    url: 'https://www.youtube.com/watch?v=original-a1',
  }]
  const playerSummary = {
    subtitles: [
      { start: 0, end: 4, text: 'Opening <unsafe>' },
      { start: 4, end: 8, text: 'Second point' },
    ],
    summary: '## 核心摘要\n- 第一点\n- 第二点\n- 第三点\n- 第四点\n\n## 行动计划\n继续探索。',
    chapterSummary: '## 独立第一章\n这是单独生成的章节内容。\n\n## 独立第二章\n第二章内容。',
    mindmap: '<div class="mind-map-root"><strong>思维主题</strong></div><ul class="mind-map-branches"><li><strong>分支一</strong><ul><li>要点一</li></ul></li></ul>',
  }
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'audio', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos, playerSummary })
  const { elements, playerSummaryRequests } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /class="library-workspace"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /player-analysis-workspace/)
  assert.doesNotMatch(elements.get('content').innerHTML, /class="player-view"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="player-video"/)

  clickDataAction(booted, { action: 'play', videoId: 'a1' })
  const panel = mountPlayerAnalysis(booted)
  const workspaceHtml = elements.get('content').innerHTML
  // The detail page replaces the list and toolbar: media first, analysis modules underneath.
  assert.match(workspaceHtml, /class="player-view"/)
  assert.match(workspaceHtml, /返回库存/)
  assert.doesNotMatch(workspaceHtml, /class="library-list"/)
  assert.doesNotMatch(workspaceHtml, /data-action="summarize-selected"/)
  assert.match(workspaceHtml, /<audio[\s\S]*?id="player-video"/)
  assert.doesNotMatch(workspaceHtml, /class="audio-poster"/)
  assert.match(workspaceHtml, /原视频链接：<\/span><a href="https:\/\/www\.youtube\.com\/watch\?v=original-a1" target="_blank" rel="noopener noreferrer">https:\/\/www\.youtube\.com\/watch\?v=original-a1<\/a>/)
  assert.ok(workspaceHtml.indexOf('id="player-video"') < workspaceHtml.indexOf('player-analysis-workspace'))
  assert.match(workspaceHtml, /player-section-subtitles[\s\S]*?时间戳字幕/)
  assert.match(workspaceHtml, /id="player-section-subtitles"[^>]*aria-selected="true"/, 'timestamped subtitles are the default tab')
  assert.match(workspaceHtml, /id="player-section-summary"[^>]*aria-selected="false"/)
  await settle()
  assert.deepEqual(playerSummaryRequests, ['a1'])
  assert.match(panel.innerHTML, /data-action="seek-subtitle" data-seconds="0"/, 'the subtitle list is shown without switching tabs')
  assert.match(panel.innerHTML, /Opening &lt;unsafe&gt;/)

  booted.listeners.click({ target: elements.get('player-section-chapters') })
  assert.match(panel.innerHTML, /class="player-chapters"/)
  assert.match(panel.innerHTML, /独立第一章/)
  assert.match(panel.innerHTML, /这是单独生成的章节内容。/)
  assert.match(panel.innerHTML, /class="player-chapter-content markdown-body"><p>这是单独生成的章节内容。<\/p>/)
  assert.doesNotMatch(panel.innerHTML, /行动计划/)
  assert.equal(elements.get('content').innerHTML, workspaceHtml, 'tab switches do not replace the media element')

  booted.listeners.click({ target: elements.get('player-section-mindmap') })
  assert.match(panel.innerHTML, /class="mind-map-html"/)
  assert.match(panel.innerHTML, /class="mind-map-root"><strong>思维主题<\/strong>/)
  assert.match(panel.innerHTML, /class="mind-map-branches"><li><strong>分支一<\/strong><ul><li>要点一<\/li><\/ul><\/li><\/ul>/)
  assert.doesNotMatch(panel.innerHTML, /<details class="mind-map-branch"/)

  booted.listeners.click({ target: elements.get('player-section-subtitles') })
  assert.match(panel.innerHTML, /data-action="seek-subtitle" data-seconds="4"/)
  assert.match(panel.innerHTML, /Opening &lt;unsafe&gt;/)
  // Subtitle lines use hours, minutes, and seconds while retaining precise seek offsets.
  assert.match(panel.innerHTML, /player-subtitle-time">\[00:00:00 - 00:00:04\]:<\/span><span>Opening &lt;unsafe&gt;/)
  assert.match(panel.innerHTML, /player-subtitle-time">\[00:00:04 - 00:00:08\]:<\/span><span>Second point/)
  const media = new FakeMediaElement('player-video')
  media.currentTime = 0
  let playCalls = 0
  media.play = () => { playCalls += 1 }
  elements.set(media.id, media)
  clickDataAction(booted, { action: 'seek-subtitle', seconds: '4' })
  assert.equal(media.currentTime, 4)
  assert.equal(playCalls, 1)

  booted.listeners.keydown({ target: elements.get('player-section-subtitles'), key: 'ArrowRight', preventDefault() {} })
  assert.match(panel.innerHTML, /id="player-summary-output"/)
  assert.match(panel.innerHTML, /<h2>核心摘要<\/h2>/)
  assert.match(panel.innerHTML, /<ul><li>第一点<\/li><li>第二点<\/li>/)
  assert.equal(elements.get('player-section-summary').attributes['aria-selected'], 'true')
  clickDataAction(booted, { action: 'back' })
  const closedHtml = elements.get('content').innerHTML
  assert.doesNotMatch(closedHtml, /id="player-video"/)
  assert.doesNotMatch(closedHtml, /player-analysis-workspace/)
  assert.doesNotMatch(closedHtml, /class="player-view"/)
  assert.match(closedHtml, /library-list[\s\S]*?Episode &lt;One&gt;/, 'closing the player brings the list back')
  assert.match(closedHtml, /data-action="summarize-selected"/)
})

test('library and search player summary failures refresh status and re-enable generation without rebuilding the media', async () => {
  for (const tab of ['library', 'search']) {
    const videos = [{
      id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z',
      size: 1024, hasThumbnail: false, hasSummary: false,
    }]
    const summaryEvents = [
      { type: 'status', phase: 'transcribing' },
      { type: 'subtitle', start: 0, end: 1, text: 'Subtitle' },
      { type: 'status', phase: 'summarizing' },
      { type: 'summary_delta', delta: 'Partial summary' },
      { type: 'error', error: { code: 'chat_failed', detail: null } },
    ]
    const savedTabs = JSON.stringify({ tab, libraryType: 'audio', searchType: 'all' })
    const booted = bootApp(null, { savedTabs, videos, summaryEvents })
    const { elements } = booted
    await settle()
    clickDataAction(booted, { action: 'play', videoId: 'a1' })
    const panel = mountPlayerAnalysis(booted)
    elements.set('player-video', new FakeMediaElement('player-video'))
    clickDataAction(booted, { action: 'summarize-current' })
    const afterStart = elements.get('content').innerHTML
    assert.doesNotMatch(afterStart, /class="summary-panel"/, 'the detail page must not render a second summary area')
    assert.equal((afterStart.match(/class="player-analysis-workspace"/g) || []).length, 1)
    assert.match(afterStart, /class="summary-status player-summary-status"/)
    for (let round = 0; round < 10; round += 1) await settle()
    assert.deepEqual(booted.summaryRequests, ['a1'])
    assert.match(panel.innerHTML, /内容总结失败/)
    assert.doesNotMatch(panel.innerHTML, /spinner/)
    assert.match(panel.innerHTML, /data-action="summarize-current"[^>]*>/)
    assert.doesNotMatch(panel.innerHTML, /data-action="summarize-current"[^>]*disabled/)
  }
})

test('video and audio question tabs stream answers from timestamped subtitles and keep multi-turn history', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-02T00:00:00.000Z', size: 2048, hasThumbnail: false, hasSummary: true },
    { id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: true },
  ]
  const playerSummary = {
    subtitles: [{ start: 0, end: 2, text: '第一句字幕' }],
    summary: '## 总结\n内容摘要。',
    chapterSummary: '## 第一章\n章节内容。',
    mindmap: '<div class="mind-map-root"><strong>主题</strong></div>',
  }
  const questionEvents = [
    { type: 'question_delta', delta: '根据字幕，' },
    { type: 'question_delta', delta: '答案是 **42**。' },
    { type: 'done' },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'audio', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos, playerSummary, questionEvents })
  const { elements, questionRequests } = booted
  await settle()
  clickDataAction(booted, { action: 'play', videoId: 'a1' })
  const panel = mountPlayerAnalysis(booted)
  await settle()
  assert.match(elements.get('content').innerHTML, /id="player-section-question"/)
  assert.match(elements.get('content').innerHTML, /音频提问/)
  booted.listeners.click({ target: elements.get('player-section-question') })
  assert.match(panel.innerHTML, /class="question-panel"/)
  assert.match(panel.innerHTML, /id="player-question-form"/)

  const messages = new FakeElement('player-question-messages')
  const error = new FakeElement('player-question-error')
  const button = new FakeElement('player-question-submit')
  const input = new FakeInputElement('player-question-input')
  input.dataset = { questionId: 'a1' }
  for (const element of [messages, error, button, input]) elements.set(element.id, element)

  input.value = '这期讲了什么？'
  booted.listeners.input({ target: input, isComposing: false })
  const form = new FakeFormElement('player-question-form')
  form.dataset = { questionId: 'a1' }
  booted.listeners.submit({ target: form, preventDefault() {} })
  for (let round = 0; round < 8; round += 1) await settle()
  assert.equal(questionRequests.length, 1)
  assert.equal(questionRequests[0].id, 'a1')
  assert.equal(questionRequests[0].body.question, '这期讲了什么？')
  assert.deepEqual(questionRequests[0].body.history, [])
  assert.match(messages.innerHTML, /根据字幕/)
  assert.match(messages.innerHTML, /<strong>42<\/strong>/)
  assert.equal(button.disabled, false)
  assert.equal(error.hidden, true)

  input.value = '还有呢？'
  booted.listeners.input({ target: input, isComposing: false })
  booted.listeners.submit({ target: form, preventDefault() {} })
  for (let round = 0; round < 8; round += 1) await settle()
  assert.equal(questionRequests.length, 2)
  assert.deepEqual(questionRequests[1].body.history, [{
    question: '这期讲了什么？',
    answer: '根据字幕，答案是 **42**。',
  }])

  // Switching away from the tab keeps the conversation in page memory.
  booted.listeners.click({ target: elements.get('player-section-summary') })
  booted.listeners.click({ target: elements.get('player-section-question') })
  assert.match(panel.innerHTML, /这期讲了什么？/)
  assert.match(panel.innerHTML, /根据字幕，答案是 <strong>42<\/strong>。/)

  clickDataAction(booted, { action: 'back' })
  clickDataAction(booted, { action: 'library-type', libraryType: 'video' })
  clickDataAction(booted, { action: 'play', videoId: 'v1' })
  mountPlayerAnalysis(booted)
  await settle()
  assert.match(elements.get('content').innerHTML, /视频提问/)

  // A refreshed page starts without the previous conversation and never stores it in localStorage.
  const refreshed = bootApp(null, { savedTabs, videos, playerSummary, questionEvents })
  await settle()
  clickDataAction(refreshed, { action: 'play', videoId: 'a1' })
  const refreshedPanel = mountPlayerAnalysis(refreshed)
  await settle()
  refreshed.listeners.click({ target: refreshed.elements.get('player-section-question') })
  assert.match(refreshedPanel.innerHTML, /根据时间戳字幕提问/)
  assert.doesNotMatch(refreshedPanel.innerHTML, /这期讲了什么？/)
  assert.equal(refreshed.writes.some(([key]) => /question|answer/i.test(key)), false)
  assert.equal(refreshed.questionRequests.length, 0)
})

test('subtitle auto-scroll moves the subtitle container to reveal the active line', () => {
  const functionSource = /function scrollPlayerSubtitle\(container, line\) \{[\s\S]*?\n  \}/.exec(appSource)[0]
  const scrollPlayerSubtitle = new Function('window', `${functionSource}; return scrollPlayerSubtitle`)({
    matchMedia: () => ({ matches: false }),
  })
  const calls = []
  const container = {
    scrollTop: 40,
    clientHeight: 200,
    getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
    scrollTo(options) { calls.push(options); this.scrollTop = options.top },
  }
  const activeLine = {
    getBoundingClientRect: () => ({ top: 520, bottom: 560, height: 40 }),
  }
  scrollPlayerSubtitle(container, activeLine)
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ top: 380, behavior: 'smooth' }])
  assert.equal(container.scrollTop, 380)

  const visibleLine = { getBoundingClientRect: () => ({ top: 200, bottom: 240, height: 40 }) }
  scrollPlayerSubtitle(container, visibleLine)
  assert.equal(calls.length, 1, 'an already visible subtitle does not jump unnecessarily')
})

test('video and audio lists reveal all detail tabs only after selection, including the search detail page', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-02T00:00:00.000Z', size: 2048, hasThumbnail: false, hasSummary: true },
    { id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: true },
  ]
  const playerSummary = {
    subtitles: [{ start: 0, end: 2, text: 'Subtitle' }],
    summary: '## 总结\n内容摘要。',
  }
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos, playerSummary })
  const { elements, playerSummaryRequests } = booted
  await settle()
  assert.match(elements.get('content').innerHTML, /library-list[\s\S]*?Video one/)
  assert.doesNotMatch(elements.get('content').innerHTML, /player-analysis-workspace/)

  clickDataAction(booted, { action: 'play', videoId: 'v1' })
  const videoPanel = mountPlayerAnalysis(booted)
  await settle()
  const videoHtml = elements.get('content').innerHTML
  assert.match(videoHtml, /<video[\s\S]*?id="player-video"/)
  for (const label of ['时间戳字幕', '总结摘要', '章节总结', '思维导图']) assert.match(videoHtml, new RegExp(label))
  assert.match(videoHtml, /class="player-view"/)
  assert.doesNotMatch(videoHtml, /class="library-list"/)
  assert.match(videoHtml, /id="player-section-subtitles"[^>]*aria-selected="true"/)
  booted.listeners.click({ target: elements.get('player-section-chapters') })
  assert.match(videoPanel.innerHTML, /class="player-chapters"/)
  assert.match(videoPanel.innerHTML, /内容摘要。/, 'legacy summaries still derive chapters when no independent result exists')

  clickDataAction(booted, { action: 'back' })
  assert.doesNotMatch(elements.get('content').innerHTML, /player-analysis-workspace/)
  assert.match(elements.get('content').innerHTML, /library-list[\s\S]*?Video one/)
  clickDataAction(booted, { action: 'library-type', libraryType: 'audio' })
  assert.match(elements.get('content').innerHTML, /library-list[\s\S]*?Audio one/)
  assert.doesNotMatch(elements.get('content').innerHTML, /player-analysis-workspace/)
  clickDataAction(booted, { action: 'play', videoId: 'a1' })
  mountPlayerAnalysis(booted)
  await settle()
  const audioHtml = elements.get('content').innerHTML
  assert.match(audioHtml, /<audio[\s\S]*?id="player-video"/)
  for (const label of ['时间戳字幕', '总结摘要', '章节总结', '思维导图']) assert.match(audioHtml, new RegExp(label))
  assert.doesNotMatch(audioHtml, /class="library-list"/)

  clickMainTab(booted, 'search')
  clickDataAction(booted, { action: 'play', videoId: 'v1' })
  mountPlayerAnalysis(booted)
  await settle()
  const detailHtml = elements.get('content').innerHTML
  assert.match(detailHtml, /class="player-view"/)
  assert.match(detailHtml, /返回搜索结果/)
  for (const label of ['时间戳字幕', '总结摘要', '章节总结', '思维导图']) assert.match(detailHtml, new RegExp(label))
  assert.deepEqual(playerSummaryRequests, ['v1', 'a1', 'v1'])
})

test('library dubbing button streams dubbing progress and then lists the dubbed audio', async () => {
  const videos = [{
    id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: false,
  }]
  const dubbed = { id: 'dub-a1', type: 'audio', title: 'Audio one（中文配音）', createdAt: '2026-01-02T00:00:00.000Z', size: 2048, hasThumbnail: false, hasSummary: true, dubbed: true }
  const dubEvents = [
    { type: 'status', phase: 'transcribing' },
    { type: 'subtitle', start: 0, end: 1, text: 'Hello.' },
    { type: 'status', phase: 'translating' },
    { type: 'translation', index: 0, text: '你好。' },
    { type: 'status', phase: 'synthesizing', total: 1 },
    { type: 'speech', done: 1, total: 1 },
    { type: 'status', phase: 'assembling' },
    { type: 'done', audio: dubbed, existing: false },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'audio', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos, dubEvents })
  await settle()
  const html = booted.elements.get('content').innerHTML
  assert.match(html, /data-action="summarize-selected"[^>]*>内容总结</)
  assert.match(html, /data-action="dub-selected"[^]*?>中文配音<\/button>/)
  assert.match(html, /data-action="dub-selected"[^>]* disabled/, 'dubbing needs exactly one selected item')

  const checkbox = new FakeInputElement()
  checkbox.dataset = { select: 'video', videoId: 'a1' }
  checkbox.checked = true
  booted.listeners.change({ target: checkbox })
  assert.doesNotMatch(booted.elements.get('content').innerHTML, /data-action="dub-selected"[^>]* disabled/)

  // The server lists the dubbed audio once the stream reports completion.
  videos.push(dubbed)
  clickDataAction(booted, { action: 'dub-selected' })
  await settle()
  const runningHtml = booted.elements.get('content').innerHTML
  assert.match(runningHtml, /class="summary-panel dub-panel"/)
  assert.match(runningHtml, /正在识别带时间戳的字幕/)
  assert.match(runningHtml, /data-action="dub-selected"[^>]* disabled[^>]*>配音中…</)
  assert.match(runningHtml, /data-action="summarize-selected"[^>]* disabled/, 'summary waits while dubbing')

  await settle()
  await settle()
  let doneHtml = booted.elements.get('content').innerHTML
  for (let round = 0; round < 20 && /dub-panel/.test(doneHtml); round += 1) {
    await settle()
    doneHtml = booted.elements.get('content').innerHTML
  }
  assert.doesNotMatch(doneHtml, /dub-panel/)
  assert.match(doneHtml, /Audio one（中文配音）/)
  assert.match(doneHtml, /cover-badge cover-badge-dubbed">已配音/)
  assert.match(booted.elements.get('notice-area').innerHTML, /已生成中文配音：MP3 · Audio one（中文配音）/)
})

test('player steps through the list, follows the queue mode on end, and persists the mode separately from tab preferences', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'First', createdAt: '2026-03-01T00:00:00.000Z', size: 1, hasSummary: false },
    { id: 'v2', type: 'video', title: 'Second', createdAt: '2026-02-01T00:00:00.000Z', size: 1, hasSummary: false },
    { id: 'v3', type: 'video', title: 'Third', createdAt: '2026-01-01T00:00:00.000Z', size: 1, hasSummary: false },
    { id: 'a1', type: 'audio', title: 'Audio one', createdAt: '2026-01-01T00:00:00.000Z', size: 1, hasSummary: false },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos })
  const { elements } = booted
  await settle()
  clickDataAction(booted, { action: 'play', videoId: 'v2' })
  const controls = mountPlaybackControls(booted)
  let html = elements.get('content').innerHTML
  assert.match(html, /id="playback-controls">\s*<div class="playback-controls" role="group" aria-label="播放控制"/)
  assert.match(html, /id="playback-position" aria-label="播放列表位置：第 2 项，共 3 项">2 \/ 3</)
  assert.match(html, /<option value="off" selected>关闭<\/option>/)
  assert.doesNotMatch(html, /data-step="-1"[^>]* disabled>/)
  assert.doesNotMatch(html, /data-step="1"[^>]* disabled>/)

  const media = new FakeMediaElement('player-video')
  elements.set('player-video', media)
  // Queue mode off: the end of an item leaves the player where it is.
  booted.listeners.ended({ target: media })
  assert.equal(elements.get('content').innerHTML, html)

  changePlaybackOption(booted, 'mode', 'sequential')
  assert.deepEqual(lastSavedPlayback(booted), { queueMode: 'sequential', stopMinutes: 30 })
  assert.equal(booted.writes.filter(([key]) => key === 'ytb-viewer-tabs').length, 0, 'playback preferences never touch tab storage')
  assert.match(controls.innerHTML, /<option value="sequential" selected>/)
  booted.listeners.ended({ target: media })
  html = elements.get('content').innerHTML
  assert.match(html, /class="player-title">Third</)
  assert.match(html, /aria-label="播放列表位置：第 3 项，共 3 项">3 \/ 3</)
  assert.doesNotMatch(html, /data-step="-1"[^>]* disabled>/)
  assert.match(html, /data-step="1"[^>]* disabled>/)
  // Sequential play stops at the end of the list.
  booted.listeners.ended({ target: media })
  assert.equal(elements.get('content').innerHTML, html)

  changePlaybackOption(booted, 'mode', 'loop')
  booted.listeners.ended({ target: media })
  html = elements.get('content').innerHTML
  assert.match(html, /class="player-title">First</)
  assert.match(html, /id="playback-position"[^>]*>1 \/ 3</)

  changePlaybackOption(booted, 'mode', 'repeat')
  let plays = 0
  media.play = () => { plays += 1 }
  media.currentTime = 40
  booted.listeners.ended({ target: media })
  assert.equal(media.currentTime, 0)
  assert.equal(plays, 1)
  assert.equal(elements.get('content').innerHTML, html, 'repeat restarts the same media element')

  // Manual steps follow the list regardless of the mode and never wrap.
  clickDataAction(booted, { action: 'playback-step', step: '1' })
  assert.match(elements.get('content').innerHTML, /class="player-title">Second</)
  clickDataAction(booted, { action: 'playback-step', step: '-1' })
  assert.match(elements.get('content').innerHTML, /class="player-title">First</)
  clickDataAction(booted, { action: 'playback-step', step: '-1' })
  assert.match(elements.get('content').innerHTML, /class="player-title">First</)

  // From search without results there is no queue at all.
  clickMainTab(booted, 'search')
  clickDataAction(booted, { action: 'play', videoId: 'v2' })
  html = elements.get('content').innerHTML
  assert.match(html, /返回搜索结果/)
  assert.doesNotMatch(html, /id="playback-position"/)
  assert.match(html, /data-step="-1"[^>]* disabled>/)
  assert.match(html, /data-step="1"[^>]* disabled>/)

  // Saved preferences restore on the next visit; malformed or invalid values fall back to defaults.
  const restored = bootApp(null, { savedTabs, videos, savedPlayback: JSON.stringify({ queueMode: 'loop', stopMinutes: 45 }) })
  await settle()
  clickDataAction(restored, { action: 'play', videoId: 'v1' })
  let restoredHtml = restored.elements.get('content').innerHTML
  assert.match(restoredHtml, /<option value="loop" selected>/)
  assert.match(restoredHtml, /id="playback-stop"[^>]*value="45"/)
  assert.doesNotMatch(restoredHtml, /id="playback-stop-toggle"[^>]* checked/, 'saved minutes never start a timer by themselves')
  for (const savedPlayback of ['{not json', JSON.stringify({ queueMode: 'shuffle', stopMinutes: 'x' })]) {
    const fallback = bootApp(null, { savedTabs, videos, savedPlayback })
    await settle()
    clickDataAction(fallback, { action: 'play', videoId: 'v1' })
    restoredHtml = fallback.elements.get('content').innerHTML
    assert.match(restoredHtml, /<option value="off" selected>/)
    assert.match(restoredHtml, /id="playback-stop"[^>]*value="30"/)
  }
  const outOfRange = bootApp(null, { savedTabs, videos, savedPlayback: JSON.stringify({ queueMode: 'loop', stopMinutes: 5000 }) })
  await settle()
  clickDataAction(outOfRange, { action: 'play', videoId: 'v1' })
  assert.match(outOfRange.elements.get('content').innerHTML, /<option value="loop" selected>/)
  assert.match(outOfRange.elements.get('content').innerHTML, /id="playback-stop"[^>]*value="30"/, 'minutes above a day fall back to the default')
})

test('sleep timer runs only while its box is ticked, for any number of minutes', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'First', createdAt: '2026-03-01T00:00:00.000Z', size: 1, hasSummary: false },
    { id: 'v2', type: 'video', title: 'Second', createdAt: '2026-02-01T00:00:00.000Z', size: 1, hasSummary: false },
    { id: 'v3', type: 'video', title: 'Third', createdAt: '2026-01-01T00:00:00.000Z', size: 1, hasSummary: false },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'video', searchType: 'all' })
  const booted = bootApp(null, { savedTabs, videos, savedPlayback: JSON.stringify({ queueMode: 'sequential' }) })
  const { elements } = booted
  const clock = mockDate(booted, new Date(2026, 0, 1, 10, 0, 0))
  await settle()
  clickDataAction(booted, { action: 'play', videoId: 'v2' })
  const controls = mountPlaybackControls(booted)
  const stopStatus = new FakeElement('playback-stop-status')
  elements.set(stopStatus.id, stopStatus)
  const media = new FakeMediaElement('player-video')
  let pauses = 0
  media.pause = () => { pauses += 1 }
  elements.set('player-video', media)
  // Unticked by default: the field holds the saved minutes and nothing counts down.
  assert.doesNotMatch(elements.get('content').innerHTML, /id="playback-stop-toggle"[^>]* checked/)
  assert.match(elements.get('content').innerHTML, /id="playback-stop"[^>]*min="1"[^>]*max="1440"[^>]*value="30"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="playback-stop-status"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /playback-schedule|playback-start|data-playback-option="stopAfter"/, 'scheduled start and the item box are gone')

  // Minutes can be prepared without starting anything.
  setStopMinutes(booted, '7')
  assert.match(controls.innerHTML, /id="playback-stop"[^>]*value="7"/)
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-status"/)
  assert.deepEqual(lastSavedPlayback(booted), { queueMode: 'sequential', stopMinutes: 7 })

  // Ticking the box starts the timer for the shown minutes.
  setStopToggle(booted, true)
  assert.match(controls.innerHTML, /id="playback-stop-toggle"[^>]* checked/)
  assert.match(controls.innerHTML, /id="playback-stop-status">还剩 7:00</)
  clock.advance(1000)
  booted.listeners.timeupdate({ target: media })
  assert.equal(stopStatus.textContent, '还剩 6:59')
  assert.equal(pauses, 0)
  clock.advance(6 * 60_000 + 59_000)
  booted.listeners.timeupdate({ target: media })
  assert.equal(pauses, 1)
  assert.equal(elements.get('live-status').textContent, '定时停止：已暂停播放。')
  // The finished timer clears the box but keeps the minutes.
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-toggle"[^>]* checked/)
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-status"/)
  assert.match(controls.innerHTML, /id="playback-stop"[^>]*value="7"/)
  // An expired timer does not fire twice.
  clock.advance(60_000)
  booted.listeners.timeupdate({ target: media })
  assert.equal(pauses, 1)

  // Ticking again restarts; new minutes re-arm a running timer.
  setStopToggle(booted, true)
  assert.match(controls.innerHTML, /id="playback-stop-status">还剩 7:00</)
  setStopMinutes(booted, '90')
  assert.match(controls.innerHTML, /id="playback-stop-status">还剩 1:30:00</)
  assert.deepEqual(lastSavedPlayback(booted), { queueMode: 'sequential', stopMinutes: 90 })
  // Fractions floor, huge values clamp to one day, junk snaps back to the last valid minutes without touching the timer.
  setStopMinutes(booted, '2.9')
  assert.match(controls.innerHTML, /id="playback-stop"[^>]*value="2"/)
  setStopMinutes(booted, '99999')
  assert.match(controls.innerHTML, /id="playback-stop"[^>]*value="1440"/)
  assert.match(controls.innerHTML, /id="playback-stop-status">还剩 24:00:00</)
  for (const junk of ['abc', '-5', '0', '']) {
    setStopMinutes(booted, junk)
    assert.match(controls.innerHTML, /id="playback-stop"[^>]*value="1440"/, junk)
    assert.match(controls.innerHTML, /id="playback-stop-toggle"[^>]* checked/, junk)
    assert.match(controls.innerHTML, /id="playback-stop-status">还剩 24:00:00</, junk)
  }

  // Unticking cancels the timer.
  setStopToggle(booted, false)
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-toggle"[^>]* checked/)
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-status"/)
  clock.advance(60_000)
  booted.listeners.timeupdate({ target: media })
  assert.equal(pauses, 1)

  // The deadline pauses mid-item and leaves the player where it is.
  setStopMinutes(booted, '15')
  setStopToggle(booted, true)
  clock.advance(15 * 60_000)
  booted.listeners.timeupdate({ target: media })
  assert.equal(pauses, 2)
  assert.equal(elements.get('live-status').textContent, '定时停止：已暂停播放。')
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-toggle"[^>]* checked/, 'the timer box clears once the deadline passes')
  assert.doesNotMatch(controls.innerHTML, /id="playback-stop-status"/)
  assert.match(elements.get('content').innerHTML, /class="player-title">Second</)

  // Leaving the player stops the timer but keeps the minutes for next time.
  setStopToggle(booted, true)
  assert.match(controls.innerHTML, /id="playback-stop-status">还剩 15:00</)
  clickDataAction(booted, { action: 'back' })
  clickDataAction(booted, { action: 'play', videoId: 'v1' })
  assert.match(elements.get('content').innerHTML, /id="playback-stop"[^>]*value="15"/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="playback-stop-toggle"[^>]* checked/)
  assert.doesNotMatch(elements.get('content').innerHTML, /id="playback-stop-status"/)
})

test('library cloud sync reports synced subtitles and summaries alongside uploaded and skipped items', async () => {
  const videos = [
    { id: 'v1', type: 'video', title: 'Video one', createdAt: '2026-01-03T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: true },
    { id: 'v2', type: 'video', title: 'Video two', createdAt: '2026-01-02T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: true },
    { id: 'v3', type: 'video', title: 'Video three', createdAt: '2026-01-01T00:00:00.000Z', size: 1024, hasThumbnail: false, hasSummary: false },
  ]
  const savedTabs = JSON.stringify({ tab: 'library', libraryType: 'video', searchType: 'all' })
  const uploadResults = [
    { existing: false, recognitionUpdated: true },
    { existing: true, recognitionUpdated: true },
    { existing: true, recognitionUpdated: false },
  ]
  const booted = bootApp(null, { savedTabs, videos, uploadResults })
  await settle()
  for (const id of ['v1', 'v2', 'v3']) {
    const checkbox = new FakeInputElement()
    checkbox.dataset = { select: 'video', videoId: id }
    checkbox.checked = true
    booted.listeners.change({ target: checkbox })
  }
  clickDataAction(booted, { action: 'upload-selected' })
  await settle()
  assert.deepEqual(booted.uploadRequests, [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }])
  assert.match(booted.elements.get('notice-area').innerHTML, /已上传媒体 1 项，补传字幕与摘要 1 项，跳过已有 1 项。/)

  clickLanguage(booted)
  await settle()
  assert.match(booted.elements.get('notice-area').innerHTML, /Uploaded 1 media items, backfilled 1 subtitle\/summary results, and skipped 1 existing items\./)

  const plainBoot = bootApp(null, {
    savedTabs, videos,
    uploadResults: [{ existing: false, recognitionUpdated: false }],
  })
  await settle()
  const checkbox = new FakeInputElement()
  checkbox.dataset = { select: 'video', videoId: 'v1' }
  checkbox.checked = true
  plainBoot.listeners.change({ target: checkbox })
  clickDataAction(plainBoot, { action: 'upload-selected' })
  await settle()
  assert.match(plainBoot.elements.get('notice-area').innerHTML, /已上传 1 项，跳过已有 0 项。/)
})
