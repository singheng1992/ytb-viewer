(() => {
  'use strict'

  // GitHub Pages activates automatically. Use ?demo=1 for a custom domain or a
  // local preview served by the normal Node server. Production is untouched.
  const location = globalThis.location
  const enabled = globalThis.__YTB_VIEWER_DEMO__ === true
    || location?.protocol === 'file:'
    || location?.hostname === 'github.io'
    || location?.hostname?.endsWith('.github.io')
    || new URLSearchParams(location?.search || '').get('demo') === '1'
  if (!enabled) return

  const summaries = {
    'audio-demo-1': {
      subtitles: [
        { start: 0, end: 12, text: 'DeepSeek 可以与本地语音识别服务组合使用。' },
        { start: 12, end: 25, text: '字幕识别完成后，对话模型会整理重点并生成内容总结。' },
        { start: 25, end: 38, text: '保存结果后，搜索页也能检索标题、字幕和总结。' },
      ],
      summary: '本期演示本地语音识别与内容总结流程：先识别音频字幕，再整理核心要点，最后通过统一搜索查找标题、字幕和总结。',
      updatedAt: '2026-12-24T12:00:00.000Z',
    },
    'dub-audio-demo-1': {
      subtitles: [
        { start: 0, end: 12, text: '这是一段中文配音演示，字幕会与音频时间轴对应。' },
        { start: 12, end: 24, text: '静态页面仅展示界面效果，不会执行真实的语音合成。' },
      ],
      summary: '',
      updatedAt: '2026-12-25T09:00:00.000Z',
    },
  }

  const videos = [
    {
      id: 'dub-audio-demo-1', type: 'audio', title: 'AI 播客：本地语音识别（中文配音）',
      channel: '技术演示频道', duration: 186, size: 2980000, mime: 'audio/mpeg',
      url: 'https://www.youtube.com/@DeepSeek', createdAt: '2026-12-25T09:00:00.000Z',
      hasThumbnail: true, hasSummary: true, dubbed: true,
    },
    {
      id: 'demo-video-2', type: 'video', title: 'B 站开源项目实践',
      channel: '开源演示频道', duration: 642, size: 68500000, mime: 'video/mp4',
      url: 'https://www.bilibili.com/', createdAt: '2026-12-24T10:00:00.000Z',
      hasThumbnail: true, hasSummary: false, dubbed: false,
    },
    {
      id: 'audio-demo-1', type: 'audio', title: 'AI 播客：DeepSeek 与内容总结',
      channel: '技术演示频道', duration: 218, size: 3520000, mime: 'audio/mpeg',
      url: 'https://www.youtube.com/@DeepSeek', createdAt: '2026-12-23T10:00:00.000Z',
      hasThumbnail: true, hasSummary: true, dubbed: false,
    },
    {
      id: 'demo-video-1', type: 'video', title: 'DeepSeek 本地部署入门',
      channel: '技术演示频道', duration: 754, size: 126800000, mime: 'video/mp4',
      url: 'https://www.youtube.com/@DeepSeek', createdAt: '2026-12-22T10:00:00.000Z',
      hasThumbnail: true, hasSummary: false, dubbed: false,
    },
  ]

  const channels = [
    {
      key: 'youtube:handle:deepseek', name: 'DeepSeek', url: 'https://www.youtube.com/@DeepSeek',
      platform: 'youtube', createdAt: 1798150000000,
    },
    {
      key: 'bilibili:space:123456', name: 'B 站开源演示', url: 'https://space.bilibili.com/123456',
      platform: 'bilibili', createdAt: 1798140000000,
    },
  ]

  const settings = {
    download: { autoSync: false, overridden: false, cloudConfigured: false },
    models: {
      asr: {
        values: { type: 'whisper-large-v3-turbo', baseUrl: 'https://asr.example/v1', apiKey: '', model: 'whisper-large-v3-turbo', responseFormat: '', prompt: '' },
        apiKeySet: false, apiKeyStored: false, overridden: [],
      },
      chat: {
        values: {
          baseUrl: 'https://chat.example/v1', apiKey: '', model: 'gpt-4o-mini',
          systemPrompt: '你是视频内容总结助手。', userPrompt: '视频标题：{{title}}\n\n字幕内容：{{transcript}}',
        },
        apiKeySet: false, apiKeyStored: false, overridden: [],
      },
      translate: {
        values: { baseUrl: '', apiKey: '', model: '', systemPrompt: '保留编号并逐行翻译为简体中文。' },
        apiKeySet: false, apiKeyStored: false, overridden: [],
      },
      tts: {
        values: {
          provider: 'mimo', baseUrl: 'https://api.xiaomimimo.com/v1', apiKey: '',
          model: 'mimo-v2.5-tts', voice: 'Chloe', stylePrompt: '自然、清晰、稳定地朗读。',
        },
        apiKeySet: false, apiKeyStored: false, overridden: [],
      },
    },
  }

  function escapeXml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
    })[character])
  }

  function thumbnailUrl(id) {
    const video = videos.find(candidate => candidate.id === id)
    if (!video) return ''
    const palettes = {
      'demo-video-1': ['#172554', '#2563eb'],
      'demo-video-2': ['#581c87', '#c026d3'],
      'audio-demo-1': ['#064e3b', '#059669'],
      'dub-audio-demo-1': ['#7c2d12', '#ea580c'],
    }
    const [from, to] = palettes[id] || ['#1e293b', '#475569']
    const label = video.type === 'audio' ? 'AUDIO DEMO' : 'VIDEO DEMO'
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
      <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
      <rect width="1280" height="720" fill="url(#bg)"/>
      <circle cx="1080" cy="110" r="230" fill="#fff" opacity=".08"/>
      <circle cx="140" cy="680" r="300" fill="#fff" opacity=".06"/>
      <rect x="70" y="70" width="84" height="84" rx="24" fill="#fff" opacity=".18"/>
      <path d="M101 91v42l35-21z" fill="#fff"/>
      <text x="70" y="510" fill="#fff" font-family="system-ui,sans-serif" font-size="48" font-weight="700">${escapeXml(video.title)}</text>
      <text x="70" y="580" fill="#fff" opacity=".82" font-family="system-ui,sans-serif" font-size="28">${label}</text>
    </svg>`
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`
  }

  const channelFeeds = {
    'youtube:handle:deepseek': [
      { id: 'demo-feed-1', title: 'DeepSeek 本地部署入门', url: 'https://www.youtube.com/@DeepSeek', duration: 754, views: 12800, publishedAt: '2026-12-22T10:00:00.000Z', thumbnail: thumbnailUrl('demo-video-1'), libraryId: 'demo-video-1' },
      { id: 'demo-feed-2', title: '本地语音识别与内容总结', url: 'https://www.youtube.com/@DeepSeek', duration: 518, views: 8600, publishedAt: '2026-12-20T10:00:00.000Z', thumbnail: thumbnailUrl('audio-demo-1'), libraryId: null },
      { id: 'demo-feed-3', title: '打造个人影音知识库', url: 'https://www.youtube.com/@DeepSeek', duration: 906, views: 15300, publishedAt: '2026-12-18T10:00:00.000Z', thumbnail: thumbnailUrl('demo-video-1'), libraryId: null },
    ],
    'bilibili:space:123456': [
      { id: 'demo-feed-4', title: 'B 站开源项目实践', url: 'https://www.bilibili.com/', duration: 642, views: 23600, publishedAt: '2026-12-24T10:00:00.000Z', thumbnail: thumbnailUrl('demo-video-2'), libraryId: 'demo-video-2' },
      { id: 'demo-feed-5', title: '开源工具如何提升学习效率', url: 'https://www.bilibili.com/', duration: 488, views: 9700, publishedAt: '2026-12-19T10:00:00.000Z', thumbnail: thumbnailUrl('demo-video-2'), libraryId: null },
    ],
  }

  function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
  }

  function findRanges(text, terms) {
    const lower = text.toLocaleLowerCase()
    const found = []
    for (const term of terms) {
      let offset = 0
      while (offset < lower.length && found.length < 24) {
        const start = lower.indexOf(term, offset)
        if (start < 0) break
        found.push([start, start + term.length])
        offset = start + term.length
      }
    }
    return found.sort((left, right) => left[0] - right[0])
  }

  function search(url) {
    const terms = (url.searchParams.get('q') || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const type = url.searchParams.get('type') || 'all'
    const results = []
    for (const video of videos) {
      if (type !== 'all' && video.type !== type) continue
      const saved = summaries[video.id]
      const fields = [
        { field: 'title', text: video.title },
        { field: 'subtitle', text: saved?.subtitles.map(segment => segment.text).join('\n') || '' },
        { field: 'summary', text: saved?.summary || '' },
      ]
      if (!terms.every(term => fields.some(field => field.text.toLocaleLowerCase().includes(term)))) continue
      const counts = {}
      const matches = []
      for (const field of fields) {
        const ranges = findRanges(field.text, terms)
        counts[field.field] = ranges.length
        if (ranges.length === 0) continue
        let text = field.text
        let start = null
        let end = null
        if (field.field === 'subtitle') {
          const segment = saved.subtitles.find(candidate => terms.some(term => candidate.text.toLocaleLowerCase().includes(term)))
          if (segment) {
            text = segment.text
            start = segment.start
            end = segment.end
          }
        }
        matches.push({
          field: field.field, text, ranges: findRanges(text, terms),
          occurrences: ranges.length, start, end,
        })
      }
      results.push({ ...video, counts, matches })
    }
    results.sort((left, right) => (right.counts.title > 0 ? 1 : 0) - (left.counts.title > 0 ? 1 : 0))
    return json({ query: terms.join(' '), total: results.length, truncated: false, results })
  }

  function route(url, method) {
    const path = url.pathname
    if (method !== 'GET') {
      return json({ error: { code: 'demo_read_only', detail: '静态演示不会执行下载、保存或删除操作。' } }, 403)
    }
    if (path === '/api/videos') return json({ videos })
    if (path === '/api/jobs') return json({ jobs: [] })
    if (path === '/api/channels') return json({ channels, cloudConfigured: false, avatarsPending: false })
    if (path === '/api/settings') return json(settings)
    if (path === '/api/search') return search(url)
    if (path === '/api/health') return json({ ok: true, demo: true })
    const summaryMatch = path.match(/^\/api\/videos\/([^/]+)\/summary$/)
    if (summaryMatch) {
      const id = decodeURIComponent(summaryMatch[1])
      const saved = summaries[id]
      return saved ? json(saved) : json({ error: { code: 'not_found' } }, 404)
    }
    const feedMatch = path.match(/^\/api\/channels\/([^/]+)\/videos$/)
    if (feedMatch) {
      const key = decodeURIComponent(feedMatch[1])
      return json({ videos: channelFeeds[key] || [], source: 'demo', fetchedAt: '2026-12-26T09:00:00.000Z' })
    }
    return json({ error: { code: 'not_found', detail: `静态演示未提供 ${path}` } }, 404)
  }

  const nativeFetch = globalThis.fetch?.bind(globalThis)
  globalThis.fetch = async (input, init = {}) => {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url
    const url = new URL(raw || '', location.href)
    const method = String(init.method || input?.method || 'GET').toUpperCase()
    if (url.origin === location.origin && url.pathname.startsWith('/api/')) return route(url, method)
    if (!nativeFetch) throw new Error('fetch is unavailable')
    return nativeFetch(input, init)
  }

  globalThis.YtbDemo = Object.freeze({ active: true, thumbnailUrl })
  document.documentElement.dataset.demo = 'true'

  const blockedActions = new Set([
    'play', 'open-match', 'download-channel-video', 'sync-channels', 'remove-channel',
    'upload-selected', 'convert-audio', 'summarize-selected', 'dub-selected',
    'delete-selected', 'confirm-delete', 'test-settings', 'reset-settings', 'retry-job',
  ])
  const blockedForms = new Set(['channel-form', 'download-form', 'third-party-download-form', 'settings-form'])
  let toastTimer = null

  function showReadOnlyMessage() {
    const toast = document.getElementById('demo-readonly-toast')
    if (!toast) return
    toast.textContent = '静态演示仅用于浏览，此操作不会执行。 / This action is disabled in the static demo.'
    toast.hidden = false
    if (toastTimer !== null) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toast.hidden = true
      toastTimer = null
    }, 3000)
  }

  function block(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
    showReadOnlyMessage()
  }

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null
    if (target && blockedActions.has(target.dataset.action)) block(event)
  }, true)
  document.addEventListener('submit', event => {
    if (event.target instanceof HTMLFormElement && blockedForms.has(event.target.id)) block(event)
  }, true)

  function mount() {
    const banner = document.createElement('aside')
    banner.className = 'demo-banner'
    banner.setAttribute('aria-label', 'Static demo notice')
    banner.innerHTML = '<div class="demo-banner-inner"><strong>静态演示 / Static demo</strong><span>示例数据，不提供真实下载或保存。 / Sample data only; no downloads or changes are performed.</span><a href="https://github.com/singheng1992/ytb-viewer" target="_blank" rel="noopener noreferrer">源码 / Source</a></div>'
    const main = document.getElementById('main-scroll')
    document.body.insertBefore(banner, main)
    const toast = document.createElement('div')
    toast.id = 'demo-readonly-toast'
    toast.className = 'demo-readonly-toast'
    toast.setAttribute('role', 'status')
    toast.hidden = true
    document.body.append(toast)
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true })
  else mount()
})()
