(() => {
  'use strict'

  const API = '/api'
  const I18n = globalThis.YtbI18n
  const Channels = globalThis.YtbChannels
  const t = (key, params) => I18n.t(key, params)
  const TAB_ORDER = ['channels', 'download', 'library', 'search', 'settings']
  const LIBRARY_TYPES = ['video', 'audio']
  const SEARCH_TYPES = [['all', 'search.typeAll'], ['video', 'search.typeVideo'], ['audio', 'search.typeAudio']]
  const PLAYER_SECTION_ORDER = Object.freeze(['subtitles', 'summary', 'chapters', 'mindmap', 'question'])
  const SETTINGS_FIELDS = Object.freeze({
    asr: ['type', 'baseUrl', 'apiKey', 'model', 'responseFormat', 'prompt'],
    chat: ['baseUrl', 'apiKey', 'model', 'systemPrompt', 'chapterSystemPrompt', 'mindmapSystemPrompt', 'questionSystemPrompt', 'userPrompt'],
    translate: ['baseUrl', 'apiKey', 'model', 'systemPrompt'],
    tts: ['provider', 'baseUrl', 'apiKey', 'model', 'voice', 'stylePrompt'],
  })
  const SETTINGS_MODEL_ORDER = Object.freeze(Object.keys(SETTINGS_FIELDS))
  // Mirrors the server's ASR_TYPES: the type picks the request defaults, the deployed model name is typed by the user.
  const ASR_TYPES = Object.freeze(['whisper-large-v3-turbo', 'MOSS-Transcribe-Diarize'])
  const ASR_DIARIZE_TYPE = ASR_TYPES[1]
  const DOWNLOAD_SECTION_ORDER = Object.freeze(['local', 'thirdParty'])
  const SETTINGS_SECTION_ORDER = Object.freeze(['download', 'models'])
  const DOWNLOAD_NUMBER_SETTINGS = Object.freeze({
    retries: { minimum: 0, maximum: 10 },
    maxConcurrent: { minimum: 1, maximum: 4 },
    metadataTimeoutMs: { minimum: 1000, maximum: 600000 },
  })
  const SETTINGS_FIELD_LIMITS = Object.freeze({
    provider: 32, type: 64, baseUrl: 2048, apiKey: 4096, model: 256, voice: 128, responseFormat: 64,
    prompt: 8192, systemPrompt: 8192, chapterSystemPrompt: 8192, mindmapSystemPrompt: 8192, questionSystemPrompt: 8192, userPrompt: 8192,
    stylePrompt: 8192,
  })
  const TTS_PROVIDER_PRESETS = Object.freeze({
    mimo: Object.freeze({ baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: 'Chloe' }),
    openai: Object.freeze({ baseUrl: 'https://api.openai.com/v1', model: 'tts-1', voice: 'alloy' }),
  })
  const MIMO_VOICES = Object.freeze(['mimo_default', '冰糖', '茉莉', '苏打', '白桦', 'Mia', 'Chloe', 'Milo', 'Dean'])
  const TAB_STORAGE_KEY = 'ytb-viewer-tabs'
  const LEGACY_CHANNELS_STORAGE_KEY = 'ytb-viewer-favorite-channels'
  const THEME_STORAGE_KEY = 'ytb-viewer-theme'
  const PLAYBACK_STORAGE_KEY = 'ytb-viewer-playback'
  // What happens when the playing item ends; "loop" wraps the list and "repeat" replays one item.
  const PLAYBACK_QUEUE_MODES = Object.freeze([
    ['off', 'playback.modeOff'],
    ['sequential', 'playback.modeSequential'],
    ['loop', 'playback.modeLoop'],
    ['repeat', 'playback.modeRepeat'],
  ])
  // Any whole number of minutes is accepted; longer entries are clamped to one day.
  const PLAYBACK_STOP_MAX_MINUTES = 24 * 60
  const PLAYBACK_DEFAULT_STOP_MINUTES = 30

  const els = {
    content: document.getElementById('content'),
    mainScroll: document.getElementById('main-scroll'),
    noticeArea: document.getElementById('notice-area'),
    liveStatus: document.getElementById('live-status'),
    liveAlert: document.getElementById('live-alert'),
    tabChannels: document.getElementById('tab-channels'),
    tabDownload: document.getElementById('tab-download'),
    tabLibrary: document.getElementById('tab-library'),
    tabSearch: document.getElementById('tab-search'),
    tabSettings: document.getElementById('tab-settings'),
    libraryCount: document.getElementById('library-count'),
    downloadCount: document.getElementById('download-count'),
    themeToggle: document.getElementById('theme-toggle'),
    languageToggle: document.getElementById('language-toggle'),
    brandTitle: document.getElementById('brand-title'),
    brandTagline: document.getElementById('brand-tagline'),
    mainTabs: document.getElementById('main-tabs'),
    tabChannelsLabel: document.getElementById('tab-channels-label'),
    tabDownloadLabel: document.getElementById('tab-download-label'),
    tabLibraryLabel: document.getElementById('tab-library-label'),
    tabSearchLabel: document.getElementById('tab-search-label'),
    tabSettingsLabel: document.getElementById('tab-settings-label'),
    initialLoading: document.getElementById('initial-loading'),
  }

  function readTabPreferences() {
    const preferences = {
      tab: 'download',
      libraryType: 'video',
      searchType: 'all',
      downloadSection: 'local',
      settingsSection: 'download',
      channelKey: null,
    }
    try {
      const raw = localStorage.getItem(TAB_STORAGE_KEY)
      if (raw === null) return preferences
      const saved = JSON.parse(raw)
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return preferences
      if (TAB_ORDER.includes(saved.tab)) preferences.tab = saved.tab
      if (LIBRARY_TYPES.includes(saved.libraryType)) preferences.libraryType = saved.libraryType
      if (SEARCH_TYPES.some(([value]) => value === saved.searchType)) preferences.searchType = saved.searchType
      if (DOWNLOAD_SECTION_ORDER.includes(saved.downloadSection)) preferences.downloadSection = saved.downloadSection
      if (SETTINGS_SECTION_ORDER.includes(saved.settingsSection)) preferences.settingsSection = saved.settingsSection
      if (typeof saved.channelKey === 'string' && saved.channelKey.length > 0) preferences.channelKey = saved.channelKey
    } catch {
      // Defaults also cover malformed JSON and unavailable storage.
    }
    return preferences
  }

  function readPlaybackPreferences() {
    const preferences = { queueMode: 'off', stopMinutes: PLAYBACK_DEFAULT_STOP_MINUTES }
    try {
      const raw = localStorage.getItem(PLAYBACK_STORAGE_KEY)
      if (raw === null) return preferences
      const saved = JSON.parse(raw)
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return preferences
      if (PLAYBACK_QUEUE_MODES.some(([mode]) => mode === saved.queueMode)) preferences.queueMode = saved.queueMode
      if (Number.isInteger(saved.stopMinutes) && saved.stopMinutes >= 1 && saved.stopMinutes <= PLAYBACK_STOP_MAX_MINUTES) {
        preferences.stopMinutes = saved.stopMinutes
      }
    } catch {
      // Defaults also cover malformed JSON and unavailable storage.
    }
    return preferences
  }

  function savePlaybackPreferences() {
    try {
      localStorage.setItem(PLAYBACK_STORAGE_KEY, JSON.stringify({
        queueMode: state.playback.queueMode,
        stopMinutes: state.playback.stopMinutes,
      }))
    } catch {
      // Playback still works when persistent storage is blocked.
    }
  }

  function readLegacyChannels() {
    let raw
    try {
      raw = localStorage.getItem(LEGACY_CHANNELS_STORAGE_KEY)
    } catch {
      return { present: true, storageError: true, records: [], invalid: 0 }
    }
    if (raw === null) return { present: false, storageError: false, records: [], invalid: 0 }
    try {
      const saved = JSON.parse(raw)
      if (!Array.isArray(saved)) return { present: true, storageError: false, records: [], invalid: 1 }
      const records = []
      let invalid = 0
      for (const record of saved) {
        const normalized = Channels.normalizeFavorites([record])
        if (normalized.length === 1) records.push(normalized[0])
        else invalid += 1
      }
      return {
        present: true,
        storageError: false,
        records: Channels.normalizeFavorites(records),
        invalid,
      }
    } catch {
      return { present: true, storageError: false, records: [], invalid: 1 }
    }
  }

  const tabPreferences = readTabPreferences()
  const playbackPreferences = readPlaybackPreferences()
  const state = {
    tab: tabPreferences.tab,
    favoriteChannels: [],
    channelsStatus: 'loading',
    channelsError: null,
    channelCloudConfigured: false,
    channelSaving: false,
    channelRemovingKey: null,
    channelSyncing: false,
    channelSyncResult: null,
    channelSyncError: null,
    channelStatusMessage: null,
    channelStatusKind: 'info',
    channelMigrationProgress: null,
    channelUrl: '',
    channelFormError: null,
    channelFormErrorField: null,
    channelFeeds: new Map(),
    openChannelKey: tabPreferences.channelKey,
    channelDownloading: null,
    activeJobsSignature: '',
    videos: [],
    libraryType: tabPreferences.libraryType,
    videosStatus: 'loading',
    videosError: null,
    jobs: [],
    jobsSignature: '',
    url: '',
    downloadSection: tabPreferences.downloadSection,
    thirdPartyUrl: '',
    videoResolution: 'best',
    audioQuality: '0',
    submitting: false,
    uploadProgress: '',
    convertingId: null,
    formError: null,
    notice: null,
    selected: new Set(),
    confirmDelete: false,
    deleting: false,
    playingId: null,
    playingFrom: 'library',
    pendingSeek: null,
    pendingSummaryFocus: false,
    videoError: false,
    retryingId: null,
    savedScroll: 0,
    lastPlayedFocus: null,
    restoreScroll: null,
    firstPoll: true,
    jobStates: new Map(),
    tracked: new Set(),
    pollFailed: false,
    summary: null,
    summaryRun: 0,
    // 提问对话只保存在页面内存中，不写入 localStorage 或服务端，刷新后自然清空。
    questions: new Map(),
    dub: null,
    dubRun: 0,
    playerSubtitles: [],
    playerSummaryText: '',
    playerChapterSummary: '',
    playerMindMap: '',
    playerSection: 'subtitles',
    playerSummaryStatus: 'idle',
    playerSummaryError: null,
    playerSummaryRun: 0,
    playerActiveSubtitle: -1,
    playback: {
      queueMode: playbackPreferences.queueMode,
      // The minutes are a saved preference; the running timer is session-only so a reloaded page never inherits a stale deadline.
      stopMinutes: playbackPreferences.stopMinutes,
      // The running timer is session-only so a reloaded page never inherits a stale deadline.
      stopAt: null,
    },
    search: {
      query: '',
      submitted: '',
      type: tabPreferences.searchType,
      status: 'idle',
      error: null,
      results: null,
      total: 0,
      truncated: false,
      run: 0,
    },
    settings: {
      status: 'idle',
      error: null,
      section: tabPreferences.settingsSection,
      models: null,
      drafts: null,
      download: null,
      downloadDraft: null,
      saving: false,
      testing: null,
      resetting: false,
      resetFocus: 'settings-reset-download',
      formError: null,
      tests: {},
      ttsProviderDrafts: new Map(),
    },
  }

  let noticeTimer = null
  let pollTimer = null
  let pollInFlight = false
  let renderedNotice = null
  let summaryController = null
  let dubController = null
  let searchController = null
  let searchTimer = null
  let composing = false
  let deferredRender = false
  let themePreference = null
  let renderedNoticeLanguage = null

  try {
    const savedTheme = localStorage.getItem('ytb-viewer-theme')
    if (savedTheme === 'light' || savedTheme === 'dark') themePreference = savedTheme
  } catch {
    // The selected theme still works for this page when storage is unavailable.
  }

  const SEARCH_DEBOUNCE_MS = 300
  const DOWNLOAD_VIDEO_RESOLUTIONS = ['best', '2160', '1440', '1080', '720', '480', '360']
  const DOWNLOAD_AUDIO_QUALITIES = ['0', '320K', '256K', '192K', '128K', '96K']
  const CHANNEL_FEED_LIMIT = 10
  const AVATAR_POLL_DELAYS = [3000, 6000, 12000, 20000, 30000, 30000]

  const ICONS = {
    play: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>',
    film: '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="14" rx="4"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor" stroke="none"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h16"/><path d="M9 7V4.8h6V7"/><path d="M6.5 7l.8 12.2h9.4L17.5 7"/><path d="M10 11v4.5M14 11v4.5"/></svg>',
    back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>',
    calendar: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4" y="5.5" width="16" height="14" rx="3"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/></svg>',
    close: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    error: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.4" r="0.8" fill="currentColor" stroke="none"/></svg>',
    search: '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/></svg>',
    chevron: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 9l6 6 6-6"/></svg>',
    summary: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 6h14M5 12h14M5 18h8"/></svg>',
    skipBack: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg>',
    skipForward: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>',
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character])
  }

  function message(i18nKey, params = {}) {
    return { i18nKey, params }
  }

  function errorMessage(error) {
    return message('error', { error })
  }

  function saveTabPreferences() {
    try {
      localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify({
        tab: state.tab,
        libraryType: state.libraryType,
        searchType: state.search.type,
        downloadSection: state.downloadSection,
        settingsSection: state.settings.section,
        channelKey: state.openChannelKey,
      }))
    } catch {
      // Tab switching still works when persistent storage is blocked.
    }
  }

  let channelLoading = false
  let avatarPollTimer = null

  function messageText(value) {
    if (!value || typeof value !== 'object' || typeof value.i18nKey !== 'string') {
      return String(value ?? '')
    }
    if (value.i18nKey === 'error') return errorText(value.params.error)
    const params = Object.fromEntries(Object.entries(value.params).map(([key, param]) => [key, messageText(param)]))
    return t(value.i18nKey, params)
  }

  function formatDateTime(value) {
    // `new Date(null)` is the Unix epoch, so a missing date must not reach it.
    if (value === null || value === undefined || value === '') return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return String(value)
    try {
      return new Intl.DateTimeFormat(I18n.getLanguage() === 'en' ? 'en-US' : 'zh-CN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(date)
    } catch {
      return date.toLocaleString()
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return ''
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let index = 0
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024
      index += 1
    }
    const digits = index === 0 || value >= 10 ? 0 : 1
    return `${value.toFixed(digits)} ${units[index]}`
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return ''
    const total = Math.round(seconds)
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const remainder = total % 60
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    }
    return `${minutes}:${String(remainder).padStart(2, '0')}`
  }

  function errorText(error) {
    const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : null
    const errorKey = code && I18n.has(`error.${code}`) ? code : 'unknown'
    const base = t(`error.${errorKey}`)
    const detail = error && typeof error === 'object' && typeof error.detail === 'string'
      ? error.detail.trim()
      : ''
    if (detail.length === 0) return base
    const shortened = detail.length > 500 ? `${detail.slice(0, 500)}…` : detail
    return `${base}\n${shortened}`
  }

  function highlightText(text, ranges) {
    const value = String(text ?? '')
    let html = ''
    let cursor = 0
    for (const range of Array.isArray(ranges) ? ranges : []) {
      const start = Math.max(cursor, Number(range[0]) || 0)
      const end = Math.min(value.length, Number(range[1]) || 0)
      if (end <= start) continue
      html += `${escapeHtml(value.slice(cursor, start))}<mark class="search-mark">${escapeHtml(value.slice(start, end))}</mark>`
      cursor = end
    }
    return html + escapeHtml(value.slice(cursor))
  }

  function phaseLabel(phase) {
    return t(I18n.has(`phase.${phase}`) ? `phase.${phase}` : 'phase.queued')
  }

  function updateLanguageToggle() {
    els.languageToggle.textContent = t('language.toggleText')
    els.languageToggle.setAttribute('aria-label', t('language.toggleLabel'))
    els.languageToggle.title = t('language.toggleLabel')
  }

  function applyStaticTranslations() {
    I18n.applyDocumentMetadata()
    els.brandTitle.textContent = t('brand.name')
    els.brandTagline.textContent = t('brand.tagline')
    els.mainTabs.setAttribute('aria-label', t('nav.mainLabel'))
    els.tabChannelsLabel.textContent = t('nav.channels')
    els.tabDownloadLabel.textContent = t('nav.download')
    els.tabLibraryLabel.textContent = t('nav.library')
    els.tabSearchLabel.textContent = t('nav.search')
    els.tabSettingsLabel.textContent = t('nav.settings')
    if (els.initialLoading) els.initialLoading.textContent = t('common.loading')
    updateLanguageToggle()
    updateThemeToggle()
  }

  function automaticTheme() {
    const hour = new Date().getHours()
    return hour >= 7 && hour < 19 ? 'light' : 'dark'
  }

  function updateThemeToggle() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
    const label = t(next === 'dark' ? 'theme.switchDark' : 'theme.switchLight')
    els.themeToggle.setAttribute('aria-label', label)
    els.themeToggle.title = label
  }

  function toggleLanguage() {
    I18n.setLanguage(I18n.getLanguage() === 'zh' ? 'en' : 'zh')
    applyStaticTranslations()
    if (playerMounted() && state.tab === 'library') {
      const player = document.getElementById('player-video')
      if (player instanceof HTMLMediaElement && player.currentTime > 0) state.pendingSeek = player.currentTime
      render()
      applyPendingSeek()
      return
    }
    if (playerMounted()) {
      renderChrome()
      updatePlayerTranslations()
      return
    }
    render()
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme
    const themeColor = document.querySelector('meta[name="theme-color"]')
    if (themeColor) themeColor.content = theme === 'dark' ? '#0d1117' : '#f4f6f9'
    updateThemeToggle()
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
    themePreference = next
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // Keep the manual choice in memory if persistent storage is blocked.
    }
    applyTheme(next)
  }

  function syncAutomaticTheme() {
    if (themePreference !== null) return
    const next = automaticTheme()
    if (document.documentElement.dataset.theme !== next) applyTheme(next)
  }

  function videoStreamUrl(id) {
    return `${API}/videos/${encodeURIComponent(id)}/stream`
  }

  function videoThumbnailUrl(id) {
    const demoThumbnail = globalThis.YtbDemo?.thumbnailUrl?.(id)
    if (demoThumbnail) return demoThumbnail
    return `${API}/videos/${encodeURIComponent(id)}/thumbnail`
  }

  function libraryVideos() {
    return state.videos.filter(video => (video.type === 'audio' ? 'audio' : 'video') === state.libraryType)
  }

  function selectedLibraryIds() {
    return libraryVideos().filter(video => state.selected.has(video.id)).map(video => video.id)
  }

  function allSelected() {
    const items = libraryVideos()
    return items.length > 0 && items.every(video => state.selected.has(video.id))
  }

  function someSelected() {
    return selectedLibraryIds().length > 0 && !allSelected()
  }

  function summaryBusy() {
    return ['loading', 'transcribing', 'summarizing', 'chapters', 'mindmap'].includes(state.summary?.phase)
  }

  function dubBusy() {
    return ['transcribing', 'translating', 'synthesizing', 'assembling'].includes(state.dub?.phase)
  }

  function pruneSelected() {
    if (state.selected.size === 0) return
    const known = new Set(state.videos.map(video => video.id))
    for (const id of [...state.selected]) {
      if (!known.has(id)) state.selected.delete(id)
    }
  }

  function captureFocus() {
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) return null
    const key = active.dataset ? active.dataset.focus : null
    if (!key) return null
    const info = { key }
    if ((active instanceof HTMLInputElement
      && (active.type === 'text' || active.type === 'url' || active.type === 'search' || active.type === 'password'))
      || active instanceof HTMLTextAreaElement) {
      try {
        info.start = active.selectionStart
        info.end = active.selectionEnd
      } catch {
        // Some input types do not expose a selection range.
      }
    }
    return info
  }

  function focusByKey(key) {
    if (!key) return
    for (const element of document.querySelectorAll('[data-focus]')) {
      if (element instanceof HTMLElement && element.dataset.focus === key) {
        element.focus({ preventScroll: true })
        return element
      }
    }
    return null
  }

  function restoreFocus(info) {
    if (!info) return
    const target = focusByKey(info.key)
    if (!target) return
    if (info.selection === 'end' && typeof target.setSelectionRange === 'function'
      && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      try {
        const end = target.value.length
        target.setSelectionRange(end, end)
      } catch {
        // Selection restoration is best effort.
      }
      return
    }
    if (typeof info.start === 'number' && typeof info.end === 'number'
      && typeof target.setSelectionRange === 'function'
      && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      try {
        target.setSelectionRange(info.start, info.end)
      } catch {
        // Selection restoration is best effort.
      }
    }
  }

  function applyNotice(kind, content) {
    state.notice = { kind, message: content }
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    if (kind !== 'error') {
      noticeTimer = setTimeout(() => {
        noticeTimer = null
        state.notice = null
        renderChrome()
      }, 5000)
    }
  }

  function clearNotice() {
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    state.notice = null
  }

  function updateLiveRegions() {
    const status = state.notice && state.notice.kind !== 'error' ? messageText(state.notice.message) : ''
    const alert = state.notice && state.notice.kind === 'error' ? messageText(state.notice.message) : ''
    if (els.liveStatus.textContent !== status) els.liveStatus.textContent = status
    if (els.liveAlert.textContent !== alert) els.liveAlert.textContent = alert
  }

  function updateNoticeArea() {
    const language = I18n.getLanguage()
    if (state.notice === renderedNotice && language === renderedNoticeLanguage) return
    renderedNotice = state.notice
    renderedNoticeLanguage = language
    if (!state.notice) {
      els.noticeArea.hidden = true
      els.noticeArea.innerHTML = ''
      return
    }
    const notice = state.notice
    els.noticeArea.hidden = false
    els.noticeArea.innerHTML = `
      <div class="notice notice-${escapeHtml(notice.kind)}">
        <span>${escapeHtml(messageText(notice.message))}</span>
        <button type="button" class="notice-close" data-action="dismiss-notice" data-focus="notice-close" aria-label="${escapeHtml(t('notice.close'))}">
          ${ICONS.close}
        </button>
      </div>
    `
  }

  function updateHeader() {
    updateThemeToggle()
    updateLanguageToggle()
    const tabs = { channels: els.tabChannels, download: els.tabDownload, library: els.tabLibrary, search: els.tabSearch, settings: els.tabSettings }
    for (const [name, element] of Object.entries(tabs)) {
      const selected = state.tab === name
      element.setAttribute('aria-selected', selected ? 'true' : 'false')
      element.tabIndex = selected ? 0 : -1
    }

    const downloading = activeJobCount()
    if (downloading > 0) {
      els.downloadCount.hidden = false
      els.downloadCount.textContent = String(downloading)
      els.downloadCount.title = t('download.activeCount', { count: downloading })
    } else {
      els.downloadCount.hidden = true
      els.downloadCount.textContent = ''
      els.downloadCount.title = ''
    }

    const showCount = state.videosStatus === 'ready' || state.videos.length > 0
    if (showCount) {
      els.libraryCount.hidden = false
      els.libraryCount.textContent = String(state.videos.length)
    } else {
      els.libraryCount.hidden = true
      els.libraryCount.textContent = ''
    }
  }

  function activeJobCount() {
    return state.jobs.filter(job => job.status === 'queued' || job.status === 'running').length
  }

  function renderChrome() {
    updateHeader()
    updateNoticeArea()
    updateLiveRegions()
  }

  function render(focusOverride) {
    if (composing) {
      // Replacing the focused input mid-composition would cancel the IME session.
      deferredRender = true
      return
    }
    const focusInfo = focusOverride === undefined ? captureFocus() : focusOverride
    renderChrome()
    els.content.setAttribute('aria-labelledby', `tab-${state.tab}`)
    els.content.innerHTML = state.tab === 'channels'
      ? renderChannelsTab()
      : state.tab === 'download'
        ? renderDownloadTab()
        : state.tab === 'settings'
          ? renderSettingsTab()
          : renderMediaTab()
    const selectAll = document.getElementById('select-all')
    if (selectAll instanceof HTMLInputElement) selectAll.indeterminate = someSelected()
    if (focusInfo) restoreFocus(focusInfo)
    if (state.restoreScroll !== null) {
      els.mainScroll.scrollTop = state.restoreScroll
      state.restoreScroll = null
    }
  }

  function playerMounted() {
    return state.playingId !== null && document.getElementById('player-video') !== null
  }

  function renderBackground(focusOverride) {
    if (playerMounted()) {
      renderChrome()
      return
    }
    render(focusOverride)
  }

  function channelsBusy() {
    return channelLoading || state.channelSaving || state.channelRemovingKey !== null || state.channelSyncing
  }

  function currentChannel() {
    return state.favoriteChannels.find(channel => channel.key === state.openChannelKey)
      ?? state.favoriteChannels[0]
      ?? null
  }

  function ensureChannelSelection() {
    const next = currentChannel()?.key ?? null
    if (next === state.openChannelKey) return
    state.openChannelKey = next
    saveTabPreferences()
  }

  function loadOpenChannelVideos() {
    const channel = currentChannel()
    if (!channel) return
    const feed = state.channelFeeds.get(channel.key)
    if (!feed || feed.status === 'error') void loadChannelVideos(channel.key, false)
  }

  async function refreshChannels() {
    const data = await api('/channels')
    state.favoriteChannels = Channels.normalizeFavorites(data.channels)
    ensureChannelSelection()
    state.channelCloudConfigured = data.cloudConfigured === true
    return data.avatarsPending === true
  }

  // The server looks avatars up in the background; poll until it is done.
  function scheduleChannelAvatarRefresh(attempt = 0) {
    if (avatarPollTimer !== null || attempt >= AVATAR_POLL_DELAYS.length) return
    avatarPollTimer = setTimeout(async () => {
      avatarPollTimer = null
      try {
        const pending = await refreshChannels()
        renderBackground()
        if (pending) scheduleChannelAvatarRefresh(attempt + 1)
      } catch {
        // The next visit retries.
      }
    }, AVATAR_POLL_DELAYS[attempt])
  }

  function setChannelStatus(kind, key, params) {
    state.channelStatusKind = kind
    state.channelStatusMessage = message(key, params)
  }

  async function migrateLegacyChannels(legacy) {
    state.channelsStatus = 'migrating'
    state.channelMigrationProgress = { done: 0, total: legacy.records.length }
    renderBackground()
    let failed = 0
    for (const record of legacy.records) {
      try {
        await api('/channels', postJson(record))
      } catch {
        failed += 1
      }
      state.channelMigrationProgress.done += 1
      renderBackground()
    }
    await refreshChannels()
    state.channelMigrationProgress = null
    if (failed > 0 || legacy.invalid > 0) {
      setChannelStatus(
        'error',
        legacy.invalid > 0 ? 'channels.migrationInvalid' : 'channels.migrationFailed',
        { invalid: legacy.invalid, failed },
      )
      return
    }
    try {
      localStorage.removeItem(LEGACY_CHANNELS_STORAGE_KEY)
    } catch {
      setChannelStatus('error', 'channels.migrationCleanupFailed')
      return
    }
    if (legacy.records.length === 0) {
      state.channelStatusMessage = null
    } else {
      setChannelStatus('success', 'channels.migrationComplete', { count: legacy.records.length })
    }
  }

  async function loadChannels() {
    if (channelLoading) return
    channelLoading = true
    state.channelsStatus = 'loading'
    state.channelsError = null
    state.channelStatusMessage = null
    state.channelSyncError = null
    renderBackground()
    try {
      const pending = await refreshChannels()
      if (pending) scheduleChannelAvatarRefresh()
      const legacy = readLegacyChannels()
      if (legacy.storageError) {
        setChannelStatus('error', 'channels.migrationReadFailed')
      } else if (legacy.present) {
        await migrateLegacyChannels(legacy)
      }
      state.channelsStatus = 'ready'
    } catch (error) {
      state.channelsError = error
      state.channelsStatus = 'error'
    } finally {
      channelLoading = false
      state.channelMigrationProgress = null
      renderBackground()
      if (state.tab === 'channels') loadOpenChannelVideos()
    }
  }

  function applyChannelAddNotice(name, cloud) {
    applyNotice('info', message(cloud?.status === 'manual' ? 'channels.addedManual' : 'channels.addedLocal', { name }))
  }

  function applyChannelRemoveNotice(name, cloud) {
    applyNotice('info', message(cloud?.status === 'manual' ? 'channels.removedManual' : 'channels.removedLocal', { name }))
  }

  function channelDomId(key) {
    return `channel-${String(key).replace(/[^A-Za-z0-9]+/g, '-')}`
  }

  function channelAvatarUrl(avatar) {
    return `${API}/channel-thumbnail?url=${encodeURIComponent(avatar)}`
  }

  function renderChannelAvatar(channel) {
    const initial = Array.from(channel.name.trim())[0] || '?'
    return `<span class="channel-initial" aria-hidden="true">${escapeHtml(initial)}${channel.avatar ? `<img class="channel-avatar" src="${escapeHtml(channelAvatarUrl(channel.avatar))}" alt="" loading="lazy" decoding="async">` : ''}</span>`
  }

  function formatDate(value) {
    // `new Date(null)` is the Unix epoch, which would show as 1970年1月1日.
    if (value === null || value === undefined || value === '') return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    try {
      return new Intl.DateTimeFormat(I18n.getLanguage() === 'en' ? 'en-US' : 'zh-CN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }).format(date)
    } catch {
      return date.toLocaleDateString()
    }
  }

  function formatViews(count) {
    if (!Number.isFinite(count) || count < 0) return ''
    let compact = String(count)
    try {
      compact = new Intl.NumberFormat(I18n.getLanguage() === 'en' ? 'en-US' : 'zh-CN', {
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(count)
    } catch {
      // The plain number is still readable.
    }
    return t('channels.feedViews', { count: compact })
  }

  function channelVideoState(video, type) {
    if (typeof video.libraryId !== 'string' || video.libraryId === '') return 'available'
    const libraryId = type === 'audio' ? `audio-${video.libraryId}` : video.libraryId
    if (state.jobs.some(job => job.videoId === libraryId && (job.status === 'queued' || job.status === 'running'))) {
      return 'downloading'
    }
    return state.videos.some(candidate => candidate.id === libraryId) ? 'in-library' : 'available'
  }

  function renderChannelFeedItem(channel, video) {
    const duration = formatDuration(video.duration)
    const meta = [formatDate(video.publishedAt), formatViews(video.views)].filter(Boolean)
    const actions = ['video', 'audio'].map(type => {
      const status = channelVideoState(video, type)
      const label = status === 'downloading'
        ? t('channels.feedDownloading')
        : status === 'in-library'
          ? t('channels.feedInLibrary')
          : t(type === 'video' ? 'download.submitVideo' : 'download.submitAudio')
      return `
        <button
          type="button"
          class="btn btn-secondary btn-small"
          data-action="download-channel-video"
          data-channel-key="${escapeHtml(channel.key)}"
          data-video-id="${escapeHtml(video.id)}"
          data-download-type="${type}"
          ${status !== 'available' || state.channelDownloading !== null ? 'disabled' : ''}
        >${escapeHtml(label)}</button>
      `
    }).join('')
    return `
      <li class="channel-feed-item">
        <a
          class="channel-feed-thumb"
          href="${escapeHtml(video.url)}"
          target="_blank"
          rel="noopener noreferrer"
          tabindex="-1"
          aria-hidden="true"
        >
          <span class="channel-feed-placeholder">${ICONS.film}</span>
          ${video.thumbnail ? `<img class="channel-feed-img" src="${escapeHtml(video.thumbnail)}" alt="" loading="lazy" decoding="async">` : ''}
          ${duration ? `<span class="channel-feed-duration">${escapeHtml(duration)}</span>` : ''}
        </a>
        <div class="channel-feed-body">
          <a
            class="channel-feed-title"
            href="${escapeHtml(video.url)}"
            target="_blank"
            rel="noopener noreferrer"
          >${escapeHtml(video.title || video.url)}</a>
          ${meta.length > 0 ? `<p class="channel-feed-meta">${meta.map(part => escapeHtml(part)).join(' · ')}</p>` : ''}
          <div class="channel-feed-actions">${actions}</div>
        </div>
      </li>
    `
  }

  function renderChannelFeed(channel) {
    const feed = state.channelFeeds.get(channel.key) ?? null
    const id = `${channelDomId(channel.key)}-feed`
    const removing = state.channelRemovingKey === channel.key
    const openLabel = t('channels.open', { name: channel.name })
    const platform = t(channel.platform === 'youtube' ? 'channels.platformYoutube' : 'channels.platformBilibili')
    const loading = feed === null || feed.status === 'loading'
    const refreshing = feed?.refreshing === true
    const videos = feed?.videos ?? []
    let body
    if (loading && videos.length === 0) {
      body = `
        <div class="channel-feed-state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>${escapeHtml(t('channels.feedLoading'))}</p>
        </div>
      `
    } else if (feed.status === 'error' && videos.length === 0) {
      body = `
        <div class="channel-feed-state" role="alert">
          <p class="inline-error">${escapeHtml(errorText(feed.error))}</p>
          <button type="button" class="btn btn-secondary btn-small" data-action="retry-channel-feed" data-channel-key="${escapeHtml(channel.key)}">${escapeHtml(t('common.retry'))}</button>
        </div>
      `
    } else if (videos.length === 0) {
      body = `<div class="channel-feed-state"><p class="muted">${escapeHtml(t('channels.feedEmpty'))}</p></div>`
    } else {
      const staleError = feed.status === 'error'
        ? `<div class="notice notice-error" role="alert"><span>${escapeHtml(errorText(feed.error))}</span></div>`
        : ''
      body = `${staleError}
        <ol class="channel-feed-list">
          ${videos.map(video => renderChannelFeedItem(channel, video)).join('')}
        </ol>
      `
    }
    return `
      <section class="channel-feed" id="${escapeHtml(id)}" role="tabpanel" aria-labelledby="${escapeHtml(channelDomId(channel.key))}">
        <div class="channel-current">
          <div class="channel-current-heading">
            ${renderChannelAvatar(channel)}
            <div>
              <h2>${escapeHtml(channel.name)}</h2>
              <span class="channel-platform channel-platform-${escapeHtml(channel.platform)}">${escapeHtml(platform)}</span>
            </div>
          </div>
          <div class="channel-current-actions">
            <a class="btn btn-ghost btn-small channel-home-link" href="${escapeHtml(channel.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(openLabel)}" title="${escapeHtml(openLabel)}">${escapeHtml(t('channels.openShort'))}</a>
            <button type="button" class="btn btn-ghost btn-small channel-remove" data-action="remove-channel" data-channel-key="${escapeHtml(channel.key)}" aria-label="${escapeHtml(t('channels.removeWithName', { name: channel.name }))}"${channelsBusy() ? ' disabled' : ''}>${escapeHtml(t(removing ? 'channels.removing' : 'channels.remove'))}</button>
          </div>
        </div>
        <div class="channel-feed-head">
          <h4>${escapeHtml(t('channels.feedTitle', { count: CHANNEL_FEED_LIMIT }))}</h4>
          <div class="channel-feed-tools">
            <button
              type="button"
              class="btn btn-ghost btn-small"
              data-action="refresh-channel-feed"
              data-channel-key="${escapeHtml(channel.key)}"
              data-focus="${escapeHtml(id)}-refresh"
              ${loading ? 'disabled' : ''}
            >${escapeHtml(t(refreshing ? 'channels.feedRefreshing' : 'channels.feedRefresh'))}</button>
          </div>
        </div>
        ${body}
      </section>
    `
  }

  async function loadChannelVideos(key, refresh) {
    const channel = state.favoriteChannels.find(candidate => candidate.key === key)
    if (!channel) return
    const previous = state.channelFeeds.get(key)
    if (previous && previous.status === 'loading') return
    state.channelFeeds.set(key, {
      status: 'loading',
      videos: previous?.videos ?? [],
      source: previous?.source ?? null,
      fetchedAt: previous?.fetchedAt ?? null,
      error: null,
      refreshing: refresh,
    })
    renderBackground()
    const keep = entry => {
      if (!state.favoriteChannels.some(candidate => candidate.key === key)) return
      state.channelFeeds.set(key, entry)
      renderBackground()
    }
    try {
      const data = await api(`/channels/${encodeURIComponent(key)}/videos${refresh ? '?refresh=1' : ''}`)
      keep({
        status: 'ready',
        videos: Array.isArray(data.videos) ? data.videos : [],
        source: typeof data.source === 'string' ? data.source : null,
        fetchedAt: typeof data.fetchedAt === 'string' ? data.fetchedAt : null,
        error: null,
        refreshing: false,
      })
    } catch (error) {
      keep({
        status: 'error',
        videos: previous?.videos ?? [],
        source: previous?.source ?? null,
        fetchedAt: previous?.fetchedAt ?? null,
        error,
        refreshing: false,
      })
    }
  }

  function toggleChannel(key) {
    if (!state.favoriteChannels.some(channel => channel.key === key)) return
    if (key !== state.openChannelKey) {
      state.openChannelKey = key
      saveTabPreferences()
    }
    render({ key: channelDomId(key) })
    const feed = state.channelFeeds.get(key)
    if (!feed || feed.status === 'error') void loadChannelVideos(key, false)
  }

  async function downloadChannelVideo(key, videoId, type) {
    if (state.channelDownloading !== null) return
    const video = state.channelFeeds.get(key)?.videos.find(candidate => candidate.id === videoId)
    if (!video || (type !== 'video' && type !== 'audio')) return
    state.channelDownloading = `${videoId}:${type}`
    renderBackground()
    try {
      const data = await api('/download', postJson({ url: video.url, type }))
      if (data.existing) {
        applyNotice('info', message('notice.alreadyInLibrary', { title: mediaTitle(data.existing) }))
      } else if (data.job) {
        state.jobs = [data.job, ...state.jobs.filter(job => job.id !== data.job.id)]
        state.jobsSignature = ''
        state.tracked.add(data.job.id)
        applyNotice('success', message('channels.feedQueued', { title: video.title || video.url }))
      } else {
        applyNotice('error', errorMessage({ code: 'unknown' }))
      }
    } catch (error) {
      applyNotice('error', errorMessage(error))
    } finally {
      state.channelDownloading = null
      renderBackground()
    }
  }

  function renderChannelsTab() {
    if (state.channelsStatus === 'loading' && state.favoriteChannels.length === 0) {
      return `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>${escapeHtml(t('channels.loading'))}</p>
        </div>
      `
    }
    if (state.channelsStatus === 'error' && state.favoriteChannels.length === 0) {
      return `
        <div class="state" role="alert">
          <h2>${escapeHtml(t('channels.loadFailed'))}</h2>
          <p>${escapeHtml(errorText(state.channelsError))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-channels" data-focus="retry-channels">${escapeHtml(t('common.retry'))}</button>
        </div>
      `
    }
    const busy = channelsBusy()
    const describedBy = state.channelFormError ? 'channel-form-error' : ''
    const migrationText = state.channelMigrationProgress
      ? t('channels.migrating', state.channelMigrationProgress)
      : messageText(state.channelStatusMessage)
    const statusHtml = migrationText
      ? `<div class="notice notice-${escapeHtml(state.channelStatusKind)}" role="${state.channelStatusKind === 'error' ? 'alert' : 'status'}"><span>${escapeHtml(migrationText)}</span></div>`
      : ''
    const loadError = state.channelsError
      ? `<div class="notice notice-error" role="alert"><span>${escapeHtml(errorText(state.channelsError))}</span><button type="button" class="btn btn-secondary btn-small" data-action="retry-channels">${escapeHtml(t('common.retry'))}</button></div>`
      : ''
    let cloudStatus = ''
    let cloudStatusError = false
    if (state.channelSyncing) {
      cloudStatus = t('channels.syncing')
    } else if (state.channelSyncError) {
      cloudStatus = errorText(state.channelSyncError)
      cloudStatusError = true
    } else if (state.channelSyncResult) {
      cloudStatus = t('channels.syncResult', state.channelSyncResult)
      cloudStatusError = state.channelSyncResult.failed > 0
    }
    const form = `
      <div class="card channel-form-card">
        <div class="channel-card-head">
          <h2 class="section-title">${escapeHtml(t('channels.formTitle'))}</h2>
          <div class="channel-cloud">
            <button
              type="button"
              class="btn btn-secondary btn-small"
              data-action="sync-channels"
              data-focus="sync-channels"
              ${busy || !state.channelCloudConfigured || state.favoriteChannels.length === 0 ? 'disabled' : ''}
            >${escapeHtml(t(state.channelSyncing ? 'channels.syncing' : 'channels.sync'))}</button>
            ${cloudStatus ? `<p class="${cloudStatusError ? 'inline-error' : 'muted'} channel-cloud-status" role="${cloudStatusError ? 'alert' : 'status'}">${escapeHtml(cloudStatus)}</p>` : ''}
          </div>
        </div>
        ${statusHtml}
        ${loadError}
        <form class="form" id="channel-form" novalidate>
          <div class="form-row">
            <input
              id="channel-url"
              class="url-input"
              data-focus="channel-url"
              type="url"
              inputmode="url"
              autocomplete="off"
              spellcheck="false"
              value="${escapeHtml(state.channelUrl)}"
              placeholder="${escapeHtml(t('channels.urlPlaceholder'))}"
              aria-label="${escapeHtml(t('channels.urlLabel'))}"
              aria-invalid="${state.channelFormErrorField === 'channel-url' ? 'true' : 'false'}"
              ${describedBy ? `aria-describedby="${describedBy}"` : ''}
              ${busy ? 'disabled' : ''}
            >
            <button type="submit" class="btn btn-primary channel-submit" data-focus="channel-submit"${busy ? ' disabled' : ''}>${escapeHtml(t(state.channelSaving ? 'channels.adding' : 'channels.add'))}</button>
          </div>
          ${state.channelFormError
            ? `<p id="channel-form-error" class="inline-error" role="alert">${escapeHtml(messageText(state.channelFormError))}</p>`
            : ''}
        </form>
      </div>
    `
    if (state.favoriteChannels.length === 0) {
      if (state.channelsStatus === 'migrating') return form
      return `${form}
        <div class="state channels-empty">
          <h2>${escapeHtml(t('channels.emptyTitle'))}</h2>
          <p>${escapeHtml(t('channels.emptyBody'))}</p>
        </div>
      `
    }
    const selected = currentChannel()
    return `
      <section class="channel-browser" aria-label="${escapeHtml(t('channels.listTitle'))}">
        <aside class="channel-sidebar">
          <div class="channel-list-head">
            <h2 class="section-title" id="channel-list-title">${escapeHtml(t('channels.listTitle'))}</h2>
          </div>
          <div class="channel-tabs" role="tablist" aria-label="${escapeHtml(t('channels.listTitle'))}">
            ${state.favoriteChannels.map(channel => {
              const platform = t(channel.platform === 'youtube' ? 'channels.platformYoutube' : 'channels.platformBilibili')
              const domId = channelDomId(channel.key)
              const open = state.openChannelKey === channel.key
              return `
                <button
                  type="button"
                  class="channel-toggle${open ? ' is-active' : ''}"
                  id="${escapeHtml(domId)}"
                  role="tab"
                  data-action="toggle-channel"
                  data-channel-key="${escapeHtml(channel.key)}"
                  data-focus="${escapeHtml(domId)}"
                  aria-selected="${open ? 'true' : 'false'}"
                  aria-controls="${escapeHtml(domId)}-feed"
                  tabindex="${open ? '0' : '-1'}"
                  aria-label="${escapeHtml(t('channels.feedToggle', { name: channel.name }))}"
                >
                  ${renderChannelAvatar(channel)}
                  <span class="channel-name-row">
                    <span class="channel-name">${escapeHtml(channel.name)}</span>
                    <span class="channel-platform channel-platform-${escapeHtml(channel.platform)}">${escapeHtml(platform)}</span>
                  </span>
                </button>
              `
            }).join('')}
          </div>
        </aside>
        <div class="channel-content">
          ${form}
          ${selected ? renderChannelFeed(selected) : ''}
        </div>
      </section>
    `
  }

  function failChannel(key, field) {
    state.channelFormError = message(key)
    state.channelFormErrorField = field
    render({ key: field, selection: 'end' })
  }

  async function addChannel() {
    if (channelsBusy()) return
    const originalUrl = state.channelUrl.trim()
    const parsed = Channels.parseChannelUrl(originalUrl)
    if (!parsed.ok) {
      failChannel(`channels.${parsed.code}`, 'channel-url')
      return
    }
    if (state.favoriteChannels.some(channel => channel.key === parsed.key)) {
      failChannel('channels.duplicate', 'channel-url')
      return
    }
    state.channelSaving = true
    state.channelFormError = null
    state.channelFormErrorField = null
    render()
    try {
      const result = await api('/channels', postJson({ url: parsed.url }))
      state.favoriteChannels = Channels.normalizeFavorites([...state.favoriteChannels, result.channel])
      if (result.existing) {
        state.channelFormError = message('channels.duplicate')
        state.channelFormErrorField = 'channel-url'
        return
      }
      ensureChannelSelection()
      state.channelUrl = ''
      applyChannelAddNotice(result.channel.name, result.cloud)
      scheduleChannelAvatarRefresh()
    } catch (error) {
      state.channelFormError = errorMessage(error)
      state.channelFormErrorField = 'channel-url'
    } finally {
      state.channelSaving = false
      render({ key: 'channel-url' })
      loadOpenChannelVideos()
    }
  }

  async function removeChannel(key) {
    if (channelsBusy()) return
    const channel = state.favoriteChannels.find(candidate => candidate.key === key)
    if (!channel) return
    state.channelRemovingKey = key
    render()
    try {
      const result = await api(`/channels/${encodeURIComponent(key)}`, { method: 'DELETE' })
      state.favoriteChannels = state.favoriteChannels.filter(candidate => candidate.key !== key)
      state.channelFeeds.delete(key)
      ensureChannelSelection()
      applyChannelRemoveNotice(channel.name, result.cloud)
    } catch (error) {
      applyNotice('error', errorMessage(error))
    } finally {
      state.channelRemovingKey = null
      render({ key: 'channel-url' })
      loadOpenChannelVideos()
    }
  }

  async function syncChannels() {
    if (channelsBusy() || !state.channelCloudConfigured || state.favoriteChannels.length === 0) return
    state.channelSyncing = true
    state.channelSyncResult = null
    state.channelSyncError = null
    render({ key: 'sync-channels' })
    try {
      const result = await api('/channels/sync', { method: 'POST' })
      state.channelSyncResult = result
      if (!result.configured) {
        state.channelCloudConfigured = false
        applyNotice('info', message('channels.syncNotConfigured'))
      } else if (result.failed > 0) {
        applyNotice('error', message(result.uploaded + result.skipped > 0 ? 'channels.syncPartial' : 'channels.syncFailed', result))
      } else {
        applyNotice('success', message('channels.syncComplete', result))
      }
    } catch (error) {
      state.channelSyncError = error
      applyNotice('error', errorMessage(error))
    } finally {
      state.channelSyncing = false
      render({ key: 'sync-channels' })
    }
  }

  function settingsBusy() {
    return state.settings.saving || state.settings.testing !== null || state.settings.resetting
  }

  function normalizeSettingsSnapshot(data) {
    const models = {}
    for (const [model, fields] of Object.entries(SETTINGS_FIELDS)) {
      const source = data && data.models && data.models[model]
      const values = {}
      for (const field of fields) {
        const value = source && source.values && source.values[field]
        const fallback = model === 'tts' && field === 'provider' ? 'openai'
          : model === 'asr' && field === 'type' ? ASR_TYPES[0]
          : ''
        values[field] = typeof value === 'string'
          ? value
          : fallback
        if (model === 'tts' && field === 'voice' && values[field] === '') {
          values[field] = values.provider === 'mimo' ? 'Chloe' : 'alloy'
        }
      }
      models[model] = {
        values,
        apiKeySet: source?.apiKeySet === true,
        apiKeyStored: source?.apiKeyStored === true,
        overridden: Array.isArray(source?.overridden)
          ? source.overridden.filter(field => fields.includes(field))
          : [],
      }
    }
    return models
  }

  function installSettingsSnapshot(data) {
    const models = normalizeSettingsSnapshot(data)
    state.settings.models = models
    state.settings.drafts = Object.fromEntries(SETTINGS_MODEL_ORDER.map(model => [
      model,
      { ...models[model].values },
    ]))
    state.settings.download = {
      autoSync: data?.download?.autoSync === true,
      retries: Number.isInteger(data?.download?.retries) ? data.download.retries : 3,
      maxConcurrent: Number.isInteger(data?.download?.maxConcurrent) ? data.download.maxConcurrent : 2,
      metadataTimeoutMs: Number.isInteger(data?.download?.metadataTimeoutMs) ? data.download.metadataTimeoutMs : 60000,
      overridden: data?.download?.overridden === true,
      cloudConfigured: data?.download?.cloudConfigured === true,
    }
    state.settings.downloadDraft = {
      autoSync: state.settings.download.autoSync,
      retries: String(state.settings.download.retries),
      maxConcurrent: String(state.settings.download.maxConcurrent),
      metadataTimeoutMs: String(state.settings.download.metadataTimeoutMs),
    }
    state.settings.ttsProviderDrafts = new Map()
  }

  function settingsPatch() {
    if (!state.settings.models || !state.settings.drafts) return {}
    const patch = {}
    for (const [model, fields] of Object.entries(SETTINGS_FIELDS)) {
      const values = {}
      const draft = state.settings.drafts[model]
      const saved = state.settings.models[model].values
      for (const field of fields) {
        const value = draft[field]
        if (field === 'apiKey') {
          if (value.trim() !== '') values.apiKey = value
        } else if (value !== saved[field]) {
          values[field] = value
        }
      }
      if (Object.keys(values).length > 0) patch[model] = values
    }
    return patch
  }

  function settingsDirty() {
    return Object.keys(settingsPatch()).length > 0 || Object.keys(downloadSettingsPatch()).length > 0
  }

  function downloadSettingsPatch() {
    if (!state.settings.download || !state.settings.downloadDraft) return {}
    const saved = state.settings.download
    const draft = state.settings.downloadDraft
    const patch = {}
    if (draft.autoSync !== saved.autoSync) patch.autoSync = draft.autoSync
    for (const field of Object.keys(DOWNLOAD_NUMBER_SETTINGS)) {
      if (draft[field].trim() !== String(saved[field])) {
        patch[field] = draft[field].trim() === '' ? Number.NaN : Number(draft[field])
      }
    }
    return patch
  }

  function settingsHasOverrides() {
    return state.settings.download?.overridden === true || (state.settings.models !== null
      && SETTINGS_MODEL_ORDER.some(model => state.settings.models[model].overridden.length > 0))
  }

  function updateSettingsSaveButtons() {
    const disabled = settingsBusy() || !settingsDirty()
    for (const button of document.querySelectorAll('.settings-save')) button.disabled = disabled
    const resetDisabled = settingsBusy() || (!settingsDirty() && !settingsHasOverrides())
    for (const button of document.querySelectorAll('[data-action="reset-settings"]')) button.disabled = resetDisabled
  }

  function invalidateSettingsTests(model) {
    const invalidatedTests = model === 'chat' ? ['chat', 'translate'] : [model]
    for (const invalidated of invalidatedTests) {
      delete state.settings.tests[invalidated]
      const testStatus = document.getElementById(`settings-test-status-${invalidated}`)
      if (testStatus) testStatus.innerHTML = ''
    }
  }

  function changeTtsProvider(provider) {
    if (!TTS_PROVIDER_PRESETS[provider] || !state.settings.drafts || settingsBusy()) return
    const current = state.settings.drafts.tts.provider
    if (current === provider) return
    state.settings.ttsProviderDrafts.set(current, { ...state.settings.drafts.tts })
    const cached = state.settings.ttsProviderDrafts.get(provider)
    state.settings.drafts.tts = cached
      ? { ...cached, provider }
      : { ...state.settings.drafts.tts, ...TTS_PROVIDER_PRESETS[provider], provider, apiKey: '' }
    state.settings.formError = null
    invalidateSettingsTests('tts')
    render({ key: 'settings-tts-provider' })
  }

  function changeAsrType(type) {
    if (!ASR_TYPES.includes(type) || !state.settings.drafts || settingsBusy()) return
    const draft = state.settings.drafts.asr
    if (draft.type === type) return
    // The deployed name is typed by the user; a model still named after a type
    // simply follows the new selection, while custom deployment names are kept.
    const model = draft.model.trim()
    if (model === '' || ASR_TYPES.includes(model)) draft.model = type
    draft.type = type
    state.settings.formError = null
    invalidateSettingsTests('asr')
    render({ key: 'settings-asr-type' })
  }

  function visibleSettingsFields(model) {
    if (model === 'tts' && state.settings.drafts.tts.provider !== 'mimo') {
      return SETTINGS_FIELDS[model].filter(field => field !== 'stylePrompt')
    }
    return SETTINGS_FIELDS[model]
  }

  function renderSettingsField(model, field) {
    const id = `settings-${model}-${field}`
    const value = state.settings.drafts[model][field]
    const secret = field === 'apiKey'
    const multiline = ['prompt', 'systemPrompt', 'chapterSystemPrompt', 'mindmapSystemPrompt', 'questionSystemPrompt', 'userPrompt', 'stylePrompt'].includes(field)
    const labelKey = model === 'chat' && field === 'systemPrompt' ? 'settings.summarySystemPrompt' : `settings.${field}`
    const examples = { chat: 'gpt-4o-mini', translate: 'gpt-4o-mini', tts: 'tts-1' }
    const ttsProvider = model === 'tts' ? state.settings.drafts.tts.provider : null
    let placeholder = ''
    if (field === 'baseUrl') placeholder = ttsProvider === 'mimo' ? TTS_PROVIDER_PRESETS.mimo.baseUrl : 'https://api.openai.com/v1'
    if (field === 'model') placeholder = ttsProvider === 'mimo' ? TTS_PROVIDER_PRESETS.mimo.model : model === 'asr' ? state.settings.drafts.asr.type : examples[model]
    if (field === 'voice') placeholder = ttsProvider === 'mimo' ? 'Chloe' : 'alloy'
    if (field === 'responseFormat') placeholder = 'verbose_json / json'
    const providerChanged = model === 'tts'
      && state.settings.drafts.tts.provider !== state.settings.models.tts.values.provider
    if (secret) placeholder = t(!providerChanged && state.settings.models[model].apiKeySet ? 'settings.apiKeyReplace' : 'settings.apiKeyPlaceholder')
    if (model === 'tts' && field === 'voice' && ttsProvider === 'mimo') {
      const voices = MIMO_VOICES.includes(value) || !value ? MIMO_VOICES : [...MIMO_VOICES, value]
      return `
        <div class="settings-field settings-field-voice">
          <label class="field-label" for="${id}">${escapeHtml(t('settings.voice'))}</label>
          <select id="${id}" class="settings-input" data-setting-model="${model}" data-setting-field="${field}" data-focus="${id}">
            ${voices.map(voice => `<option value="${escapeHtml(voice)}"${value === voice ? ' selected' : ''}>${escapeHtml(voice)}</option>`).join('')}
          </select>
        </div>
      `
    }
    if (field === 'type') {
      return `
        <div class="settings-field settings-field-type">
          <label class="field-label" for="${id}">${escapeHtml(t('settings.asrType'))}</label>
          <select id="${id}" class="settings-input" data-setting-model="${model}" data-setting-field="${field}" data-focus="${id}">
            ${ASR_TYPES.map(option => `<option value="${option}"${value === option ? ' selected' : ''}>${escapeHtml(t(option === ASR_DIARIZE_TYPE ? 'settings.asrTypeMoss' : 'settings.asrTypeWhisper'))}</option>`).join('')}
          </select>
        </div>
      `
    }
    if (field === 'provider') {
      return `
        <div class="settings-field settings-field-provider">
          <label class="field-label" for="${id}">${escapeHtml(t('settings.provider'))}</label>
          <select id="${id}" class="settings-input" data-setting-model="${model}" data-setting-field="${field}" data-focus="${id}">
            ${['mimo', 'openai'].map(option => `<option value="${option}"${value === option ? ' selected' : ''}>${escapeHtml(t(option === 'mimo' ? 'settings.providerMimo' : 'settings.providerOpenAI'))}</option>`).join('')}
          </select>
        </div>
      `
    }
    const shared = `id="${id}" class="settings-input${multiline ? ' settings-textarea' : ''}" data-setting-model="${model}" data-setting-field="${field}" data-focus="${id}" maxlength="${SETTINGS_FIELD_LIMITS[field]}" spellcheck="false"${placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : ''}`
    const control = multiline
      ? `<textarea ${shared} rows="${field === 'prompt' ? 3 : 4}">${escapeHtml(value)}</textarea>`
      : `<input ${shared} type="${secret ? 'password' : field === 'baseUrl' ? 'url' : 'text'}"${field === 'baseUrl' ? ' inputmode="url"' : ''} autocomplete="${secret ? 'new-password' : 'off'}" autocapitalize="none" value="${escapeHtml(value)}">`
    return `
      <div class="settings-field settings-field-${field}">
        <label class="field-label" for="${id}">${escapeHtml(t(labelKey))}</label>
        ${control}
      </div>
    `
  }

  function renderSettingsTestStatus(model) {
    if (state.settings.testing === model) {
      return `<p class="settings-test-running" role="status"><span class="spinner settings-spinner" aria-hidden="true"></span>${escapeHtml(t('settings.testing'))}</p>`
    }
    const result = state.settings.tests[model]
    if (!result) return ''
    if (result.status === 'success') {
      return `<p class="settings-test-success" role="status">${escapeHtml(t('settings.testSuccess'))}</p>`
    }
    return `<p class="inline-error" role="alert">${escapeHtml(errorText(result.error))}</p>`
  }

  function renderSettingsActions(scope) {
    const busy = settingsBusy()
    const dirty = settingsDirty()
    return `
      <div class="settings-card-actions">
        <button type="submit" class="btn btn-primary settings-save" data-focus="settings-save-${scope}"${busy || !dirty ? ' disabled' : ''}>${escapeHtml(state.settings.saving ? t('settings.saving') : t('settings.save'))}</button>
        <button type="button" class="btn btn-ghost" id="settings-reset-${scope}" data-action="reset-settings" data-focus="settings-reset-${scope}"${busy || (!dirty && !settingsHasOverrides()) ? ' disabled' : ''}>${escapeHtml(t('settings.reset'))}</button>
      </div>
    `
  }

  function renderSettingsCard(model) {
    const busy = settingsBusy()
    const fields = visibleSettingsFields(model)
    const promptFields = model === 'chat' ? ['systemPrompt', 'chapterSystemPrompt', 'mindmapSystemPrompt', 'questionSystemPrompt'] : []
    const baseFields = fields.filter(field => !promptFields.includes(field))
    return `
      <section class="card settings-card" aria-labelledby="settings-${model}-title">
        <div class="settings-card-head">
          <div class="settings-card-heading">
            <div class="settings-title-row">
              <h2 class="section-title" id="settings-${model}-title">${escapeHtml(t(`settings.${model}.title`))}</h2>
            </div>
          </div>
          ${renderSettingsActions(model)}
        </div>
        <fieldset class="settings-fields"${busy ? ' disabled' : ''}>
          <div class="settings-grid">
            ${baseFields.map(field => renderSettingsField(model, field)).join('')}
          </div>
          ${promptFields.length > 0 ? `
            <div class="settings-prompt-groups">
              ${promptFields.map(field => `
                <section class="settings-prompt-group" aria-labelledby="settings-prompt-group-${field}">
                  <h3 class="settings-prompt-heading" id="settings-prompt-group-${field}">${escapeHtml(t(`settings.promptGroup.${field}`))}</h3>
                  ${renderSettingsField(model, field)}
                </section>
              `).join('')}
            </div>
          ` : ''}
          <div class="settings-card-footer">
            <button type="button" class="btn btn-secondary" data-action="test-settings" data-model="${model}" data-focus="settings-test-${model}"${busy ? ' disabled' : ''}>
              ${escapeHtml(state.settings.testing === model ? t('settings.testing') : t('settings.test'))}
            </button>
          </div>
          <div class="settings-test-status" id="settings-test-status-${model}">${renderSettingsTestStatus(model)}</div>
        </fieldset>
      </section>
    `
  }

  function renderDownloadNumberSetting(field) {
    const id = `download-${field.replace(/[A-Z]/g, character => `-${character.toLowerCase()}`)}`
    const limits = DOWNLOAD_NUMBER_SETTINGS[field]
    const step = field === 'metadataTimeoutMs' ? 1000 : 1
    return `
      <div class="settings-field">
        <label class="field-label" for="${id}">${escapeHtml(t(`settings.download.${field}`))}</label>
        <input
          id="${id}"
          class="settings-input"
          type="number"
          min="${limits.minimum}"
          max="${limits.maximum}"
          step="${step}"
          inputmode="numeric"
          data-download-setting="${field}"
          data-focus="${id}"
          value="${escapeHtml(state.settings.downloadDraft[field])}"
        >
      </div>
    `
  }

  function renderDownloadSettings() {
    return `
      <section class="card settings-card" aria-labelledby="settings-download-title">
        <div class="settings-card-head">
          <div class="settings-card-heading">
            <div class="settings-title-row">
              <h2 class="section-title" id="settings-download-title">${escapeHtml(t('settings.download.title'))}</h2>
            </div>
          </div>
          ${renderSettingsActions('download')}
        </div>
        <fieldset class="settings-fields"${settingsBusy() ? ' disabled' : ''}>
          <div class="settings-grid download-settings-grid">
            ${Object.keys(DOWNLOAD_NUMBER_SETTINGS).map(renderDownloadNumberSetting).join('')}
            <div class="settings-field download-sync-setting">
              <div class="download-setting-row">
                <input
                  id="download-auto-sync"
                  class="checkbox"
                  type="checkbox"
                  data-focus="download-auto-sync"
                  ${state.settings.downloadDraft.autoSync ? 'checked' : ''}
                >
                <label class="field-label" for="download-auto-sync">${escapeHtml(t('settings.download.autoSync'))}</label>
              </div>
            </div>
          </div>
        </fieldset>
      </section>
    `
  }

  function renderSettingsSectionTabs() {
    return `
      <div class="tabs section-tabs-vertical settings-section-tabs" role="tablist" aria-label="${escapeHtml(t('settings.sectionsLabel'))}">
        ${SETTINGS_SECTION_ORDER.map(section => {
          const selected = state.settings.section === section
          return `
            <button
              type="button"
              class="tab"
              id="settings-tab-${section}"
              role="tab"
              aria-selected="${selected ? 'true' : 'false'}"
              aria-controls="settings-section-panel"
              tabindex="${selected ? '0' : '-1'}"
              data-action="settings-section"
              data-settings-section="${section}"
              data-focus="settings-section-${section}"
            >${escapeHtml(t(`settings.${section}.tab`))}</button>
          `
        }).join('')}
      </div>
    `
  }

  function renderSettingsTab() {
    if (state.settings.status === 'idle' || state.settings.status === 'loading') {
      return `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>${escapeHtml(t('settings.loading'))}</p>
        </div>
      `
    }
    if (state.settings.status === 'error' || !state.settings.drafts) {
      return `
        <div class="state" role="alert">
          <span class="state-icon">${ICONS.summary}</span>
          <h2>${escapeHtml(t('settings.loadFailed'))}</h2>
          <p>${escapeHtml(errorText(state.settings.error))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-settings">${escapeHtml(t('common.retry'))}</button>
        </div>
      `
    }
    return `
      <form id="settings-form" class="settings-form" novalidate>
        ${state.settings.formError ? `<p class="inline-error settings-form-error" role="alert">${escapeHtml(messageText(state.settings.formError))}</p>` : ''}
        <div class="section-layout">
          ${renderSettingsSectionTabs()}
          <div class="section-panel" id="settings-section-panel" role="tabpanel" aria-labelledby="settings-tab-${state.settings.section}">
            ${state.settings.section === 'download'
              ? renderDownloadSettings()
              : SETTINGS_MODEL_ORDER.map(renderSettingsCard).join('')}
          </div>
        </div>
      </form>
    `
  }

  function switchSettingsSection(next) {
    if (!SETTINGS_SECTION_ORDER.includes(next) || next === state.settings.section || settingsBusy()) return
    state.settings.section = next
    saveTabPreferences()
    state.settings.formError = null
    render({ key: `settings-section-${next}` })
  }

  async function loadSettings() {
    if (state.settings.status === 'loading' || state.settings.status === 'ready') return
    state.settings.status = 'loading'
    state.settings.error = null
    if (state.tab === 'settings') render()
    try {
      const data = await api('/settings')
      installSettingsSnapshot(data)
      state.settings.status = 'ready'
    } catch (error) {
      state.settings.status = 'error'
      state.settings.error = error
    }
    if (state.tab === 'settings') render()
  }

  function validateSettings(models, download = {}) {
    for (const [model, changed] of Object.entries(models)) {
      const values = state.settings.drafts[model]
      const baseUrl = values.baseUrl.trim()
      if (Object.hasOwn(changed, 'baseUrl') && baseUrl) {
        let parsed
        try { parsed = new URL(baseUrl) } catch { parsed = null }
        if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
          return { error: message('settings.invalidUrl'), focus: `settings-${model}-baseUrl`, section: 'models' }
        }
      }
      if (model === 'chat' && Object.hasOwn(changed, 'userPrompt')
        && values.userPrompt.trim() && !values.userPrompt.includes('{{transcript}}')) {
        return { error: message('settings.userPromptRequired'), focus: 'settings-chat-userPrompt', section: 'models' }
      }
    }
    for (const [field, limits] of Object.entries(DOWNLOAD_NUMBER_SETTINGS)) {
      if (!Object.hasOwn(download, field)) continue
      const value = download[field]
      if (!Number.isInteger(value) || value < limits.minimum || value > limits.maximum) {
        const id = `download-${field.replace(/[A-Z]/g, character => `-${character.toLowerCase()}`)}`
        return {
          error: message('settings.download.invalidNumber', { min: limits.minimum, max: limits.maximum }),
          focus: id,
          section: 'download',
        }
      }
    }
    return null
  }

  async function saveSettings(focusKey) {
    if (settingsBusy() || !settingsDirty()) return
    const saveFocus = typeof focusKey === 'string' && focusKey.startsWith('settings-save-')
      ? focusKey
      : 'settings-save-download'
    const models = settingsPatch()
    const download = downloadSettingsPatch()
    const invalid = validateSettings(models, download)
    if (invalid) {
      if (state.settings.section !== invalid.section) {
        state.settings.section = invalid.section
        saveTabPreferences()
      }
      state.settings.formError = invalid.error
      render({ key: invalid.focus, selection: 'end' })
      return
    }
    state.settings.saving = true
    state.settings.formError = null
    clearNotice()
    render({ key: saveFocus })
    try {
      const payload = {}
      if (Object.keys(models).length > 0) payload.models = models
      if (Object.keys(download).length > 0) payload.download = download
      const data = await api('/settings', putJson(payload))
      installSettingsSnapshot(data)
      state.settings.tests = {}
      applyNotice('success', message('settings.saved'))
    } catch (error) {
      state.settings.formError = errorMessage(error)
    } finally {
      state.settings.saving = false
      if (state.tab === 'settings') render({ key: saveFocus })
      else renderChrome()
    }
  }

  async function testSettingsModel(model) {
    if (!SETTINGS_MODEL_ORDER.includes(model) || settingsBusy()) return
    const values = { ...state.settings.drafts[model] }
    const invalid = validateSettings({ [model]: values })
    if (invalid) {
      state.settings.formError = invalid.error
      render({ key: invalid.focus, selection: 'end' })
      return
    }
    state.settings.testing = model
    state.settings.formError = null
    delete state.settings.tests[model]
    clearNotice()
    render({ key: `settings-test-${model}` })
    try {
      await api('/settings/test', postJson({
        model,
        values,
        ...(model === 'translate' ? { chatValues: { ...state.settings.drafts.chat } } : {}),
      }))
      state.settings.tests[model] = { status: 'success' }
      if (state.tab !== 'settings') applyNotice('success', message('settings.testSuccess'))
    } catch (error) {
      state.settings.tests[model] = { status: 'error', error }
      if (state.tab !== 'settings') applyNotice('error', errorMessage(error))
    } finally {
      state.settings.testing = null
      if (state.tab === 'settings') render({ key: `settings-test-${model}` })
      else renderChrome()
    }
  }

  async function resetSettings(focusKey) {
    if (settingsBusy()) return
    if (typeof focusKey === 'string' && focusKey.startsWith('settings-reset-')) state.settings.resetFocus = focusKey
    state.settings.resetting = true
    state.settings.formError = null
    clearNotice()
    render({ key: state.settings.resetFocus })
    try {
      const data = await api('/settings', { method: 'DELETE' })
      installSettingsSnapshot(data)
      state.settings.tests = {}
      applyNotice('success', message('settings.resetDone'))
    } catch (error) {
      state.settings.formError = errorMessage(error)
    } finally {
      state.settings.resetting = false
      if (state.tab === 'settings') render({ key: state.settings.resetFocus })
      else renderChrome()
    }
  }

  function renderSectionLayout(tabs, panelId, tabId, content) {
    return `
      <div class="section-layout section-layout-wide">
        ${tabs}
        <div class="section-panel" id="${panelId}" role="tabpanel" aria-labelledby="${tabId}">${content}</div>
      </div>
    `
  }

  function renderDownloadSectionTabs() {
    const sections = [
      ['local', 'download.title'],
      ['thirdParty', 'download.thirdPartyTitle'],
    ]
    return `
      <div class="tabs section-tabs-vertical download-section-tabs" role="tablist" aria-label="${escapeHtml(t('nav.download'))}">
        ${sections.map(([value, label]) => {
          const selected = state.downloadSection === value
          return `
            <button
              type="button"
              class="tab"
              id="download-tab-${value}"
              role="tab"
              aria-selected="${selected ? 'true' : 'false'}"
              aria-controls="download-section-panel"
              tabindex="${selected ? '0' : '-1'}"
              data-action="download-section"
              data-download-section="${value}"
              data-focus="download-section-${value}"
            >${escapeHtml(t(label))}</button>
          `
        }).join('')}
      </div>
    `
  }

  function switchDownloadSection(next) {
    if (!DOWNLOAD_SECTION_ORDER.includes(next) || next === state.downloadSection) return
    state.downloadSection = next
    saveTabPreferences()
    state.formError = null
    render({ key: `download-section-${next}` })
  }

  function renderDownloadTab() {
    const errorId = state.formError ? 'form-error' : ''
    const describedBy = errorId || ''
    const orderedJobs = [...state.jobs].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    const activeJobs = orderedJobs.filter(job => job.status === 'queued' || job.status === 'running')
    const failedJobs = orderedJobs.filter(job => job.status === 'error')
    const formHtml = `
      <div class="card">
        <h2 class="section-title">${escapeHtml(t('download.title'))}</h2>
        <form class="form" id="download-form" novalidate>
          <label class="field-label" for="video-url">${escapeHtml(t('download.supported'))}</label>
          <div class="form-row">
            <input
              id="video-url"
              class="url-input"
              data-focus="url-input"
              type="url"
              inputmode="url"
              autocomplete="off"
              spellcheck="false"
              placeholder="${escapeHtml(t('download.urlPlaceholder'))}"
              value="${escapeHtml(state.url)}"
              aria-invalid="${state.formError ? 'true' : 'false'}"
              ${describedBy ? `aria-describedby="${describedBy}"` : ''}
            >
            <div class="download-actions">
              <button type="submit" value="video" class="btn btn-primary download-btn" data-focus="download-button"${state.submitting ? ' disabled' : ''}>${state.submitting === 'video' ? escapeHtml(t('download.submitting')) : escapeHtml(t('download.submitVideo'))}</button>
              <button type="submit" value="audio" class="btn btn-secondary download-btn" data-focus="audio-button" title="${escapeHtml(t('download.audioTitle'))}"${state.submitting ? ' disabled' : ''}>${state.submitting === 'audio' ? escapeHtml(t('download.submitting')) : escapeHtml(t('download.submitAudio'))}</button>
            </div>
          </div>
          <fieldset class="download-options"${state.submitting ? ' disabled' : ''}>
            <legend class="field-label">${escapeHtml(t('download.optionsTitle'))}</legend>
            <div class="download-option-grid">
              <div class="download-option">
                <label class="field-label" for="video-resolution">${escapeHtml(t('download.videoResolution'))}</label>
                <select id="video-resolution" class="settings-input download-select" data-focus="video-resolution" data-download-option="resolution">
                  ${DOWNLOAD_VIDEO_RESOLUTIONS.map(value => {
                    const label = value === 'best'
                      ? t('download.resolutionBest')
                      : `${value}p${value === '2160' ? ' (4K)' : value === '1440' ? ' (2K)' : ''}`
                    return `<option value="${value}"${state.videoResolution === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
                  }).join('')}
                </select>
              </div>
              <div class="download-option">
                <label class="field-label" for="audio-quality">${escapeHtml(t('download.audioQuality'))}</label>
                <select id="audio-quality" class="settings-input download-select" data-focus="audio-quality" data-download-option="audioQuality">
                  ${DOWNLOAD_AUDIO_QUALITIES.map(value => {
                    const label = value === '0' ? t('download.audioQualityBest') : `${value.slice(0, -1)} kbps`
                    return `<option value="${value}"${state.audioQuality === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
                  }).join('')}
                </select>
              </div>
            </div>
          </fieldset>
          ${state.formError
            ? `<p id="form-error" class="inline-error" role="alert">${escapeHtml(messageText(state.formError))}</p>`
            : ''}
        </form>
      </div>
    `
    const thirdPartyHtml = `
      <section class="card third-party-card" aria-labelledby="third-party-download-title">
        <h2 class="section-title third-party-title" id="third-party-download-title">${escapeHtml(t('download.thirdPartyTitle'))}</h2>
        <form class="form third-party-form" id="third-party-download-form" novalidate>
          <label class="field-label" for="third-party-video-url">${escapeHtml(t('download.thirdPartyUrlLabel'))}</label>
          <div class="form-row">
            <input
              id="third-party-video-url"
              class="url-input"
              data-focus="third-party-url-input"
              type="url"
              inputmode="url"
              autocomplete="off"
              spellcheck="false"
              placeholder="${escapeHtml(t('download.thirdPartyUrlPlaceholder'))}"
              value="${escapeHtml(state.thirdPartyUrl)}"
            >
            <div class="download-actions">
              <button type="submit" value="video" class="btn btn-primary download-btn" data-focus="third-party-download-button">${escapeHtml(t('download.submitVideo'))}</button>
              <button type="submit" value="audio" class="btn btn-secondary download-btn" data-focus="third-party-audio-button" title="${escapeHtml(t('download.audioTitle'))}">${escapeHtml(t('download.submitAudio'))}</button>
            </div>
          </div>
        </form>
      </section>
    `
    const activeHtml = activeJobs.length > 0
      ? `
        <section class="jobs" aria-label="${escapeHtml(t('download.jobsLabel'))}">
          <h2 class="section-title">${escapeHtml(t('download.jobsLabel'))}</h2>
          ${activeJobs.map(renderJob).join('')}
        </section>
      `
      : ''
    const failedHtml = failedJobs.length > 0
      ? `
        <section class="failures" aria-label="${escapeHtml(t('download.failuresLabel'))}">
          ${failedJobs.map(renderFailedJob).join('')}
        </section>
      `
      : ''
    const content = state.downloadSection === 'thirdParty'
      ? thirdPartyHtml
      : `${formHtml}${activeHtml}${failedHtml}`
    return renderSectionLayout(
      renderDownloadSectionTabs(),
      'download-section-panel',
      `download-tab-${state.downloadSection}`,
      content,
    )
  }

  function renderJob(job) {
    const title = mediaTitle(job)
    const percent = Math.max(0, Math.min(100, Number(job.progress) || 0))
    const unfinished = job.phase === 'queued' || job.phase === 'metadata' || job.phase === 'retrying'
    const indeterminate = unfinished || percent <= 0
    const progressValue = indeterminate ? '' : ` value="${Math.round(percent)}"`
    const percentLabel = indeterminate ? '' : `<span class="job-percent" aria-hidden="true">${Math.round(percent)}%</span>`
    const phase = job.phase === 'retrying'
      ? t('phase.retrying', { attempt: job.retryAttempt, limit: job.retryLimit })
      : phaseLabel(job.phase)
    return `
      <div class="job">
        <div class="job-head">
          <div class="job-title-wrap">
            <span class="job-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
            <span class="job-phase">${escapeHtml(phase)}</span>
          </div>
          ${percentLabel}
        </div>
        <progress
          class="progress"
          max="100"${progressValue}
          aria-label="${escapeHtml(t('download.progress', { title }))}"
        ></progress>
      </div>
    `
  }

  function renderFailedJob(job) {
    const title = mediaTitle(job)
    const retrying = state.retryingId === job.id
    return `
      <div class="error-card">
        <div class="error-main">
          <span class="error-head">${ICONS.error}<strong>${escapeHtml(t('download.failed'))}</strong></span>
          <p class="error-title">${escapeHtml(title)}</p>
          <p class="inline-error" role="alert">${escapeHtml(errorText(job.error))}</p>
        </div>
        <div class="error-actions">
          <button
            type="button"
            class="btn btn-secondary btn-small"
            data-action="retry-job"
            data-job-id="${escapeHtml(job.id)}"
            ${retrying ? 'disabled' : ''}
          >${retrying ? escapeHtml(t('download.retrying')) : escapeHtml(t('common.retry'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-small"
            data-action="dismiss-job"
            data-job-id="${escapeHtml(job.id)}"
            ${retrying ? 'disabled' : ''}
          >${escapeHtml(t('download.dismiss'))}</button>
        </div>
      </div>
    `
  }

  function renderLibraryTypeTabs() {
    const videoCount = state.videos.filter(video => video.type !== 'audio').length
    const audioCount = state.videos.length - videoCount
    return `
      <div class="tabs section-tabs-vertical library-type-tabs" role="tablist" aria-label="${escapeHtml(t('library.typeLabel'))}">
        ${['video', 'audio'].map(type => {
          const selected = state.libraryType === type
          const label = t(type === 'video' ? 'common.video' : 'common.audio')
          const count = type === 'video' ? videoCount : audioCount
          return `
            <button
              type="button"
              class="tab"
              id="library-tab-${type}"
              role="tab"
              aria-selected="${selected ? 'true' : 'false'}"
              aria-controls="library-panel"
              tabindex="${selected ? '0' : '-1'}"
              data-action="library-type"
              data-library-type="${type}"
              data-focus="library-type-${type}"
            >${escapeHtml(label)}<span class="tab-count">${count}</span></button>
          `
        }).join('')}
      </div>
    `
  }

  function renderLibraryTab() {
    if (state.videosStatus === 'loading' && state.videos.length === 0) {
      return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>${escapeHtml(t('library.loading'))}</p>
        </div>
      `)
    }
    if (state.videosStatus === 'error' && state.videos.length === 0) {
      return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
        <div class="state" role="alert">
          <span class="state-icon">${ICONS.film}</span>
          <h2>${escapeHtml(t('library.loadFailed'))}</h2>
          <p>${escapeHtml(errorText(state.videosError))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-load">${escapeHtml(t('common.retry'))}</button>
        </div>
      `)
    }
    if (state.videos.length === 0) {
      return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
        <div class="state">
          <span class="state-icon">${ICONS.film}</span>
          <h2>${escapeHtml(t('library.emptyTitle'))}</h2>
          <p>${escapeHtml(t('library.emptyBody'))}</p>
          <button type="button" class="btn btn-primary" data-action="go-download" data-focus="go-download">${escapeHtml(t('library.goDownload'))}</button>
        </div>
      `)
    }

    const errorBanner = state.videosStatus === 'error'
      ? `
        <div class="notice notice-error" role="alert">
          <span>${escapeHtml(errorText(state.videosError))}</span>
          <button type="button" class="btn btn-secondary btn-small notice-action" data-action="refresh-library">${escapeHtml(t('common.retry'))}</button>
        </div>
      `
      : ''
    const items = libraryVideos()
    if (items.length === 0) {
      const label = t(state.libraryType === 'video' ? 'search.typeVideo' : 'search.typeAudio')
      return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
        ${errorBanner}
        <div class="state">
          <span class="state-icon">${ICONS.film}</span>
          <h2>${escapeHtml(t('library.noneTitle', { type: label }))}</h2>
          <p>${escapeHtml(t('library.noneBody', { type: label }))}</p>
          <button type="button" class="btn btn-primary" data-action="go-download" data-focus="go-download">${escapeHtml(t('library.goDownload'))}</button>
        </div>
      `)
    }
    const selectedCount = selectedLibraryIds().length
    const playing = items.find(video => video.id === state.playingId) ?? null
    const summaryPanel = state.summary && items.some(video => video.id === state.summary.id && (!playing || video.id === playing.id))
      ? renderSummaryPanel()
      : ''
    const dubPanel = state.dub && items.some(video => video.id === state.dub.id && (!playing || video.id === playing.id))
      ? renderDubPanel()
      : ''
    // The detail page shows only the playing item: media on top, analysis modules below.
    if (playing) {
      return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
        ${errorBanner}
        ${renderPlayer(playing)}
        ${dubPanel}
      `)
    }
    const summarizing = summaryBusy()
    const converting = state.libraryType === 'video' && state.convertingId !== null
    const dubbing = dubBusy()
    const confirm = state.confirmDelete
      ? `
        <div
          class="confirm"
          data-focus="delete-confirm"
          role="group"
          tabindex="-1"
          aria-labelledby="confirm-title"
          aria-describedby="confirm-body"
        >
          <div class="confirm-text">
            <strong id="confirm-title">${escapeHtml(t('library.confirmTitle', { count: selectedCount }))}</strong>
            <p id="confirm-body">${escapeHtml(t('library.confirmBody'))}</p>
          </div>
          <div class="confirm-actions">
            <button type="button" class="btn btn-secondary btn-small" data-action="cancel-delete"${state.deleting ? ' disabled' : ''}>${escapeHtml(t('common.cancel'))}</button>
            <button type="button" class="btn btn-danger-filled btn-small" data-action="confirm-delete"${state.deleting ? ' disabled' : ''}>
              ${state.deleting ? escapeHtml(t('library.deleting')) : escapeHtml(t('common.delete'))}
            </button>
          </div>
        </div>
      `
      : ''
    return renderSectionLayout(renderLibraryTypeTabs(), 'library-panel', `library-tab-${state.libraryType}`, `
      ${errorBanner}
      <div class="library-head">
        <div class="library-head-main">
          <h2 class="section-title">${escapeHtml(t('library.downloaded'))}</h2>
        </div>
        <div class="toolbar">
          <label class="check-label">
            <input
              id="select-all"
              class="checkbox"
              data-focus="select-all"
              type="checkbox"
              ${allSelected() ? 'checked' : ''}
              ${state.deleting ? 'disabled' : ''}
            >
            <span>${escapeHtml(t('library.selectAll'))}</span>
          </label>
          <span class="selected-count" aria-live="polite">${escapeHtml(t('library.selectedCount', { count: selectedCount }))}</span>
          <button type="button" class="btn btn-primary btn-small" data-action="upload-selected" data-focus="upload-selected"
            ${!selectedCount || state.uploadProgress || state.deleting || state.confirmDelete || summarizing || converting || dubbing ? 'disabled' : ''}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-7 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/></svg>
            ${escapeHtml(messageText(state.uploadProgress) || t('library.upload'))}
          </button>
          ${state.libraryType === 'video' ? `
            <button
              type="button"
              class="btn btn-secondary btn-small"
              data-action="convert-audio"
              data-focus="convert-audio"
              title="${escapeHtml(t('library.convertTitle'))}"
              aria-busy="${converting ? 'true' : 'false'}"
              ${selectedCount !== 1 || state.uploadProgress || state.deleting || state.confirmDelete || converting || dubbing ? 'disabled' : ''}
            >${converting ? escapeHtml(t('library.converting')) : escapeHtml(t('library.convert'))}</button>
          ` : ''}
          <button
            type="button"
            class="btn btn-secondary btn-small"
            data-action="summarize-selected"
            data-focus="summarize-selected"
            title="${escapeHtml(t('library.recognitionTitle'))}"
            aria-busy="${summarizing ? 'true' : 'false'}"
            ${selectedCount !== 1 || state.uploadProgress || state.deleting || state.confirmDelete || summarizing || dubbing ? 'disabled' : ''}
          >${state.summary?.phase === 'loading' ? escapeHtml(t('library.loadingShort')) : state.summary?.phase === 'transcribing' ? escapeHtml(t('library.transcribingShort')) : state.summary?.phase === 'summarizing' ? escapeHtml(t('library.summarizingShort')) : state.summary?.phase === 'chapters' ? escapeHtml(t('library.chaptersShort')) : state.summary?.phase === 'mindmap' ? escapeHtml(t('library.mindmapShort')) : escapeHtml(t('library.recognition'))}</button>
          <button
            type="button"
            class="btn btn-secondary btn-small"
            data-action="dub-selected"
            data-focus="dub-selected"
            title="${escapeHtml(t('library.dubTitle'))}"
            aria-busy="${dubbing ? 'true' : 'false'}"
            ${selectedCount !== 1 || state.uploadProgress || state.deleting || state.confirmDelete || summarizing || converting || dubbing ? 'disabled' : ''}
          >${dubbing ? escapeHtml(t('library.dubbingShort')) : escapeHtml(t('library.dub'))}</button>
          <button
            type="button"
            class="btn btn-danger btn-small"
            data-action="delete-selected"
            data-focus="delete-selected"
            ${selectedCount === 0 || state.deleting || state.uploadProgress || summarizing || converting || dubbing ? 'disabled' : ''}
          >${ICONS.trash}${escapeHtml(t('library.deleteSelected'))}</button>
        </div>
      </div>
      ${confirm}
      <div class="library-workspace">
        <div class="library-list">${items.map(renderVideoCard).join('')}</div>
      </div>
      ${summaryPanel}
      ${dubPanel}
    `)
  }

  function subtitleClock(seconds) {
    if (!Number.isFinite(seconds)) return ''
    const total = Math.round(Math.max(0, seconds))
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const remainder = total % 60
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
  }

  function subtitleStamp(start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return ''
    return `[${subtitleClock(start)} - ${subtitleClock(end)}]:`
  }

  function renderMediaTab() {
    if (state.tab === 'search' && state.playingId !== null) {
      const playing = state.videos.find(video => video.id === state.playingId)
      if (playing) {
        return renderPlayer(playing)
      }
    }
    return state.tab === 'search' ? renderSearchTab() : renderLibraryTab()
  }

  function renderSearchTab() {
    const search = state.search
    return `
      <div class="card">
        <h2 class="section-title">${escapeHtml(t('search.title'))}</h2>
        <form class="form" id="search-form" role="search" novalidate>
          <label class="field-label" for="search-input">${escapeHtml(t('search.fieldLabel'))}</label>
          <div class="form-row">
            <input
              id="search-input"
              class="url-input"
              data-focus="search-input"
              type="search"
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="search"
              maxlength="100"
              placeholder="${escapeHtml(t('search.placeholder'))}"
              value="${escapeHtml(search.query)}"
            >
            <button type="submit" class="btn btn-primary search-submit" data-focus="search-button">${escapeHtml(t('search.submit'))}</button>
          </div>
        </form>
        <div class="tabs search-type-tabs" role="tablist" aria-label="${escapeHtml(t('search.scopeLabel'))}">
          ${SEARCH_TYPES.map(([value, labelKey]) => `
            <button
              type="button"
              class="tab"
              id="search-type-${value}"
              role="tab"
              aria-selected="${search.type === value ? 'true' : 'false'}"
              aria-controls="search-results"
              tabindex="${search.type === value ? '0' : '-1'}"
              data-action="search-type"
              data-search-type="${value}"
              data-focus="search-type-${value}"
            >${escapeHtml(t(labelKey))}</button>
          `).join('')}
        </div>
      </div>
      ${renderSearchResults()}
    `
  }

  function searchStatusText() {
    const search = state.search
    if (search.status === 'loading') return t('search.searching')
    if (search.results.length === 0) return t('search.statusNoResults', { query: search.submitted })
    return `${t('search.statusResults', { total: search.total })}${search.truncated ? t('search.statusTruncated', { count: search.results.length }) : ''}`
  }

  function renderSearchResults() {
    const search = state.search
    const loading = search.status === 'loading'
    if (search.status === 'error') {
      return `
        <div class="state" role="alert">
          <span class="state-icon">${ICONS.search}</span>
          <h2>${escapeHtml(t('search.failed'))}</h2>
          <p>${escapeHtml(errorText(search.error))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-search" data-focus="retry-search">${escapeHtml(t('common.retry'))}</button>
        </div>
      `
    }
    if (loading && (search.results === null || search.results.length === 0)) {
      return `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>${escapeHtml(t('search.searching'))}</p>
        </div>
      `
    }
    if (search.results === null) {
      return `
        <div class="state">
          <span class="state-icon">${ICONS.search}</span>
          <h2>${escapeHtml(t('search.emptyTitle'))}</h2>
          <p>${escapeHtml(t('search.emptyBody'))}</p>
        </div>
      `
    }
    if (search.results.length === 0) {
      return `
        <div class="state">
          <span class="state-icon">${ICONS.search}</span>
          <h2>${escapeHtml(t('search.noResultsTitle', { query: search.submitted }))}</h2>
          <p>${escapeHtml(t('search.noResultsBody'))}</p>
        </div>
      `
    }
    return `
      <p class="search-status" role="status">
        ${loading ? '<span class="spinner spinner-small" aria-hidden="true"></span>' : ''}
        <span>${escapeHtml(searchStatusText())}</span>
      </p>
      <div class="search-results" id="search-results" role="tabpanel" aria-labelledby="search-type-${search.type}" aria-busy="${loading ? 'true' : 'false'}">
        ${search.results.map(renderSearchResult).join('')}
      </div>
    `
  }

  function renderSearchResult(result) {
    const id = result.id
    const titleText = result.title || result.url || id
    const titleMatch = result.matches.find(match => match.field === 'title')
    const title = titleMatch ? highlightText(titleMatch.text, titleMatch.ranges) : escapeHtml(titleText)
    const created = formatDateTime(result.createdAt)
    const metaParts = [
      `<span class="video-created">${ICONS.calendar}<time datetime="${escapeHtml(result.createdAt)}" title="${escapeHtml(created)}">${escapeHtml(t('media.createdAt', { date: created }))}</time></span>`,
    ]
    if (result.channel) metaParts.push(`<span>${escapeHtml(result.channel)}</span>`)
    if (result.duration !== null && result.duration !== undefined) {
      metaParts.push(`<span>${escapeHtml(formatDuration(result.duration))}</span>`)
    }
    const matches = result.matches.filter(match => match.field !== 'title')
    const counts = result.counts && typeof result.counts === 'object' ? result.counts : {}
    const shown = matches.reduce((total, match) => total + (Number(match.occurrences) || 0), 0)
    const remaining = (Number(counts.subtitle) || 0) + (Number(counts.summary) || 0) - shown
    return `
      <article class="search-result">
        <div class="search-cover">
          ${renderCover(result, t('media.play', { title: titleText }))}
        </div>
        <div class="search-body">
          <div class="search-head">
            <h3 class="search-title">
              <button
                type="button"
                class="video-title-button"
                data-action="play"
                data-video-id="${escapeHtml(id)}"
                data-focus="search-title-${escapeHtml(id)}"
                title="${escapeHtml(titleText)}"
              >${title}</button>
            </h3>
            <span class="search-badge">${escapeHtml(t(result.type === 'audio' ? 'common.audio' : 'common.video'))}</span>
          </div>
          <p class="video-meta">${metaParts.join('')}</p>
          ${matches.length > 0 ? `
            <ul class="search-matches">
              ${matches.map((match, index) => renderSearchMatch(result, match, index)).join('')}
            </ul>
          ` : ''}
          ${remaining > 0 ? `<p class="search-more">${escapeHtml(t('search.moreMatches', { count: remaining }))}</p>` : ''}
        </div>
      </article>
    `
  }

  function renderSearchMatch(result, match, index) {
    const id = result.id
    const subtitle = match.field === 'subtitle'
    const time = subtitle && Number.isFinite(match.start) ? subtitleClock(match.start) : ''
    const action = subtitle ? (time ? t('search.playFrom', { time }) : t('common.play')) : t('search.viewSummary')
    return `
      <li>
        <button
          type="button"
          class="search-match"
          data-action="open-match"
          data-video-id="${escapeHtml(id)}"
          data-match-field="${escapeHtml(match.field)}"
          data-match-start="${Number.isFinite(match.start) ? String(match.start) : ''}"
          data-focus="search-match-${escapeHtml(id)}-${index}"
          title="${escapeHtml(action)}"
        >
          <span class="search-match-field">${escapeHtml(t(subtitle ? 'search.subtitle' : 'search.summary'))}</span>
          ${time ? `<span class="search-match-time">${time}</span>` : ''}
          <span class="search-match-text">${highlightText(match.text, match.ranges)}</span>
        </button>
      </li>
    `
  }

  function renderSubtitles(summary) {
    if (summary.subtitles.length === 0) {
      return `<p class="summary-placeholder">${escapeHtml(t(summary.phase === 'transcribing' ? 'summary.waitingTranscript' : 'summary.noSubtitles'))}</p>`
    }
    return summary.subtitles.map((segment) => {
      const stamp = subtitleStamp(segment.start, segment.end)
      return `
        <p class="subtitle-line">${stamp ? `<span class="subtitle-time">${stamp}</span>` : ''}<span>${escapeHtml(segment.text)}</span></p>
      `
    }).join('')
  }

  function summaryOutput(summary) {
    if (summary.summary) return summary.summary
    if (summary.phase === 'loading') return t('summary.loadingOutput')
    if (summary.phase === 'transcribing') return t('summary.afterTranscribing')
    if (summary.phase === 'summarizing') return t('summary.waitingOutput')
    return t('summary.noSummary')
  }

  function summaryStatusText(summary) {
    if (summary.phase === 'transcribing') return t('summary.statusTranscribing')
    if (summary.phase === 'summarizing') return t('summary.statusSummarizing')
    if (summary.phase === 'chapters') return t('summary.statusChapters')
    if (summary.phase === 'mindmap') return t('summary.statusMindmap')
    if (summary.phase === 'loading') return t('summary.statusLoading')
    return summary.phase === 'done' ? t('summary.statusDone') : t('summary.statusIncomplete')
  }

  function renderSummarySectionContent(summary) {
    const section = summary.section ?? 'subtitles'
    if (section === 'subtitles') {
      return `<div class="player-subtitle-output" id="subtitle-output">${renderSubtitles(summary)}</div>`
    }
    if (section === 'summary') {
      if (!summary.summary.trim()) {
        return `<p class="summary-placeholder">${escapeHtml(summaryOutput(summary))}</p>`
      }
      return `<div class="player-summary-output markdown-body" id="summary-output">${renderMarkdown(summary.summary)}</div>`
    }
    if (section === 'chapters') {
      const source = summary.chapterSummary ?? (summary.phase === 'done' ? summary.summary : '')
      if (!source.trim()) {
        const waiting = summary.phase === 'chapters' || summary.phase === 'mindmap'
        const text = waiting ? t('summary.waitingChapters') : t('summary.noChapters')
        return `<p class="summary-placeholder">${escapeHtml(text)}</p>`
        }
      return renderChapters(source)
    }
    if (section === 'question') {
      const ready = summary.phase === 'done' && summary.subtitles.length > 0
      return renderQuestionSection(summary.id, 'summary', ready)
    }
    if (summary.mindmap && summary.mindmap.trim()) return renderMindMapHtml(summary.mindmap)
    if (summary.phase === 'mindmap') {
      return `<p class="summary-placeholder">${escapeHtml(t('summary.waitingMindmap'))}</p>`
    }
    if (summary.phase === 'done' && summary.summary.trim()) return renderMindMap(summary.title, summary.summary)
    return `<p class="summary-placeholder">${escapeHtml(t('summary.noMindmap'))}</p>`
  }

  function renderSummaryAnalysis(summary) {
    const section = summary.section ?? 'subtitles'
    return `
      <section class="player-analysis-workspace summary-analysis-workspace">
        <div class="tabs player-section-tabs" role="tablist" aria-label="${escapeHtml(t('player.analysisLabel'))}">
          ${PLAYER_SECTION_ORDER.map(item => {
            const selected = section === item
            return `
              <button
                type="button"
                class="tab"
                id="summary-section-${item}"
                role="tab"
                aria-selected="${selected ? 'true' : 'false'}"
                aria-controls="summary-analysis-panel"
                tabindex="${selected ? '0' : '-1'}"
                data-action="summary-section"
                data-summary-section="${item}"
                data-focus="summary-section-${item}"
              >${escapeHtml(item === 'question' ? questionTabLabel(summary.type) : t(`player.${item}Tab`))}</button>
            `
          }).join('')}
        </div>
        <div class="player-section-content" id="summary-analysis-panel" role="tabpanel" aria-labelledby="summary-section-${section}">
          ${renderSummarySectionContent(summary)}
        </div>
      </section>
    `
  }

  function updateSummaryAnalysisPanel() {
    if (!state.summary) return
    const panel = document.getElementById('summary-analysis-panel')
    if (!panel) return
    panel.innerHTML = renderSummarySectionContent(state.summary)
    panel.setAttribute('aria-labelledby', `summary-section-${state.summary.section ?? 'subtitles'}`)
  }

  function switchSummarySection(next) {
    if (!state.summary || !PLAYER_SECTION_ORDER.includes(next)) return
    state.summary.section = next
    updateSummaryAnalysisPanel()
    for (const button of document.querySelectorAll('[data-summary-section]')) {
      const selected = button.dataset.summarySection === next
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
    }
    focusByKey(`summary-section-${next}`)
  }

  function renderSummaryPanel() {
    const summary = state.summary
    if (!summary) return ''
    const busy = summaryBusy()
    const status = summaryStatusText(summary)
    return `
      <section class="summary-panel" data-focus="summary-panel" tabindex="-1" aria-labelledby="summary-panel-title">
        <div class="summary-head">
          <div class="summary-heading">
            <h2 class="section-title" id="summary-panel-title">${escapeHtml(t('library.recognition'))}</h2>
            <p class="muted" title="${escapeHtml(summary.title)}">${escapeHtml(summary.title)}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-action="close-summary" data-focus="close-summary">${escapeHtml(t('common.close'))}</button>
        </div>
        <p class="summary-status" id="summary-status" role="status">
          ${busy ? '<span class="spinner spinner-small" aria-hidden="true"></span>' : ''}
          <span class="summary-status-text">${escapeHtml(status)}</span>
        </p>
        <p class="inline-error" id="summary-error" role="alert"${summary.error ? '' : ' hidden'}>${summary.error ? escapeHtml(errorText(summary.error)) : ''}</p>
        ${renderSummaryAnalysis(summary)}
      </section>
    `
  }

  function questionSession(id) {
    let session = state.questions.get(id)
    if (!session) {
      session = { id, messages: [], draft: '', status: 'idle', error: null, run: 0, controller: null }
      state.questions.set(id, session)
    }
    return session
  }

  function resetQuestionSession(id) {
    const session = state.questions.get(id)
    if (!session) return
    session.controller?.abort()
    state.questions.delete(id)
  }

  function questionTabLabel(type) {
    return t(type === 'audio' ? 'player.questionTabAudio' : 'player.questionTabVideo')
  }

  function renderQuestionMessages(session) {
    if (session.messages.length === 0) {
      return `<p class="summary-placeholder">${escapeHtml(t('question.empty'))}</p>`
    }
    return session.messages.map((message, index) => {
      const user = message.role === 'user'
      const pending = !user && session.status === 'asking' && index === session.messages.length - 1 && !message.content.trim()
      const content = user
        ? `<div class="question-content">${escapeHtml(message.content)}</div>`
        : `<div class="question-content markdown-body">${pending
            ? `<p class="question-pending"><span class="spinner spinner-small" aria-hidden="true"></span>${escapeHtml(t('question.answering'))}</p>`
            : renderMarkdown(message.content)}</div>`
      return `
        <div class="question-message question-message-${user ? 'user' : 'assistant'}">
          <span class="question-role">${escapeHtml(t(user ? 'question.you' : 'question.assistant'))}</span>
          ${content}
        </div>
      `
    }).join('')
  }

  function renderQuestionSection(id, scope, ready) {
    if (!ready) {
      return `<p class="summary-placeholder">${escapeHtml(t('question.waitingSubtitles'))}</p>`
    }
    const session = questionSession(id)
    const asking = session.status === 'asking'
    const inputId = `${scope}-question-input`
    const messagesId = `${scope}-question-messages`
    const errorId = `${scope}-question-error`
    const submitId = `${scope}-question-submit`
    return `
      <section class="question-panel" aria-label="${escapeHtml(t('question.title'))}">
        <div class="question-messages" id="${messagesId}" role="log" aria-live="polite">${renderQuestionMessages(session)}</div>
        <p class="inline-error" id="${errorId}" role="alert"${session.error ? '' : ' hidden'}>${session.error ? escapeHtml(errorText(session.error)) : ''}</p>
        <form class="question-form" id="${scope}-question-form" data-question-id="${escapeHtml(id)}">
          <label class="field-label" for="${inputId}">${escapeHtml(t('question.inputLabel'))}</label>
          <div class="question-input-row">
            <input
              id="${inputId}"
              class="settings-input question-input"
              type="text"
              data-question-id="${escapeHtml(id)}"
              data-question-scope="${scope}"
              data-focus="${inputId}"
              maxlength="2000"
              autocomplete="off"
              placeholder="${escapeHtml(t('question.placeholder'))}"
              value="${escapeHtml(session.draft)}"
            >
            <button type="submit" class="btn btn-primary btn-small question-submit" id="${submitId}" data-focus="${submitId}"${asking ? ' disabled' : ''}>${escapeHtml(t(asking ? 'question.asking' : 'question.send'))}</button>
          </div>
        </form>
      </section>
    `
  }

  function updateQuestionScope(scope, session) {
    const messages = document.getElementById(`${scope}-question-messages`)
    if (messages) {
      messages.innerHTML = renderQuestionMessages(session)
      messages.scrollTop = messages.scrollHeight
    }
    const error = document.getElementById(`${scope}-question-error`)
    if (error) {
      error.hidden = !session.error
      error.textContent = session.error ? errorText(session.error) : ''
    }
    const button = document.getElementById(`${scope}-question-submit`)
    const asking = session.status === 'asking'
    if (button) {
      button.disabled = asking
      button.textContent = t(asking ? 'question.asking' : 'question.send')
    }
    const input = document.getElementById(`${scope}-question-input`)
    if (input && input.value !== session.draft) input.value = session.draft
  }

  function updateQuestionViews(id) {
    const session = state.questions.get(id)
    if (!session) return
    if (state.summary?.id === id) updateQuestionScope('summary', session)
    if (state.playingId === id) updateQuestionScope('player', session)
  }

  async function askQuestion(id) {
    const session = questionSession(id)
    if (session.status === 'asking') return
    const question = session.draft.trim()
    if (!question) return
    const history = []
    for (let index = 0; index + 1 < session.messages.length; index += 2) {
      const user = session.messages[index]
      const assistant = session.messages[index + 1]
      if (user?.role === 'user' && assistant?.role === 'assistant' && assistant.content.trim()) {
        history.push({ question: user.content, answer: assistant.content })
      }
    }
    const run = session.run + 1
    session.run = run
    session.error = null
    session.status = 'asking'
    session.draft = ''
    session.messages.push({ role: 'user', content: question })
    session.messages.push({ role: 'assistant', content: '' })
    const controller = new AbortController()
    session.controller = controller
    updateQuestionViews(id)
    try {
      let response
      try {
        response = await fetch(`${API}/videos/${encodeURIComponent(id)}/question`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question, history }),
          signal: controller.signal,
        })
      } catch (error) {
        if (controller.signal.aborted) throw error
        throw { code: 'network' }
      }
      if (!response.ok) {
        if (response.status === 401) throw { code: 'unauthorized' }
        let body = null
        try { body = await response.json() } catch { /* handled below */ }
        throw body?.error && typeof body.error === 'object' ? body.error : { code: 'unknown' }
      }
      let completed = false
      await readSummaryStream(response, event => {
        if (session.run !== run || !event || typeof event !== 'object') return
        if (event.type === 'question_delta' && typeof event.delta === 'string') {
          const assistant = session.messages[session.messages.length - 1]
          assistant.content += event.delta
          updateQuestionViews(id)
          return
        }
        if (event.type === 'error') {
          session.error = event.error && typeof event.error === 'object' ? event.error : { code: 'unknown' }
          session.status = 'error'
          updateQuestionViews(id)
          return
        }
        if (event.type === 'done') {
          completed = true
          session.status = 'idle'
          updateQuestionViews(id)
        }
      })
      if (!completed && session.status === 'asking') throw { code: 'unknown' }
    } catch (error) {
      if (session.run === run && !controller.signal.aborted) {
        session.error = error && typeof error === 'object' ? error : { code: 'unknown' }
        session.status = 'error'
        updateQuestionViews(id)
      }
    } finally {
      if (session.controller === controller) session.controller = null
    }
  }

  function updateSummaryStreamOutput() {
    if (!state.summary) return
    const status = document.getElementById('summary-status')
    if (status) {
      const text = summaryStatusText(state.summary)
      status.innerHTML = `${summaryBusy() ? '<span class="spinner spinner-small" aria-hidden="true"></span>' : ''}<span class="summary-status-text">${escapeHtml(text)}</span>`
    }
    const error = document.getElementById('summary-error')
    if (error) {
      error.hidden = !state.summary.error
      error.textContent = state.summary.error ? errorText(state.summary.error) : ''
    }
    const generate = document.querySelector('[data-action="summarize-current"]')
    if (generate) generate.disabled = summaryBusy()
    updateSummaryAnalysisPanel()
    const subtitles = document.getElementById('subtitle-output')
    if (subtitles) subtitles.scrollTop = subtitles.scrollHeight
    const output = document.getElementById('summary-output')
    if (output) output.scrollTop = output.scrollHeight
    const mindmap = document.getElementById('mindmap-output')
    if (mindmap) mindmap.scrollTop = mindmap.scrollHeight
  }

  function updateSummaryView() {
    if (playerMounted()) {
      updateSummaryStreamOutput()
      if (state.summary && state.summary.id === state.playingId) updatePlayerSummaryPanel()
    }
    else renderBackground()
  }

  function dubStatusText(dub) {
    switch (dub.phase) {
      case 'transcribing':
        return t('dub.statusTranscribing')
      case 'translating':
        return t('dub.statusTranslating')
      case 'synthesizing':
        return t('dub.statusSynthesizing', { done: dub.speechDone, total: dub.speechTotal })
      case 'assembling':
        return t('dub.statusAssembling')
      case 'done':
        return t('dub.statusDone')
      default:
        return t('dub.statusIncomplete')
    }
  }

  function renderDubLines(dub) {
    return dub.segments.map((segment, index) => {
      const time = subtitleStamp(segment.start, segment.end)
      const translation = dub.translations[index] || ''
      return `
        <p class="dub-line">
          ${time ? `<span class="subtitle-time">${time}</span>` : ''}
          <span class="dub-text">
            <span class="dub-original">${escapeHtml(segment.text)}</span>
            <span class="dub-translation${translation ? '' : ' is-pending'}">${escapeHtml(translation || t('dub.waitingTranslation'))}</span>
          </span>
        </p>
      `
    }).join('')
  }

  function renderDubPanel() {
    const dub = state.dub
    if (!dub) return ''
    const busy = dubBusy()
    const progress = dub.phase === 'synthesizing' && dub.speechTotal > 0
      ? Math.round((dub.speechDone / dub.speechTotal) * 100)
      : null
    return `
      <section class="summary-panel dub-panel" data-focus="dub-panel" tabindex="-1" aria-labelledby="dub-panel-title">
        <div class="summary-head">
          <div class="summary-heading">
            <h2 class="section-title" id="dub-panel-title">${escapeHtml(t('dub.title'))}</h2>
            <p class="muted" title="${escapeHtml(dub.title)}">${escapeHtml(dub.title)}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-action="close-dub" data-focus="close-dub">${escapeHtml(t('common.close'))}</button>
        </div>
        <p class="summary-status" id="dub-status" role="status">
          ${busy ? '<span class="spinner spinner-small" aria-hidden="true"></span>' : ''}
          <span class="dub-status-text">${escapeHtml(dubStatusText(dub))}</span>
        </p>
        ${progress !== null ? `<progress class="progress" id="dub-progress" max="100" value="${progress}" aria-label="${escapeHtml(t('dub.statusSynthesizing', { done: dub.speechDone, total: dub.speechTotal }))}"></progress>` : ''}
        ${dub.error ? `<p class="inline-error" role="alert">${escapeHtml(errorText(dub.error))}</p>` : ''}
        <section class="summary-result" aria-labelledby="dub-lines-title">
          <h3 id="dub-lines-title">${escapeHtml(t('dub.linesTitle'))}</h3>
          <div class="subtitle-output" id="dub-lines">${renderDubLines(dub)}</div>
        </section>
      </section>
    `
  }

  function updateDubStreamOutput() {
    if (state.tab !== 'library' || !state.dub) return
    const lines = document.getElementById('dub-lines')
    if (lines) {
      lines.innerHTML = renderDubLines(state.dub)
      lines.scrollTop = lines.scrollHeight
    }
    const label = document.querySelector('#dub-status .dub-status-text')
    if (label) label.textContent = dubStatusText(state.dub)
    const progress = document.getElementById('dub-progress')
    const status = dubStatusText(state.dub)
    if (progress && state.dub.speechTotal > 0) {
      progress.value = Math.round((state.dub.speechDone / state.dub.speechTotal) * 100)
      progress.setAttribute('aria-label', status)
    }
  }

  function mediaTitle(item) {
    return (item.type === 'audio' ? 'MP3 · ' : '') + (item.title || item.url || item.videoId)
  }

  function resetPlayerSummary() {
    state.playerSummaryRun += 1
    state.playerSubtitles = []
    state.playerSummaryText = ''
    state.playerChapterSummary = ''
    state.playerMindMap = ''
    state.playerSummaryStatus = 'idle'
    state.playerSummaryError = null
    state.playerActiveSubtitle = -1
    state.pendingSummaryFocus = false
  }

  // 详情页的识别结果直接读取当前内容的 state.summary，避免在库列表面板之外再渲染第二个区域。
  function playerSummaryView() {
    const live = state.summary && state.summary.id === state.playingId ? state.summary : null
    if (live) {
      return {
        live,
        phase: live.phase,
        status: live.phase === 'loading' ? 'loading' : live.phase === 'error' ? 'error' : 'ready',
        error: live.error,
        subtitles: Array.isArray(live.subtitles) ? live.subtitles : [],
        summary: typeof live.summary === 'string' ? live.summary : '',
        chapterSummary: typeof live.chapterSummary === 'string' ? live.chapterSummary : '',
        mindmap: typeof live.mindmap === 'string' ? live.mindmap : '',
      }
    }
    return {
      live: null,
      phase: null,
      status: state.playerSummaryStatus,
      error: state.playerSummaryError,
      subtitles: state.playerSubtitles,
      summary: state.playerSummaryText,
      chapterSummary: state.playerChapterSummary,
      mindmap: state.playerMindMap,
    }
  }

  function playerIsStreaming(view) {
    return Boolean(view.live) && ['loading', 'transcribing', 'summarizing', 'chapters', 'mindmap'].includes(view.phase)
  }

  function renderPlayerSubtitleContent(view = playerSummaryView()) {
    if (view.status === 'loading') return `<p class="summary-placeholder">${escapeHtml(t('player.subtitleLoading'))}</p>`
    if (view.status === 'empty') {
      return `
        <div class="player-section-empty">
          <p>${escapeHtml(t('player.noSavedSubtitles'))}</p>
          ${renderGenerateSummaryButton()}
        </div>
      `
    }
    if (view.status === 'error') {
      return `<div class="player-section-error"><p class="inline-error" role="alert">${escapeHtml(errorText(view.error))}</p>${renderGenerateSummaryButton()}</div>`
    }
    if (view.subtitles.length === 0) {
      if (playerIsStreaming(view) && view.phase === 'transcribing') {
        return `<p class="summary-placeholder">${escapeHtml(t('summary.waitingTranscript'))}</p>`
      }
      return `
        <div class="player-section-empty">
          <p>${escapeHtml(t('player.noSavedSubtitles'))}</p>
          ${renderGenerateSummaryButton()}
        </div>
      `
    }
    return view.subtitles.map((segment, index) => {
      const active = index === state.playerActiveSubtitle
      const stamp = subtitleStamp(segment.start, segment.end)
      const content = `${stamp ? `<span class="player-subtitle-time">${stamp}</span>` : ''}<span>${escapeHtml(segment.text)}</span>`
      if (!Number.isFinite(segment.start)) return `<p class="player-subtitle-line" data-subtitle-index="${index}">${content}</p>`
      return `<button type="button" class="player-subtitle-line${active ? ' is-active' : ''}" data-action="seek-subtitle" data-seconds="${segment.start}" data-subtitle-index="${index}"${active ? ' aria-current="true"' : ''}>${content}</button>`
    }).join('')
  }

  function cleanMarkdown(value) {
    return value
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/[*_`]/g, '')
      .trim()
  }

  function plainSummaryText(value) {
    return value.split('\n').map(line => {
      if (!line.trim()) return ''
      const listItem = /^\s*([-*+]|\d+[.)])\s+/.exec(line)
      const text = cleanMarkdown(line)
      return listItem ? `• ${text}` : text
    }).join('\n')
  }

  const MARKDOWN_LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
  const MARKDOWN_FENCE = /^\s*(`{3,}|~{3,})\s*([\w-]*)\s*$/
  const MARKDOWN_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
  const MARKDOWN_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
  const MARKDOWN_QUOTE = /^\s{0,3}>\s?/

  function safeMarkdownUrl(raw) {
    const value = String(raw ?? '').trim()
    if (!value) return ''
    if (/^(?:https?:|mailto:)/i.test(value)) return value
    if (value.startsWith('#') || (value.startsWith('/') && !value.startsWith('//'))) return value
    return ''
  }

  function renderInlineMarkdown(value) {
    const stash = []
    const hold = html => {
      stash.push(html)
      return `\u0000${stash.length - 1}\u0000`
    }
    let text = String(value ?? '')
    text = text.replace(/(`+)([^`]*?)\1/g, (match, ticks, code) => hold(`<code>${escapeHtml(code.trim())}</code>`))
    text = text.replace(/(!?)\[([^\]]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g, (match, bang, label, url) => {
      const href = safeMarkdownUrl(url)
      if (!href) return hold(escapeHtml(label))
      return hold(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label.trim() || href)}</a>`)
    })
    text = escapeHtml(text)
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>')
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>')
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    text = text.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>')
    text = text.replace(/\n/g, '<br>')
    return text.replace(/\u0000(\d+)\u0000/g, (match, index) => stash[Number(index)])
  }

  function isMarkdownBlockStart(line) {
    return MARKDOWN_FENCE.test(line) || MARKDOWN_HEADING.test(line) || MARKDOWN_HR.test(line)
      || MARKDOWN_QUOTE.test(line) || MARKDOWN_LIST.test(line)
  }

  function splitMarkdownTableRow(line) {
    let value = line.trim()
    if (value.startsWith('|')) value = value.slice(1)
    if (value.endsWith('|')) value = value.slice(0, -1)
    return value.split('|').map(cell => cell.trim())
  }

  function isMarkdownTableStart(lines, index) {
    if (index + 1 >= lines.length) return false
    if (!lines[index].includes('|') || !lines[index + 1].includes('-')) return false
    const separator = splitMarkdownTableRow(lines[index + 1])
    if (separator.length < 2) return false
    if (!separator.every(cell => /^:?-{3,}:?$/.test(cell))) return false
    return splitMarkdownTableRow(lines[index]).length === separator.length
  }

  function renderMarkdownList(lines, start) {
    const first = MARKDOWN_LIST.exec(lines[start])
    const indent = first[1].length
    const ordered = /\d/.test(first[2])
    const items = []
    let index = start
    while (index < lines.length) {
      const match = MARKDOWN_LIST.exec(lines[index])
      if (!match || match[1].length !== indent || /\d/.test(match[2]) !== ordered) break
      const content = [renderInlineMarkdown(match[3].trim())]
      const nested = []
      index += 1
      while (index < lines.length) {
        const line = lines[index]
        if (!line.trim()) {
          if (index + 1 < lines.length && /^\s+/.test(lines[index + 1])) {
            nested.push('')
            index += 1
            continue
          }
          break
        }
        const nestedMatch = MARKDOWN_LIST.exec(line)
        if (nestedMatch) {
          if (nestedMatch[1].length > indent) {
            nested.push(line.slice(Math.min(line.length, indent + 2)))
            index += 1
            continue
          }
          break
        }
        if (/^\s+/.test(line)) {
          nested.push(line.slice(Math.min(line.length, indent + 2)))
          index += 1
          continue
        }
        if (isMarkdownBlockStart(line)) break
        content.push(renderInlineMarkdown(line.trim()))
        index += 1
      }
      let inner = content.join('<br>')
      if (nested.some(part => part.trim())) inner += renderMarkdownBlocks(nested)
      items.push(`<li>${inner}</li>`)
      if (index < lines.length && !lines[index].trim()) {
        let look = index
        while (look < lines.length && !lines[look].trim()) look += 1
        const nextMatch = look < lines.length ? MARKDOWN_LIST.exec(lines[look]) : null
        if (nextMatch && nextMatch[1].length === indent && /\d/.test(nextMatch[2]) === ordered) {
          index = look
          continue
        }
      }
    }
    return { html: ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`, next: index }
  }

  function renderMarkdownBlocks(lines) {
    let html = ''
    let index = 0
    while (index < lines.length) {
      const line = lines[index]
      if (!line.trim()) {
        index += 1
        continue
      }
      const fence = MARKDOWN_FENCE.exec(line)
      if (fence) {
        const marker = fence[1]
        const language = fence[2] ? ` class="language-${escapeHtml(fence[2])}"` : ''
        const code = []
        const closing = new RegExp(`^\\s*${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`)
        index += 1
        while (index < lines.length && !closing.test(lines[index])) {
          code.push(lines[index])
          index += 1
        }
        if (index < lines.length) index += 1
        html += `<pre><code${language}>${escapeHtml(code.join('\n'))}</code></pre>`
        continue
      }
      const heading = MARKDOWN_HEADING.exec(line)
      if (heading) {
        const level = heading[1].length
        html += `<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`
        index += 1
        continue
      }
      if (MARKDOWN_HR.test(line)) {
        html += '<hr>'
        index += 1
        continue
      }
      if (MARKDOWN_QUOTE.test(line)) {
        const quoted = []
        while (index < lines.length && MARKDOWN_QUOTE.test(lines[index])) {
          quoted.push(lines[index].replace(MARKDOWN_QUOTE, ''))
          index += 1
        }
        html += `<blockquote>${renderMarkdownBlocks(quoted)}</blockquote>`
        continue
      }
      if (MARKDOWN_LIST.test(line)) {
        const parsed = renderMarkdownList(lines, index)
        html += parsed.html
        index = parsed.next
        continue
      }
      if (isMarkdownTableStart(lines, index)) {
        const header = splitMarkdownTableRow(lines[index])
        index += 2
        const rows = []
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          rows.push(splitMarkdownTableRow(lines[index]))
          index += 1
        }
        html += `<table><thead><tr>${header.map(cell => `<th>${renderInlineMarkdown(cell)}</th>`).join('')}</tr></thead>`
        if (rows.length > 0) {
          html += `<tbody>${rows.map(row => `<tr>${header.map((cell, cellIndex) => `<td>${renderInlineMarkdown(row[cellIndex] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`
        }
        html += '</table>'
        continue
      }
      const paragraph = []
      while (index < lines.length && lines[index].trim()
        && (paragraph.length === 0 || (!isMarkdownBlockStart(lines[index]) && !isMarkdownTableStart(lines, index)))) {
        paragraph.push(lines[index].trim())
        index += 1
      }
      html += `<p>${renderInlineMarkdown(paragraph.join('\n'))}</p>`
    }
    return html
  }

  function renderMarkdown(source) {
    const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
    return renderMarkdownBlocks(lines).trim()
  }

  const MINDMAP_ALLOWED_TAGS = new Set([
    'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside',
    'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p',
    'strong', 'b', 'em', 'i', 'u', 's', 'span', 'a', 'br', 'hr',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'code', 'pre', 'blockquote',
    'details', 'summary', 'figure', 'figcaption', 'mark', 'small', 'sub', 'sup', 'dl', 'dt', 'dd',
  ])
  const MINDMAP_VOID_TAGS = new Set(['br', 'hr'])
  const MINDMAP_ALLOWED_ATTRS = new Set([
    'class', 'title', 'aria-label', 'role', 'href', 'target', 'rel', 'open',
    'colspan', 'rowspan', 'start',
  ])

  function escapeHtmlText(value) {
    return String(value ?? '')
      .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);)/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }

  function safeHtmlUrl(raw) {
    const value = String(raw ?? '')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
    if (/^(?:https?:|mailto:)/i.test(value)) return value
    if (value.startsWith('#') || (value.startsWith('/') && !value.startsWith('//'))) return value
    return ''
  }

  function sanitizeHtmlAttributes(tag, raw) {
    const output = []
    const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
    let match
    while ((match = pattern.exec(raw))) {
      const name = match[1].toLowerCase()
      const value = match[2] ?? match[3] ?? match[4]
      if (name.startsWith('on') || !MINDMAP_ALLOWED_ATTRS.has(name)) continue
      if (name === 'open') {
        if (tag === 'details') output.push('open')
        continue
      }
      if (value === undefined) continue
      if (name === 'href') {
        const href = safeHtmlUrl(value)
        if (!href) continue
        output.push(`href="${escapeHtml(href)}"`)
        if (tag === 'a') output.push('target="_blank"', 'rel="noopener noreferrer"')
        continue
      }
      if (name === 'class') {
        const names = value.replace(/[^A-Za-z0-9 _-]/g, ' ').trim()
        if (names) output.push(`class="${escapeHtml(names)}"`)
        continue
      }
      if (name === 'colspan' || name === 'rowspan' || name === 'start') {
        if (/^\d{1,3}$/.test(value.trim())) output.push(`${name}="${value.trim()}"`)
        continue
      }
      if (name === 'target' || name === 'rel') continue
      output.push(`${name}="${escapeHtml(value)}"`)
    }
    return output.join(' ')
  }

  function sanitizeHtml(html) {
    let source = String(html ?? '')
    source = source.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    source = source.replace(/<(script|style|iframe|object|embed|svg|math|template|noscript|textarea|select|form|button|input|link|meta)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    source = source.replace(/<(?:\/?)(?:script|style|iframe|object|embed|svg|math|template|noscript|textarea|select|form|button|input|link|meta)\b[^>]*>/gi, '')
    let output = ''
    let index = 0
    while (index < source.length) {
      const lt = source.indexOf('<', index)
      if (lt < 0) {
        output += escapeHtmlText(source.slice(index))
        break
      }
      if (lt > index) output += escapeHtmlText(source.slice(index, lt))
      let end = -1
      let quote = null
      for (let cursor = lt + 1; cursor < source.length; cursor += 1) {
        const char = source[cursor]
        if (quote) {
          if (char === quote) quote = null
          continue
        }
        if (char === '"' || char === "'") {
          quote = char
          continue
        }
        if (char === '>') {
          end = cursor
          break
        }
      }
      if (end < 0) {
        if (!/^\/?[A-Za-z!]/.test(source.slice(lt + 1))) {
          output += '&lt;'
          index = lt + 1
          continue
        }
        break
      }
      const raw = source.slice(lt + 1, end)
      index = end + 1
      if (raw.startsWith('!')) continue
      const closing = raw.startsWith('/')
      const match = /^\/?\s*([A-Za-z][A-Za-z0-9-]*)([\s\S]*)$/.exec(raw)
      if (!match) continue
      const tag = match[1].toLowerCase()
      if (!MINDMAP_ALLOWED_TAGS.has(tag)) continue
      if (closing) {
        if (!MINDMAP_VOID_TAGS.has(tag)) output += `</${tag}>`
        continue
      }
      const attrsRaw = match[2] ?? ''
      const attrs = sanitizeHtmlAttributes(tag, attrsRaw)
      output += `<${tag}${attrs ? ` ${attrs}` : ''}>`
    }
    return output
  }

  function renderMindMapHtml(value) {
    return `<div class="mind-map-html" id="mindmap-output">${sanitizeHtml(value)}</div>`
  }

  function playerSummarySections(value = state.playerSummaryText) {
    const source = value.replace(/\r\n?/g, '\n').trim()
    if (!source) return []
    const lines = source.split('\n')
    if (!lines.some(line => /^#{1,6}\s+\S/.test(line))) {
      return source.split(/\n\s*\n/).filter(part => part.trim()).map((part, index) => ({
        title: t('player.chapterNumber', { number: index + 1 }),
        content: part.trim(),
      }))
    }
    const sections = []
    let current = { title: '', lines: [] }
    const push = () => {
      const content = current.lines.join('\n').trim()
      if (current.title || content) sections.push({ title: current.title, content })
    }
    for (const line of lines) {
      const heading = /^(#{1,6})\s+(.+)$/.exec(line)
      if (heading) {
        push()
        current = { title: cleanMarkdown(heading[2]), lines: [] }
      } else {
        current.lines.push(line)
      }
    }
    push()
    return sections
  }

  // Both videos and audio can be recognized from the player, so the shortcut is always offered.
  function renderGenerateSummaryButton() {
    return `<button type="button" class="btn btn-primary btn-small" data-action="summarize-current" data-focus="summarize-current"${summaryBusy() ? ' disabled' : ''}>${escapeHtml(t('player.generateSummary'))}</button>`
  }

  function renderPlayerSummaryEmpty() {
    return `
      <div class="player-section-empty">
        <span class="state-icon">${ICONS.summary}</span>
        <h3>${escapeHtml(t('player.noAnalysisTitle'))}</h3>
        <p>${escapeHtml(t('player.noAnalysisBody'))}</p>
        ${renderGenerateSummaryButton()}
      </div>
    `
  }

  function renderChapters(source) {
    const sections = playerSummarySections(source)
    return `
      <ol class="player-chapters">
        ${sections.map((section, index) => `
          <li class="player-chapter">
            <span class="player-chapter-number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
            <div class="player-chapter-body">
              <h3>${escapeHtml(section.title || t('player.introduction'))}</h3>
              ${section.content ? `<div class="player-chapter-content markdown-body">${renderMarkdown(section.content)}</div>` : ''}
            </div>
          </li>
        `).join('')}
      </ol>
    `
  }

  function renderMindMap(title, source) {
    const sections = playerSummarySections(source)
    return `
      <div class="player-mind-map">
        <div class="mind-map-root">${ICONS.summary}<strong>${escapeHtml(title)}</strong></div>
        <div class="mind-map-branches">
          ${sections.map((section, index) => {
            const points = section.content.split('\n').map(cleanMarkdown).filter(Boolean)
            const visible = points.slice(0, 3)
            return `
              <details class="mind-map-branch" open>
                <summary><span>${String(index + 1).padStart(2, '0')}</span><strong>${escapeHtml(section.title || t('player.introduction'))}</strong>${ICONS.chevron}</summary>
                ${visible.length ? `
                  <ul>
                    ${visible.map(point => `<li>${escapeHtml(point)}</li>`).join('')}
                    ${points.length > visible.length ? `<li class="mind-map-more">${escapeHtml(t('player.morePoints', { count: points.length - visible.length }))}</li>` : ''}
                  </ul>
                ` : ''}
              </details>
            `
          }).join('')}
        </div>
      </div>
    `
  }

  function renderPlayerMindMap(video, view = playerSummaryView()) {
    if (view.mindmap.trim()) return renderMindMapHtml(view.mindmap)
    return renderMindMap(mediaTitle(video), view.summary)
  }

  function renderPlayerSectionContent(video) {
    const section = state.playerSection
    const view = playerSummaryView()
    const live = view.live
    const streaming = playerIsStreaming(view)
    const statusLine = streaming && live && live.phase !== 'loading'
      ? `<p class="summary-status player-summary-status" role="status"><span class="spinner spinner-small" aria-hidden="true"></span><span class="summary-status-text">${escapeHtml(summaryStatusText(live))}</span></p>`
      : ''
    if (section === 'subtitles') {
      return `${statusLine}<div class="player-subtitle-output" id="player-subtitle-output">${renderPlayerSubtitleContent(view)}</div>`
    }
    if (view.status === 'loading') {
      return `<p class="player-section-loading" role="status"><span class="spinner spinner-small" aria-hidden="true"></span>${escapeHtml(t('player.summaryLoading'))}</p>`
    }
    if (view.status === 'error') {
      return `<div class="player-section-error"><p class="inline-error" role="alert">${escapeHtml(errorText(view.error))}</p>${renderGenerateSummaryButton()}</div>`
    }
    if (section === 'question') {
      const ready = live ? live.phase === 'done' && view.subtitles.length > 0 : view.subtitles.length > 0
      return renderQuestionSection(video.id, 'player', ready)
    }
    const hasSummaryContent = view.summary.trim() || view.chapterSummary.trim() || view.mindmap.trim()
    if (!hasSummaryContent && (!live || live.phase === 'done')) return renderPlayerSummaryEmpty()
    if (section === 'chapters') {
      const source = view.chapterSummary || ((!live || live.phase === 'done') ? view.summary : '')
      if (!source.trim()) {
        const waiting = live && ['chapters', 'mindmap'].includes(live.phase)
        return `${statusLine}<p class="summary-placeholder">${escapeHtml(waiting ? t('summary.waitingChapters') : t('summary.noChapters'))}</p>`
      }
      return `${statusLine}${renderChapters(source)}`
    }
    if (section === 'mindmap') {
      if (view.mindmap.trim()) return `${statusLine}${renderMindMapHtml(view.mindmap)}`
      if (live && live.phase === 'mindmap') {
        return `${statusLine}<p class="summary-placeholder">${escapeHtml(t('summary.waitingMindmap'))}</p>`
      }
      if ((!live || live.phase === 'done') && view.summary.trim()) {
        return `${statusLine}${renderMindMap(mediaTitle(video), view.summary)}`
      }
      return `${statusLine}<p class="summary-placeholder">${escapeHtml(t('summary.noMindmap'))}</p>`
    }
    if (!view.summary.trim()) {
      if (live && live.phase === 'transcribing') {
        return `${statusLine}<p class="summary-placeholder">${escapeHtml(t('summary.afterTranscribing'))}</p>`
      }
      if (live && live.phase === 'summarizing') {
        return `${statusLine}<p class="summary-placeholder">${escapeHtml(t('summary.waitingOutput'))}</p>`
      }
      return `${statusLine}<p class="summary-placeholder">${escapeHtml(t('player.noSummary'))}</p>`
    }
    return `${statusLine}<div class="player-summary-output markdown-body" id="player-summary-output">${renderMarkdown(view.summary)}</div>`
  }

  function renderPlayerAnalysis(video) {
    return `
      <section class="player-analysis-workspace">
        <div class="tabs player-section-tabs" role="tablist" aria-label="${escapeHtml(t('player.analysisLabel'))}">
          ${PLAYER_SECTION_ORDER.map(section => {
            const selected = state.playerSection === section
            return `
              <button
                type="button"
                class="tab"
                id="player-section-${section}"
                role="tab"
                aria-selected="${selected ? 'true' : 'false'}"
                aria-controls="player-analysis-panel"
                tabindex="${selected ? '0' : '-1'}"
                data-action="player-section"
                data-player-section="${section}"
                data-focus="player-section-${section}"
              >${escapeHtml(section === 'question' ? questionTabLabel(video.type) : t(`player.${section}Tab`))}</button>
            `
          }).join('')}
        </div>
        <div class="player-section-content" id="player-analysis-panel" role="tabpanel" aria-labelledby="player-section-${state.playerSection}">
          ${renderPlayerSectionContent(video)}
        </div>
      </section>
    `
  }

  function playerSubtitleIndex(seconds, subtitles = playerSummaryView().subtitles) {
    if (!Number.isFinite(seconds)) return -1
    let active = -1
    for (const [index, segment] of subtitles.entries()) {
      if (!Number.isFinite(segment.start)) continue
      if (segment.start > seconds) break
      active = index
    }
    if (active < 0) return -1
    const end = subtitles[active].end
    return Number.isFinite(end) && seconds > end ? -1 : active
  }

  function scrollPlayerSubtitle(container, line) {
    const containerRect = container.getBoundingClientRect()
    const lineRect = line.getBoundingClientRect()
    if (lineRect.top >= containerRect.top && lineRect.bottom <= containerRect.bottom) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    container.scrollTo({
      top: container.scrollTop + lineRect.top - containerRect.top - (container.clientHeight - lineRect.height) / 2,
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }

  function syncPlayerSubtitles(seconds) {
    const container = document.getElementById('player-subtitle-output')
    if (!container) return
    const view = playerSummaryView()
    const active = view.status === 'ready' ? playerSubtitleIndex(seconds, view.subtitles) : -1
    if (active === state.playerActiveSubtitle) return
    state.playerActiveSubtitle = active
    for (const line of container.querySelectorAll('[data-subtitle-index]')) {
      const selected = Number(line.dataset.subtitleIndex) === active
      line.classList.toggle('is-active', selected)
      if (selected) line.setAttribute('aria-current', 'true')
      else line.removeAttribute('aria-current')
    }
    if (active >= 0) {
      const line = container.querySelector(`[data-subtitle-index="${active}"]`)
      if (line) scrollPlayerSubtitle(container, line)
    }
  }

  function updatePlayerSummaryPanel() {
    const video = state.videos.find(candidate => candidate.id === state.playingId)
    const panel = document.getElementById('player-analysis-panel')
    if (!video || !panel) return
    panel.innerHTML = renderPlayerSectionContent(video)
    panel.setAttribute('aria-labelledby', `player-section-${state.playerSection}`)
    state.playerActiveSubtitle = -1
    const player = document.getElementById('player-video')
    if (player instanceof HTMLMediaElement) syncPlayerSubtitles(player.currentTime)
  }

  function switchPlayerSection(next) {
    if (!PLAYER_SECTION_ORDER.includes(next) || state.playingId === null) return
    state.playerSection = next
    updatePlayerSummaryPanel()
    for (const button of document.querySelectorAll('[data-player-section]')) {
      const selected = button.dataset.playerSection === next
      button.setAttribute('aria-selected', selected ? 'true' : 'false')
      button.tabIndex = selected ? 0 : -1
    }
    focusByKey(`player-section-${next}`)
  }

  async function loadPlayerSummary(id) {
    if (state.playingId !== id) return
    const run = state.playerSummaryRun
    state.playerSummaryStatus = 'loading'
    state.playerSummaryError = null
    updatePlayerSummaryPanel()
    try {
      const saved = await api(`/videos/${encodeURIComponent(id)}/summary`)
      if (state.playingId !== id || state.playerSummaryRun !== run) return
      state.playerSubtitles = Array.isArray(saved.subtitles)
        ? saved.subtitles.filter(segment => typeof segment?.text === 'string').map(segment => ({
            start: Number.isFinite(segment.start) ? segment.start : null,
            end: Number.isFinite(segment.end) ? segment.end : null,
            text: segment.text,
          }))
        : []
      state.playerSummaryText = typeof saved.summary === 'string' ? saved.summary : ''
      state.playerChapterSummary = typeof saved.chapterSummary === 'string' ? saved.chapterSummary : ''
      state.playerMindMap = typeof saved.mindmap === 'string' ? saved.mindmap : ''
      state.playerSummaryStatus = 'ready'
      updatePlayerSummaryPanel()
      if (state.pendingSummaryFocus) {
        state.pendingSummaryFocus = false
        scrollPlayerSummaryTo(searchTerms())
      }
    } catch (error) {
      if (state.playingId !== id || state.playerSummaryRun !== run) return
      state.playerSummaryStatus = 'error'
      state.playerSummaryError = error
      updatePlayerSummaryPanel()
    }
  }

  function renderMediaPlayer(video) {
    const audio = video.type === 'audio'
    const tag = audio ? 'audio' : 'video'
    const created = formatDateTime(video.createdAt)
    let originalUrl = ''
    if (audio && typeof video.url === 'string') {
      try {
        const parsed = new URL(video.url)
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') originalUrl = parsed.href
      } catch {
        // Invalid or missing source URLs are simply not shown.
      }
    }
    const poster = video.hasThumbnail
      ? ` poster="${escapeHtml(videoThumbnailUrl(video.id))}"`
      : ''
    const metaParts = [
      `<span>${ICONS.calendar}<time id="player-created-at" datetime="${escapeHtml(video.createdAt)}" title="${escapeHtml(created)}">${escapeHtml(t('media.createdAt', { date: created }))}</time></span>`,
    ]
    if (video.channel) metaParts.push(`<span>${escapeHtml(video.channel)}</span>`)
    if (video.size !== null && video.size !== undefined) metaParts.push(`<span>${escapeHtml(formatBytes(video.size))}</span>`)
    return `
      <div class="player-media">
        <div class="${audio ? 'audio-frame' : 'player-frame'}">
          <${tag}
            id="player-video"
            class="${tag}"
            data-focus="player-video"
            src="${escapeHtml(videoStreamUrl(video.id))}"${audio ? '' : poster}
            controls
            autoplay
            playsinline
            preload="metadata"
            aria-label="${escapeHtml(t('player.aria', { title: mediaTitle(video) }))}"
          ></${tag}>
        </div>
        ${state.videoError
          ? `<p class="inline-error player-error" id="player-error" role="alert">${escapeHtml(t('player.error'))}</p>`
          : ''}
        <h2 class="player-title">${escapeHtml(mediaTitle(video))}</h2>
        <p class="player-meta">${metaParts.join('')}</p>
        ${originalUrl ? `<p class="player-original-link"><span id="player-original-link-label">${escapeHtml(t('player.originalVideoLink'))}</span><a href="${escapeHtml(originalUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(originalUrl)}</a></p>` : ''}
      </div>
    `
  }

  function renderPlayer(video) {
    return `
      <div class="player-view">
        <button type="button" class="back-btn" data-action="back" data-focus="player-back">
          ${ICONS.back}<span id="player-back-label">${escapeHtml(t(state.playingFrom === 'search' ? 'player.backSearch' : 'player.backLibrary'))}</span>
        </button>
        ${renderMediaPlayer(video)}
        <div id="playback-controls">${renderPlaybackControls()}</div>
        ${renderPlayerAnalysis(video)}
      </div>
    `
  }

  function updatePlayerTranslations() {
    const video = state.videos.find(candidate => candidate.id === state.playingId)
    if (!video) return
    const backLabel = document.getElementById('player-back-label')
    if (backLabel) backLabel.textContent = t(state.playingFrom === 'search' ? 'player.backSearch' : 'player.backLibrary')
    const player = document.getElementById('player-video')
    if (player) player.setAttribute('aria-label', t('player.aria', { title: mediaTitle(video) }))
    const error = document.getElementById('player-error')
    if (error) error.textContent = t('player.error')
    const created = document.getElementById('player-created-at')
    if (created) {
      const formatted = formatDateTime(video.createdAt)
      created.textContent = t('media.createdAt', { date: formatted })
      created.title = formatted
    }
    const originalLinkLabel = document.getElementById('player-original-link-label')
    if (originalLinkLabel) originalLinkLabel.textContent = t('player.originalVideoLink')
    for (const button of document.querySelectorAll('[data-player-section]')) {
      button.textContent = button.dataset.playerSection === 'question'
        ? questionTabLabel(video.type)
        : t(`player.${button.dataset.playerSection}Tab`)
    }
    const tabs = document.querySelector('.player-section-tabs')
    if (tabs) tabs.setAttribute('aria-label', t('player.analysisLabel'))
    updatePlayerSummaryPanel()
    updatePlaybackControls()
  }

  function renderVideoCard(video) {
    const id = video.id
    const selected = state.selected.has(id)
    const created = formatDateTime(video.createdAt)
    const titleAttribute = escapeHtml(mediaTitle(video))
    const size = video.size !== null && video.size !== undefined
      ? `<span class="video-size">${escapeHtml(formatBytes(video.size))}</span>`
      : ''
    return `
      <article class="video-card${selected ? ' is-selected' : ''}${state.playingId === id ? ' is-playing' : ''}">
        <div class="cover-wrap">
          ${renderCover(video, t('media.play', { title: mediaTitle(video) }))}
          ${renderRecognitionBadge(video)}
          <input
            type="checkbox"
            class="card-check"
            data-select="video"
            data-video-id="${escapeHtml(id)}"
            data-focus="select-${escapeHtml(id)}"
            aria-label="${escapeHtml(t('media.select', { title: mediaTitle(video) }))}"
            ${selected ? 'checked' : ''}
          >
        </div>
        <div class="video-body">
          <h3 class="video-title">
            <button
              type="button"
              class="video-title-button"
              data-action="play"
              data-video-id="${escapeHtml(id)}"
              data-focus="video-title-${escapeHtml(id)}"
              title="${titleAttribute}"
            >${titleAttribute}</button>
          </h3>
          <p class="video-meta">
            <span class="video-created">
              ${ICONS.calendar}
              <time datetime="${escapeHtml(video.createdAt)}" title="${escapeHtml(created)}">${escapeHtml(t('media.createdAt', { date: created }))}</time>
            </span>
            ${size}
          </p>
        </div>
      </article>
    `
  }

  // Dubbing takes precedence because dubbed audio also has saved Chinese subtitles.
  function renderRecognitionBadge(video) {
    if (video.dubbed === true) {
      return `<span class="cover-badge cover-badge-dubbed">${escapeHtml(t('media.dubbed'))}</span>`
    }
    if (video.hasSummary === true) {
      return `<span class="cover-badge cover-badge-recognized">${ICONS.summary}${escapeHtml(t('media.recognized'))}</span>`
    }
    if (state.summary?.id === video.id && summaryBusy()) {
      return `<span class="cover-badge">${escapeHtml(t('media.recognizing'))}</span>`
    }
    return ''
  }

  function renderCover(video, label) {
    const id = video.id
    const thumbnail = video.hasThumbnail
      ? `<img class="cover-img" src="${escapeHtml(videoThumbnailUrl(id))}" alt="" loading="lazy" decoding="async">`
      : ''
    const duration = video.duration !== null && video.duration !== undefined
      ? `<span class="cover-duration" aria-hidden="true">${escapeHtml(formatDuration(video.duration))}</span>`
      : ''
    return `
      <button
        type="button"
        class="cover"
        data-action="play"
        data-video-id="${escapeHtml(id)}"
        data-focus="play-cover-${escapeHtml(id)}"
        aria-label="${escapeHtml(label)}"
      >
        <span class="cover-fallback" aria-hidden="true">${ICONS.film}</span>
        ${thumbnail}
        <span class="cover-play" aria-hidden="true">${ICONS.play}</span>
        ${duration}
      </button>
    `
  }

  async function api(pathname, options) {
    let response
    try {
      response = await fetch(`${API}${pathname}`, options)
    } catch {
      throw { code: 'network' }
    }
    if (response.status === 401) throw { code: 'unauthorized' }
    let body = null
    try {
      body = await response.json()
    } catch {
      if (response.ok) throw { code: 'unknown' }
    }
    if (!response.ok) {
      throw body && typeof body === 'object' && body.error && typeof body.error === 'object'
        ? body.error
        : { code: 'unknown' }
    }
    if (!body || typeof body !== 'object') throw { code: 'unknown' }
    return body
  }

  function postJson(body) {
    return {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  }

  function putJson(body) {
    return {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  }

  async function loadVideos(initial) {
    if (initial) {
      state.videosStatus = 'loading'
      render()
    }
    try {
      const data = await api('/videos')
      state.videos = Array.isArray(data.videos) ? data.videos : []
      state.videosStatus = 'ready'
      state.videosError = null
      pruneSelected()
      if (state.playingId !== null && !state.videos.some(video => video.id === state.playingId)) {
        state.playingId = null
        state.pendingSeek = null
        resetPlayerSummary()
        state.videoError = false
      }
      if (state.confirmDelete && state.selected.size === 0) state.confirmDelete = false
    } catch (error) {
      state.videosError = error
      state.videosStatus = 'error'
    }
    renderBackground()
  }

  async function submitDownload(type) {
    if (state.submitting) return
    const raw = state.url.trim()
    if (raw.length === 0) {
      state.formError = message('download.urlRequired')
      render({ key: 'url-input', selection: 'end' })
      return
    }
    state.formError = null
    clearNotice()
    state.submitting = type
    render({ key: 'url-input', selection: 'end' })
    try {
      const data = await api('/download', postJson({
        url: raw,
        type,
        resolution: state.videoResolution,
        audioQuality: state.audioQuality,
      }))
      if (data.existing) {
        state.url = ''
        state.submitting = false
        state.tab = 'library'
        state.playingId = null
        state.videoError = false
        state.confirmDelete = false
        state.restoreScroll = 0
        saveTabPreferences()
        applyNotice('info', message('notice.alreadyInLibrary', { title: mediaTitle(data.existing) }))
        render({ key: 'tab-library' })
        void loadVideos(false)
        return
      }
      if (data.job) {
        state.url = ''
        state.submitting = false
        state.jobs = [data.job, ...state.jobs.filter(job => job.id !== data.job.id)]
        state.jobsSignature = ''
        state.tracked.add(data.job.id)
        render({ key: 'url-input', selection: 'end' })
        return
      }
      state.submitting = false
      state.formError = errorMessage({ code: 'unknown' })
      render({ key: 'url-input', selection: 'end' })
    } catch (error) {
      state.submitting = false
      state.formError = errorMessage(error)
      render({ key: 'url-input', selection: 'end' })
    }
  }

  async function dismissJob(jobId) {
    try {
      await api(`/jobs/${encodeURIComponent(jobId)}/dismiss`, { method: 'POST' })
      state.jobs = state.jobs.filter(job => job.id !== jobId)
      state.jobsSignature = ''
      render({ key: 'tab-download' })
    } catch (error) {
      applyNotice('error', errorMessage(error))
      render({ key: 'tab-download' })
    }
  }

  async function retryJob(jobId) {
    const job = state.jobs.find(candidate => candidate.id === jobId)
    if (!job || state.retryingId !== null) return
    state.retryingId = jobId
    render({ key: 'tab-download' })
    try {
      await api(`/jobs/${encodeURIComponent(jobId)}/dismiss`, { method: 'POST' })
      state.jobs = state.jobs.filter(candidate => candidate.id !== jobId)
      const data = await api('/download', postJson({
        url: job.url,
        type: job.type,
        resolution: job.resolution || 'best',
        audioQuality: job.audioQuality || '0',
      }))
      state.retryingId = null
      if (data.existing) {
        applyNotice('info', message('notice.alreadyInLibrary', { title: mediaTitle(data.existing) }))
        render({ key: 'tab-download' })
        return
      }
      if (data.job) {
        state.jobsSignature = ''
        state.tracked.add(data.job.id)
        state.jobs = [data.job, ...state.jobs.filter(candidate => candidate.id !== data.job.id)]
        render({ key: 'tab-download' })
        return
      }
      applyNotice('error', errorMessage({ code: 'unknown' }))
      render({ key: 'tab-download' })
    } catch (error) {
      state.retryingId = null
      applyNotice('error', errorMessage(error))
      render({ key: 'tab-download' })
    }
  }

  async function uploadSelected() {
    if (state.uploadProgress || state.deleting || state.confirmDelete
      || (state.libraryType === 'audio' && summaryBusy())
      || (state.libraryType === 'video' && state.convertingId !== null) || selectedLibraryIds().length === 0) return
    const ids = selectedLibraryIds()
    let uploaded = 0
    let skipped = 0
    let recognition = 0
    let failure = null
    clearNotice()
    for (const [i, id] of ids.entries()) {
      state.uploadProgress = message('library.uploading', { current: i + 1, total: ids.length })
      renderBackground()
      try {
        const result = await api('/upload', postJson({ id }))
        if (!result.existing) uploaded++
        else if (result.recognitionUpdated) recognition++
        else skipped++
        state.selected.delete(id)
      } catch (error) {
        failure = error
        if (['upload_config', 'upload_denied'].includes(error.code)) break
      }
    }
    state.uploadProgress = ''
    const remaining = ids.length - uploaded - skipped - recognition
    applyNotice(
      failure ? 'error' : 'success',
      remaining
        ? message('notice.uploadRemaining', { uploaded, skipped: skipped + recognition, remaining, failure: errorMessage(failure) })
        : recognition > 0
          ? message('notice.uploadWithRecognition', { uploaded, recognition, skipped })
          : message('notice.uploadSummary', { uploaded, skipped }),
    )
    renderBackground()
  }

  async function convertSelected() {
    const ids = selectedLibraryIds()
    if (state.libraryType !== 'video' || state.convertingId !== null || state.uploadProgress
      || state.deleting || state.confirmDelete || ids.length !== 1) return
    const id = ids[0]
    state.convertingId = id
    clearNotice()
    render({ key: 'library-type-video' })
    try {
      const data = await api(`/videos/${encodeURIComponent(id)}/audio`, { method: 'POST' })
      state.convertingId = null
      if (!data.audio || typeof data.audio !== 'object' || typeof data.audio.id !== 'string') {
        throw { code: 'unknown' }
      }
      state.videos = [...state.videos.filter(video => video.id !== data.audio.id), data.audio]
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      state.selected.delete(id)
      applyNotice('success', message(data.existing ? 'notice.conversionExisting' : 'notice.conversionDone'))
      render({ key: `library-type-${state.libraryType}` })
      void loadVideos(false)
    } catch (error) {
      state.convertingId = null
      applyNotice('error', errorMessage(error))
      render({ key: `library-type-${state.libraryType}` })
    }
  }

  async function readSummaryStream(response, onEvent) {
    if (!response.body) throw { code: 'unknown' }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    const consume = line => {
      if (!line.trim()) return
      let event
      try {
        event = JSON.parse(line)
      } catch {
        throw { code: 'unknown' }
      }
      onEvent(event)
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) consume(line)
    }
    pending += decoder.decode()
    if (pending) consume(pending)
  }

  async function loadSavedSummary(id) {
    const ids = selectedLibraryIds()
    const video = state.videos.find(candidate => candidate.id === id)
    if (summaryBusy() || ids.length !== 1 || ids[0] !== id || !video?.hasSummary) return
    summaryController?.abort()
    const controller = new AbortController()
    summaryController = controller
    const run = state.summaryRun + 1
    state.summaryRun = run
    state.summary = {
      run, id, type: video.type, title: mediaTitle(video), phase: 'loading', section: 'subtitles',
      subtitles: [], summary: '', chapterSummary: null, mindmap: null, error: null, updatedAt: null,
    }
    render({ key: 'summary-panel' })
    try {
      const saved = await api(`/videos/${encodeURIComponent(id)}/summary`, { signal: controller.signal })
      if (state.summary?.run !== run || controller.signal.aborted) return
      state.summary.subtitles = Array.isArray(saved.subtitles)
        ? saved.subtitles.filter(segment => typeof segment?.text === 'string').map(segment => ({
            start: Number.isFinite(segment.start) ? segment.start : null,
            end: Number.isFinite(segment.end) ? segment.end : null,
            text: segment.text,
          }))
        : []
      state.summary.summary = typeof saved.summary === 'string' ? saved.summary : ''
      state.summary.chapterSummary = typeof saved.chapterSummary === 'string' ? saved.chapterSummary : null
      state.summary.mindmap = typeof saved.mindmap === 'string' ? saved.mindmap : null
      state.summary.updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : null
      state.summary.phase = 'done'
      renderBackground()
    } catch (error) {
      if (state.summary?.run === run && !controller.signal.aborted) {
        state.summary.phase = 'error'
        state.summary.error = error
        renderBackground()
      }
    } finally {
      if (summaryController === controller) summaryController = null
    }
  }

  function maybeLoadSavedSummary() {
    const ids = selectedLibraryIds()
    if (ids.length === 1) void loadSavedSummary(ids[0])
  }

  async function summarizeSelected() {
    const ids = selectedLibraryIds()
    if (summaryBusy() || state.uploadProgress || state.deleting
      || state.confirmDelete || ids.length !== 1) return
    await startSummary(ids[0])
  }

  async function startSummary(id) {
    const video = state.videos.find(candidate => candidate.id === id)
    if (!video) return
    resetQuestionSession(id)
    summaryController?.abort()
    const controller = new AbortController()
    summaryController = controller
    const run = state.summaryRun + 1
    state.summaryRun = run
    state.summary = {
      run, id, type: video.type, title: mediaTitle(video), phase: 'transcribing', section: 'subtitles',
      subtitles: [], summary: '', chapterSummary: '', mindmap: '', error: null,
    }
    clearNotice()
    render({ key: 'summary-panel' })
    let completed = false
    let failed = false
    try {
      let response
      try {
        response = await fetch(`${API}/videos/${encodeURIComponent(id)}/summary`, {
          method: 'POST', signal: controller.signal,
        })
      } catch (error) {
        if (controller.signal.aborted) throw error
        throw { code: 'network' }
      }
      if (!response.ok) {
        if (response.status === 401) throw { code: 'unauthorized' }
        let body = null
        try { body = await response.json() } catch { /* handled below */ }
        throw body?.error && typeof body.error === 'object' ? body.error : { code: 'unknown' }
      }
      await readSummaryStream(response, event => {
        if (state.summary?.run !== run || !event || typeof event !== 'object') return
        if (event.type === 'status' && ['transcribing', 'summarizing', 'chapters', 'mindmap'].includes(event.phase)) {
          state.summary.phase = event.phase
          updateSummaryView()
          return
        }
        if (event.type === 'subtitle' && typeof event.text === 'string' && event.text.trim()) {
          state.summary.subtitles.push({
            start: Number.isFinite(event.start) ? event.start : null,
            end: Number.isFinite(event.end) ? event.end : null,
            text: event.text,
          })
          updateSummaryStreamOutput()
          return
        }
        if (event.type === 'summary_delta' && typeof event.delta === 'string') {
          state.summary.summary += event.delta
          updateSummaryStreamOutput()
          return
        }
        if (event.type === 'chapter_delta' && typeof event.delta === 'string') {
          state.summary.chapterSummary = (state.summary.chapterSummary ?? '') + event.delta
          updateSummaryStreamOutput()
          return
        }
        if (event.type === 'mindmap_delta' && typeof event.delta === 'string') {
          state.summary.mindmap = (state.summary.mindmap ?? '') + event.delta
          updateSummaryStreamOutput()
          return
        }
        if (event.type === 'error') {
          failed = true
          state.summary.phase = 'error'
          state.summary.error = event.error && typeof event.error === 'object' ? event.error : { code: 'unknown' }
          updateSummaryView()
          return
        }
        if (event.type === 'done') {
          completed = true
          state.summary.phase = 'done'
          state.summary.updatedAt = typeof event.updatedAt === 'string' ? event.updatedAt : null
          state.videos = state.videos.map(video => video.id === id ? { ...video, hasSummary: true } : video)
          updateSummaryView()
          if (state.playingId === id) void loadPlayerSummary(id)
        }
      })
      if (!completed && !failed) throw { code: 'unknown' }
    } catch (error) {
      if (state.summary?.run === run && !controller.signal.aborted) {
        state.summary.phase = 'error'
        state.summary.error = error && typeof error === 'object' ? error : { code: 'unknown' }
        updateSummaryView()
      }
    } finally {
      if (summaryController === controller) summaryController = null
    }
  }

  function closeSummary() {
    summaryController?.abort()
    summaryController = null
    state.summaryRun += 1
    state.summary = null
    const focusKey = state.playingId !== null
      ? 'summarize-current'
      : selectedLibraryIds().length === 1 ? 'summarize-selected' : `library-type-${state.libraryType}`
    render({ key: focusKey })
  }

  async function dubSelected() {
    const ids = selectedLibraryIds()
    if (dubBusy() || summaryBusy() || state.convertingId !== null || state.uploadProgress || state.deleting
      || state.confirmDelete || ids.length !== 1) return
    await startDub(ids[0])
  }

  async function startDub(id) {
    const video = state.videos.find(candidate => candidate.id === id)
    if (!video) return
    dubController?.abort()
    const controller = new AbortController()
    dubController = controller
    const run = state.dubRun + 1
    state.dubRun = run
    state.dub = {
      run, id, title: mediaTitle(video), phase: 'transcribing', segments: [], translations: [], speechDone: 0, speechTotal: 0, error: null,
    }
    clearNotice()
    render({ key: 'dub-panel' })
    try {
      let response
      try {
        response = await fetch(`${API}/videos/${encodeURIComponent(id)}/dub?refresh=1`, {
          method: 'POST', signal: controller.signal,
        })
      } catch (error) {
        if (controller.signal.aborted) throw error
        throw { code: 'network' }
      }
      if ((response.headers.get('content-type') || '').includes('application/json')) {
        // The server answers with JSON when the dubbing already exists or a request fails before streaming.
        const body = await response.json()
        if (!response.ok) {
          throw body?.error && typeof body.error === 'object' ? body.error : { code: 'unknown' }
        }
        finishDub(body.audio, body.existing === true, run)
        return
      }
      await readSummaryStream(response, event => {
        if (state.dub?.run !== run || !event || typeof event !== 'object') return
        if (event.type === 'status' && ['transcribing', 'translating', 'synthesizing', 'assembling'].includes(event.phase)) {
          state.dub.phase = event.phase
          if (Number.isFinite(event.total)) state.dub.speechTotal = event.total
          renderBackground()
          return
        }
        if (event.type === 'subtitle' && typeof event.text === 'string' && event.text.trim()) {
          state.dub.segments.push({
            start: Number.isFinite(event.start) ? event.start : null,
            end: Number.isFinite(event.end) ? event.end : null,
            text: event.text,
          })
          updateDubStreamOutput()
          return
        }
        if (event.type === 'translation' && Number.isInteger(event.index) && typeof event.text === 'string' && event.text) {
          state.dub.translations[event.index] = event.text
          updateDubStreamOutput()
          return
        }
        if (event.type === 'speech') {
          if (Number.isFinite(event.done)) state.dub.speechDone = event.done
          if (Number.isFinite(event.total)) state.dub.speechTotal = event.total
          updateDubStreamOutput()
          return
        }
        if (event.type === 'error') {
          state.dub.phase = 'error'
          state.dub.error = event.error && typeof event.error === 'object' ? event.error : { code: 'unknown' }
          renderBackground()
          return
        }
        if (event.type === 'done') finishDub(event.audio, event.existing === true, run)
      })
    } catch (error) {
      if (state.dub?.run === run && !controller.signal.aborted) {
        state.dub.phase = 'error'
        state.dub.error = error && typeof error === 'object' ? error : { code: 'unknown' }
        renderBackground()
      }
    }
  }

  function finishDub(audio, existing, run) {
    if (state.dub?.run !== run || !audio || typeof audio !== 'object' || typeof audio.id !== 'string') return
    state.selected.delete(state.dub.id)
    state.dub = null
    dubController = null
    state.videos = [audio, ...state.videos.filter(video => video.id !== audio.id)]
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    applyNotice('success', message(existing ? 'notice.dubExisting' : 'notice.dubDone', { title: mediaTitle(audio) }))
    render({ key: `library-type-${state.libraryType}` })
    void loadVideos(false)
  }

  function closeDub() {
    dubController?.abort()
    dubController = null
    state.dubRun += 1
    state.dub = null
    render({ key: selectedLibraryIds().length === 1 ? 'dub-selected' : `library-type-${state.libraryType}` })
  }

  function searchTerms() {
    return state.search.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  }

  function scheduleSearch() {
    if (searchTimer !== null) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = null
      void runSearch()
    }, SEARCH_DEBOUNCE_MS)
  }

  async function runSearch(focusOverride) {
    const search = state.search
    if (searchTimer !== null) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    searchController?.abort()
    searchController = null
    const run = search.run + 1
    search.run = run
    const query = search.query.trim()
    if (query === '') {
      search.status = 'idle'
      search.error = null
      search.results = null
      search.total = 0
      search.truncated = false
      search.submitted = ''
      renderBackground(focusOverride)
      return
    }
    const controller = new AbortController()
    searchController = controller
    search.status = 'loading'
    search.error = null
    renderBackground(focusOverride)
    const params = new URLSearchParams({ q: query })
    if (search.type !== 'all') params.set('type', search.type)
    try {
      const data = await api(`/search?${params.toString()}`, { signal: controller.signal })
      if (search.run !== run || controller.signal.aborted) return
      search.results = Array.isArray(data.results) ? data.results : []
      search.total = Number.isFinite(data.total) ? data.total : search.results.length
      search.truncated = data.truncated === true
      search.submitted = query
      search.status = 'ready'
    } catch (error) {
      if (search.run !== run || controller.signal.aborted) return
      search.status = 'error'
      search.error = error
    } finally {
      if (searchController === controller) searchController = null
      if (search.run === run) renderBackground()
    }
  }

  function switchSearchType(next) {
    if (!SEARCH_TYPES.some(([value]) => value === next) || next === state.search.type) return
    state.search.type = next
    saveTabPreferences()
    void runSearch({ key: `search-type-${next}` })
  }

  function openMatch(videoId, field, start, focusKey) {
    const seconds = field === 'subtitle' ? Number.parseFloat(start) : Number.NaN
    startPlay(videoId, focusKey, Number.isFinite(seconds) ? seconds : null, field === 'summary')
  }

  function applyPendingSeek() {
    const target = state.pendingSeek
    if (target === null) return
    const player = document.getElementById('player-video')
    if (!(player instanceof HTMLMediaElement)) return
    state.pendingSeek = null
    const seek = () => {
      if (!player.isConnected) return
      try { player.currentTime = target } catch { /* the browser may refuse before metadata arrives */ }
      const playing = player.play()
      if (playing && typeof playing.catch === 'function') playing.catch(() => {})
    }
    if (player.readyState >= 1) seek()
    else player.addEventListener('loadedmetadata', seek, { once: true })
  }

  function scrollPlayerSummaryTo(terms) {
    const output = document.getElementById('player-summary-output')
    const node = output?.firstChild
    if (!output || !node || node.nodeType !== Node.TEXT_NODE) return
    const source = node.data
    const lower = source.toLowerCase()
    if (lower.length !== source.length) return
    let index = -1
    let length = 0
    for (const term of terms) {
      const found = lower.indexOf(term)
      if (found >= 0 && (index < 0 || found < index)) {
        index = found
        length = term.length
      }
    }
    if (index < 0) return
    const range = document.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + length)
    const box = output.getBoundingClientRect()
    const rect = range.getBoundingClientRect()
    output.scrollTop += rect.top - box.top - output.clientHeight / 3
  }

  function toggleOne(videoId, checked) {
    if (checked) state.selected.add(videoId)
    else state.selected.delete(videoId)
    render()
    maybeLoadSavedSummary()
  }

  function toggleAll(checked) {
    state.selected = checked ? new Set(libraryVideos().map(video => video.id)) : new Set()
    render()
    maybeLoadSavedSummary()
  }

  async function confirmDeletion() {
    const ids = selectedLibraryIds()
    if (ids.length === 0) return
    state.deleting = true
    render({ key: 'delete-confirm' })
    try {
      const data = await api('/delete', postJson({ ids }))
      const removed = new Set(ids)
      state.videos = state.videos.filter(video => !removed.has(video.id))
      if (removed.has(state.playingId)) {
        state.playingId = null
        state.pendingSeek = null
        resetPlayerSummary()
        state.videoError = false
      }
      state.selected = new Set()
      state.confirmDelete = false
      state.deleting = false
      applyNotice('success', message('notice.deleted', { count: typeof data.deleted === 'number' ? data.deleted : ids.length }))
      render({ key: 'tab-library' })
      void loadVideos(false)
    } catch (error) {
      state.deleting = false
      applyNotice('error', errorMessage(error))
      render({ key: 'delete-confirm' })
    }
  }

  function cancelDelete() {
    state.confirmDelete = false
    render({ key: 'delete-selected' })
  }

  function startPlay(videoId, focusKey, seekTo = null, focusSummary = false) {
    let video = state.videos.find(candidate => candidate.id === videoId)
    if (!video) {
      // A search result can be newer than the loaded library list.
      const found = state.search.results?.find(candidate => candidate.id === videoId)
      if (!found) return
      video = { ...found }
      state.videos = [...state.videos, video]
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    }
    state.confirmDelete = false
    state.savedScroll = els.mainScroll.scrollTop
    state.lastPlayedFocus = focusKey || `video-title-${videoId}`
    state.playingFrom = state.tab === 'search' ? 'search' : 'library'
    state.restoreScroll = 0
    state.videoError = false
    resetPlayerSummary()
    state.pendingSeek = Number.isFinite(seekTo) && seekTo > 0 ? seekTo : null
    state.pendingSummaryFocus = focusSummary
    // Timestamped subtitles are the default landing tab; only a summary search hit jumps to the summary.
    state.playerSection = focusSummary ? 'summary' : 'subtitles'
    state.playerSummaryStatus = 'empty'
    state.playingId = videoId
    render({ key: state.tab === 'library' ? 'player-video' : 'player-back' })
    if (video.hasSummary) void loadPlayerSummary(videoId)
    applyPendingSeek()
  }

  // The queue is the list the user started from, in display order: the library tab or the search results.
  function playbackQueue() {
    if (state.playingFrom === 'search') return Array.isArray(state.search.results) ? state.search.results : []
    return libraryVideos()
  }

  function playbackStepTarget(step, queue = playbackQueue()) {
    const index = queue.findIndex(video => video.id === state.playingId)
    return index < 0 ? null : queue[index + step] ?? null
  }

  function playbackFocusKey(videoId) {
    return state.playingFrom === 'search' ? `search-title-${videoId}` : `video-title-${videoId}`
  }

  function playbackCountdown(deadline, now = Date.now()) {
    // Compact clock ("29:59", "1:29:59") keeps the toolbar row short.
    return formatDuration(Math.max(0, (deadline - now) / 1000))
  }

  function currentMedia() {
    const player = document.getElementById('player-video')
    return player instanceof HTMLMediaElement ? player : null
  }

  function playMedia(player) {
    const playing = player.play()
    if (playing && typeof playing.catch === 'function') playing.catch(() => {})
  }

  function restartMedia(player) {
    try { player.currentTime = 0 } catch {
      // Seeking can fail before metadata loads; the next play still restarts.
    }
    playMedia(player)
  }

  function renderPlaybackControls() {
    const playback = state.playback
    const queue = playbackQueue()
    const index = queue.findIndex(video => video.id === state.playingId)
    const previous = playbackStepTarget(-1, queue)
    const next = playbackStepTarget(1, queue)
    const position = index < 0
      ? ''
      : `<span class="playback-position" id="playback-position" aria-label="${escapeHtml(t('playback.positionLabel', { index: index + 1, total: queue.length }))}">${index + 1} / ${queue.length}</span>`
    const stopStatus = playback.stopAt === null
      ? ''
      : `<span class="playback-status" id="playback-stop-status">${escapeHtml(t('playback.stopRemaining', { time: playbackCountdown(playback.stopAt) }))}</span>`
    // The timer box mirrors the running timer: ticking it arms the timer for the minutes shown, clearing it cancels.
    const stopActive = playback.stopAt !== null
    // One toolbar row on wide screens; the stylesheet stacks the groups when the row would not fit.
    return `
      <div class="playback-controls" role="group" aria-label="${escapeHtml(t('playback.label'))}">
        <div class="playback-group playback-steps">
          <button type="button" class="btn btn-secondary btn-small btn-icon" data-action="playback-step" data-step="-1" data-focus="playback-previous" aria-label="${escapeHtml(t('playback.previous'))}" title="${escapeHtml(t('playback.previous'))}"${previous ? '' : ' disabled'}>${ICONS.skipBack}</button>
          ${position}
          <button type="button" class="btn btn-secondary btn-small btn-icon" data-action="playback-step" data-step="1" data-focus="playback-next" aria-label="${escapeHtml(t('playback.next'))}" title="${escapeHtml(t('playback.next'))}"${next ? '' : ' disabled'}>${ICONS.skipForward}</button>
        </div>
        <div class="playback-group playback-timers">
          <label class="playback-field">
            <span class="playback-label">${escapeHtml(t('playback.modeLabel'))}</span>
            <select id="playback-mode" class="settings-input playback-select" data-playback-option="mode" data-focus="playback-mode">
              ${PLAYBACK_QUEUE_MODES.map(([mode, labelKey]) => `<option value="${mode}"${playback.queueMode === mode ? ' selected' : ''}>${escapeHtml(t(labelKey))}</option>`).join('')}
            </select>
          </label>
          <div class="playback-field playback-stop">
            <label class="check-label">
              <input type="checkbox" id="playback-stop-toggle" class="checkbox" data-playback-option="stopToggle" data-focus="playback-stop-toggle" aria-describedby="playback-stop-status"${stopActive ? ' checked' : ''}>
              <span>${escapeHtml(t('playback.stopLabel'))}</span>
            </label>
            <input
              type="number"
              id="playback-stop"
              class="settings-input playback-minutes"
              data-playback-option="stop"
              data-focus="playback-stop"
              inputmode="numeric"
              min="1"
              max="${PLAYBACK_STOP_MAX_MINUTES}"
              step="1"
              aria-label="${escapeHtml(t('playback.stopMinutesLabel'))}"
              value="${playback.stopMinutes}"
            >
            <span class="playback-unit">${escapeHtml(t('playback.stopUnit'))}</span>
          </div>
          ${stopStatus}
        </div>
      </div>
    `
  }

  // Patch only the controls: a full render would rebuild the media element and restart the item.
  function updatePlaybackControls() {
    const container = document.getElementById('playback-controls')
    if (!container) return
    const focusInfo = captureFocus()
    container.innerHTML = renderPlaybackControls()
    restoreFocus(focusInfo)
  }

  function updatePlaybackCountdown(now = Date.now()) {
    const playback = state.playback
    if (playback.stopAt === null) return
    const stop = document.getElementById('playback-stop-status')
    if (stop && playback.stopAt !== null) stop.textContent = t('playback.stopRemaining', { time: playbackCountdown(playback.stopAt, now) })
  }

  function tickPlaybackTimers(now = Date.now()) {
    if (state.playingId === null) return
    const playback = state.playback
    let rebuilt = false
    if (playback.stopAt !== null && now >= playback.stopAt) {
      // The minutes stay as entered; only the running timer ends, which also clears the timer box.
      playback.stopAt = null
      rebuilt = true
      const player = currentMedia()
      if (player) player.pause()
      applyNotice('success', message('playback.stoppedNotice'))
    }
    if (!rebuilt) {
      updatePlaybackCountdown(now)
      return
    }
    renderChrome()
    updatePlaybackControls()
  }

  function finishPlaybackItem(player) {
    const playback = state.playback
    if (playback.queueMode === 'off') return
    if (playback.queueMode === 'repeat') {
      restartMedia(player)
      return
    }
    const queue = playbackQueue()
    const next = playbackStepTarget(1, queue) ?? (playback.queueMode === 'loop' ? queue[0] ?? null : null)
    if (!next) return
    if (next.id === state.playingId) {
      restartMedia(player)
      return
    }
    startPlay(next.id, playbackFocusKey(next.id))
  }

  function stepPlayback(step) {
    const target = playbackStepTarget(step)
    if (!target || state.playingId === null) return
    startPlay(target.id, playbackFocusKey(target.id))
  }

  function setQueueMode(mode) {
    if (!PLAYBACK_QUEUE_MODES.some(([value]) => value === mode) || mode === state.playback.queueMode) return
    state.playback.queueMode = mode
    savePlaybackPreferences()
    updatePlaybackControls()
  }

  function setStopEnabled(enabled) {
    const playback = state.playback
    if (enabled === (playback.stopAt !== null)) return
    playback.stopAt = enabled ? Date.now() + playback.stopMinutes * 60_000 : null
    updatePlaybackControls()
  }

  function setStopMinutes(raw) {
    const minutes = Math.floor(Number(raw))
    const playback = state.playback
    // Empty, zero, negative, or non-numeric entries are ignored; the field snaps back to the last valid minutes.
    if (raw === '' || !Number.isFinite(minutes) || minutes < 1) {
      updatePlaybackControls()
      return
    }
    playback.stopMinutes = Math.min(minutes, PLAYBACK_STOP_MAX_MINUTES)
    savePlaybackPreferences()
    // A running timer follows the new value; an idle one only remembers it.
    if (playback.stopAt !== null) playback.stopAt = Date.now() + playback.stopMinutes * 60_000
    updatePlaybackControls()
  }

  function resetPlaybackTimers() {
    state.playback.stopAt = null
  }

  function handleMediaEnded(event) {
    const target = event.target
    if (target instanceof HTMLMediaElement && target.id === 'player-video' && state.playingId !== null) finishPlaybackItem(target)
  }

  function handlePlaybackTiming(event) {
    if (event.target instanceof HTMLMediaElement && event.target.id === 'player-video') tickPlaybackTimers()
  }

  function seekPlayerSubtitle(rawSeconds) {
    const seconds = Number(rawSeconds)
    if (!Number.isFinite(seconds) || seconds < 0) return
    const player = document.getElementById('player-video')
    if (!(player instanceof HTMLMediaElement)) return
    try { player.currentTime = seconds } catch { return }
    syncPlayerSubtitles(seconds)
    const playing = player.play()
    if (playing && typeof playing.catch === 'function') playing.catch(() => {})
  }

  function summarizeCurrentPlayer() {
    const video = state.videos.find(candidate => candidate.id === state.playingId)
    if (!video || summaryBusy()) return
    state.selected = new Set([video.id])
    void startSummary(video.id)
  }

  function stopPlay() {
    const focus = state.lastPlayedFocus
    state.tab = state.playingFrom
    saveTabPreferences()
    state.playingId = null
    resetPlaybackTimers()
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.restoreScroll = state.savedScroll
    render(focus ? { key: focus } : null)
  }

  function switchLibraryType(next) {
    if (!LIBRARY_TYPES.includes(next) || next === state.libraryType) return
    state.libraryType = next
    saveTabPreferences()
    state.selected = new Set()
    state.confirmDelete = false
    state.playingId = null
    resetPlaybackTimers()
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.restoreScroll = 0
    render({ key: `library-type-${next}` })
  }

  function switchTab(next) {
    if (!TAB_ORDER.includes(next)) return
    state.tab = next
    saveTabPreferences()
    state.playingId = null
    resetPlaybackTimers()
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.confirmDelete = false
    state.formError = null
    state.channelFormError = null
    state.channelFormErrorField = null
    state.restoreScroll = 0
    render({ key: `tab-${next}` })
    if (next === 'settings') void loadSettings()
    if (next === 'channels') loadOpenChannelVideos()
  }

  function dismissNotice() {
    clearNotice()
    renderChrome()
    focusByKey(`tab-${state.tab}`)
  }

  async function pollJobs() {
    if (pollInFlight) return
    pollInFlight = true
    let nextDelay = 3000
    try {
      const data = await api('/jobs')
      const list = Array.isArray(data.jobs) ? data.jobs : []
      const signature = JSON.stringify(list)
      let changed = false
      if (signature !== state.jobsSignature) {
        state.jobsSignature = signature
        state.jobs = list
        changed = true
      }
      const firstPoll = state.firstPoll
      let completed = null
      let failedJob = null
      let needsRefresh = false
      for (const job of list) {
        if (job.status === 'done') {
          const previousStatus = state.jobStates.get(job.id)
          const tracked = state.tracked.has(job.id)
          if (tracked || (!firstPoll && previousStatus !== 'done')) completed = job
          else if (firstPoll) needsRefresh = true
          state.tracked.delete(job.id)
        } else if (job.status === 'error') {
          const previousStatus = state.jobStates.get(job.id)
          const tracked = state.tracked.has(job.id)
          if (tracked || (!firstPoll && previousStatus && previousStatus !== 'error')) failedJob = job
          state.tracked.delete(job.id)
        }
      }
      state.jobStates = new Map(list.map(job => [job.id, job.status]))
      state.firstPoll = false
      const activeSignature = list
        .filter(job => job.status === 'queued' || job.status === 'running')
        .map(job => job.id)
        .join(',')
      const activeChanged = activeSignature !== state.activeJobsSignature
      state.activeJobsSignature = activeSignature
      const liveIds = new Set(list.map(job => job.id))
      for (const id of [...state.tracked]) {
        if (!liveIds.has(id)) {
          state.tracked.delete(id)
          needsRefresh = true
        }
      }
      if (state.pollFailed) {
        state.pollFailed = false
        needsRefresh = true
      }
      if (completed) {
        needsRefresh = true
        const params = { title: mediaTitle(completed) }
        if (completed.syncError) params.failure = errorMessage(completed.syncError)
        applyNotice(completed.syncError ? 'error' : 'success', message(
          completed.syncError ? 'notice.downloadSyncFailed' : 'notice.downloadComplete',
          params,
        ))
        changed = true
      }
      if (failedJob) {
        applyNotice('error', message('notice.downloadFailed', { title: mediaTitle(failedJob) }))
        changed = true
      }
      if (needsRefresh) {
        void loadVideos(false)
      } else if (changed) {
        if (state.tab === 'download' && !playerMounted()) render()
        else if (state.tab === 'channels' && activeChanged) renderBackground()
        else renderChrome()
      }
      if (list.some(job => job.status === 'queued' || job.status === 'running')) nextDelay = 1000
    } catch {
      state.pollFailed = true
      nextDelay = 5000
    } finally {
      pollInFlight = false
      pollTimer = setTimeout(() => { void pollJobs() }, nextDelay)
    }
  }

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null
    if (!target) return
    const action = target.dataset.action
    if (action === 'toggle-language') {
      toggleLanguage()
      return
    }
    if (action === 'toggle-theme') {
      toggleTheme()
      return
    }
    if (action === 'retry-channels') {
      void loadChannels()
      return
    }
    if (action === 'sync-channels') {
      void syncChannels()
      return
    }
    if (action === 'remove-channel') {
      void removeChannel(target.dataset.channelKey)
      return
    }
    if (action === 'toggle-channel') {
      toggleChannel(target.dataset.channelKey)
      return
    }
    if (action === 'refresh-channel-feed' || action === 'retry-channel-feed') {
      void loadChannelVideos(target.dataset.channelKey, action === 'refresh-channel-feed')
      return
    }
    if (action === 'download-channel-video') {
      void downloadChannelVideo(target.dataset.channelKey, target.dataset.videoId, target.dataset.downloadType)
      return
    }
    if (action === 'tab') {
      switchTab(target.dataset.tab)
      return
    }
    if (action === 'retry-settings') {
      void loadSettings()
      return
    }
    if (action === 'settings-section') {
      switchSettingsSection(target.dataset.settingsSection)
      return
    }
    if (action === 'test-settings') {
      void testSettingsModel(target.dataset.model)
      return
    }
    if (action === 'reset-settings') {
      void resetSettings(target.dataset.focus)
      return
    }
    if (action === 'library-type') {
      switchLibraryType(target.dataset.libraryType)
      return
    }
    if (action === 'download-section') {
      switchDownloadSection(target.dataset.downloadSection)
      return
    }
    if (action === 'search-type') {
      switchSearchType(target.dataset.searchType)
      return
    }
    if (action === 'retry-search') {
      void runSearch()
      return
    }
    if (action === 'open-match') {
      openMatch(target.dataset.videoId, target.dataset.matchField, target.dataset.matchStart, target.dataset.focus)
      return
    }
    if (action === 'player-section') {
      switchPlayerSection(target.dataset.playerSection)
      return
    }
    if (action === 'summary-section') {
      switchSummarySection(target.dataset.summarySection)
      return
    }
    if (action === 'seek-subtitle') {
      seekPlayerSubtitle(target.dataset.seconds)
      return
    }
    if (action === 'summarize-current') {
      summarizeCurrentPlayer()
      return
    }
    if (action === 'playback-step') {
      stepPlayback(Number(target.dataset.step))
      return
    }
    if (action === 'play') {
      startPlay(target.dataset.videoId, target.dataset.focus)
      return
    }
    if (action === 'back') {
      stopPlay()
      return
    }
    if (action === 'dismiss-notice') {
      dismissNotice()
      return
    }
    if (action === 'go-download') {
      switchTab('download')
      return
    }
    if (action === 'retry-load') {
      void loadVideos(true)
      return
    }
    if (action === 'refresh-library') {
      void loadVideos(false)
      return
    }
    if (action === 'upload-selected') {
      void uploadSelected()
      return
    }
    if (action === 'convert-audio') {
      void convertSelected()
      return
    }
    if (action === 'summarize-selected') {
      void summarizeSelected()
      return
    }
    if (action === 'close-summary') {
      closeSummary()
      return
    }
    if (action === 'dub-selected') {
      void dubSelected()
      return
    }
    if (action === 'close-dub') {
      closeDub()
      return
    }
    if (action === 'delete-selected') {
      if (selectedLibraryIds().length === 0 || state.deleting) return
      state.confirmDelete = true
      render({ key: 'delete-confirm' })
      return
    }
    if (action === 'cancel-delete') {
      cancelDelete()
      return
    }
    if (action === 'confirm-delete') {
      void confirmDeletion()
      return
    }
    if (action === 'retry-job') {
      void retryJob(target.dataset.jobId)
      return
    }
    if (action === 'dismiss-job') {
      void dismissJob(target.dataset.jobId)
    }
  }

  function handleSubmit(event) {
    const form = event.target
    if (!(form instanceof HTMLFormElement)) return
    if (form.dataset?.questionId) {
      event.preventDefault()
      void askQuestion(form.dataset.questionId)
      return
    }
    if (form.id === 'channel-form') {
      event.preventDefault()
      addChannel()
      return
    }
    if (form.id === 'search-form') {
      event.preventDefault()
      void runSearch()
      return
    }
    if (form.id === 'settings-form') {
      event.preventDefault()
      void saveSettings(event.submitter?.dataset.focus)
      return
    }
    if (form.id === 'third-party-download-form') {
      event.preventDefault()
      applyNotice('info', message('download.thirdPartyPending'))
      renderChrome()
      return
    }
    if (form.id !== 'download-form') return
    event.preventDefault()
    void submitDownload(event.submitter?.value || 'video')
  }

  function handleInput(event) {
    const target = event.target
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return
    if (target.dataset.questionId) {
      questionSession(target.dataset.questionId).draft = target.value
      return
    }
    if (target.dataset.settingModel && target.dataset.settingField) {
      const model = target.dataset.settingModel
      const field = target.dataset.settingField
      if (!state.settings.drafts || !SETTINGS_FIELDS[model]?.includes(field) || settingsBusy()) return
      state.settings.drafts[model][field] = target.value
      invalidateSettingsTests(model)
      updateSettingsSaveButtons()
      return
    }
    if (target.dataset.downloadSetting) {
      const field = target.dataset.downloadSetting
      if (!state.settings.downloadDraft || settingsBusy()) return
      if (!Object.hasOwn(DOWNLOAD_NUMBER_SETTINGS, field)) return
      state.settings.downloadDraft[field] = target.value
      state.settings.formError = null
      updateSettingsSaveButtons()
      return
    }
    if (target.id === 'video-url') {
      state.url = target.value
      return
    }
    if (target.id === 'third-party-video-url') {
      state.thirdPartyUrl = target.value
      return
    }
    if (target.id === 'channel-url') {
      state.channelUrl = target.value
      return
    }
    if (target.id === 'search-input') {
      state.search.query = target.value
      if (!event.isComposing && !composing) scheduleSearch()
    }
  }

  function flushDeferredRender() {
    if (!deferredRender) return
    deferredRender = false
    render()
  }

  function handleCompositionStart() {
    composing = true
  }

  function handleCompositionEnd(event) {
    composing = false
    const target = event.target
    if (target instanceof HTMLInputElement && target.id === 'search-input') {
      state.search.query = target.value
      scheduleSearch()
    }
    flushDeferredRender()
  }

  function handleBlur() {
    if (!composing) return
    composing = false
    flushDeferredRender()
  }

  function handleChange(event) {
    const target = event.target
    if (target instanceof HTMLSelectElement) {
      if (target.dataset.playbackOption === 'mode') {
        setQueueMode(target.value)
        return
      }
      if (target.dataset.downloadOption === 'resolution') {
        if (DOWNLOAD_VIDEO_RESOLUTIONS.includes(target.value)) state.videoResolution = target.value
        return
      }
      if (target.dataset.downloadOption === 'audioQuality') {
        if (DOWNLOAD_AUDIO_QUALITIES.includes(target.value)) state.audioQuality = target.value
        return
      }
      if (target.dataset.settingModel === 'tts' && target.dataset.settingField === 'provider') {
        changeTtsProvider(target.value)
      } else if (target.dataset.settingModel === 'asr' && target.dataset.settingField === 'type') {
        changeAsrType(target.value)
      } else if (target.dataset.settingModel && target.dataset.settingField) {
        const model = target.dataset.settingModel
        const field = target.dataset.settingField
        if (!state.settings.drafts || !SETTINGS_FIELDS[model]?.includes(field) || settingsBusy()) return
        state.settings.drafts[model][field] = target.value
        invalidateSettingsTests(model)
        updateSettingsSaveButtons()
      }
      return
    }
    if (!(target instanceof HTMLInputElement)) return
    if (target.dataset.playbackOption === 'stopToggle') {
      setStopEnabled(target.checked)
      return
    }
    if (target.dataset.playbackOption === 'stop') {
      setStopMinutes(target.value)
      return
    }
    if (target.id === 'download-auto-sync') {
      if (!state.settings.download || settingsBusy()) return
      state.settings.downloadDraft.autoSync = target.checked
      state.settings.formError = null
      updateSettingsSaveButtons()
      return
    }
    if (target.id === 'select-all') {
      toggleAll(target.checked)
      return
    }
    if (target.dataset.select === 'video') {
      toggleOne(target.dataset.videoId, target.checked)
    }
  }

  function cycle(order, current, key, step) {
    if (key === 'Home') return order[0]
    if (key === 'End') return order[order.length - 1]
    const index = Math.max(0, order.indexOf(current))
    return order[(index + step + order.length) % order.length]
  }

  function handleKeyDown(event) {
    const target = event.target instanceof Element ? event.target : null
    const tab = target ? target.closest('[role="tab"]') : null
    const channelTab = tab?.dataset.action === 'toggle-channel'
    const verticalTab = ['toggle-channel', 'download-section', 'library-type', 'settings-section'].includes(tab?.dataset.action)
    if (tab && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'
      || (verticalTab && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
      || event.key === 'Home' || event.key === 'End')) {
      event.preventDefault()
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
      if (channelTab) {
        toggleChannel(cycle(state.favoriteChannels.map(channel => channel.key), tab.dataset.channelKey, event.key, step))
        return
      }
      if (tab.dataset.action === 'download-section') {
        switchDownloadSection(cycle(DOWNLOAD_SECTION_ORDER, tab.dataset.downloadSection, event.key, step))
        return
      }
      if (tab.dataset.action === 'library-type') {
        switchLibraryType(cycle(['video', 'audio'], tab.dataset.libraryType, event.key, step))
        return
      }
      if (tab.dataset.action === 'search-type') {
        switchSearchType(cycle(SEARCH_TYPES.map(([value]) => value), tab.dataset.searchType, event.key, step))
        return
      }
      if (tab.dataset.action === 'settings-section') {
        switchSettingsSection(cycle(SETTINGS_SECTION_ORDER, tab.dataset.settingsSection, event.key, step))
        return
      }
      if (tab.dataset.action === 'player-section') {
        switchPlayerSection(cycle(PLAYER_SECTION_ORDER, tab.dataset.playerSection, event.key, step))
        return
      }
      if (tab.dataset.action === 'summary-section') {
        switchSummarySection(cycle(PLAYER_SECTION_ORDER, tab.dataset.summarySection, event.key, step))
        return
      }
      switchTab(cycle(TAB_ORDER, tab.dataset.tab, event.key, step))
      return
    }
    if (event.key === 'Escape' && state.confirmDelete && !state.deleting) {
      event.preventDefault()
      event.stopPropagation()
      cancelDelete()
      return
    }
  }

  function handleMediaError(event) {
    const target = event.target
    if (target instanceof HTMLMediaElement && target.id === 'player-video') {
      if (state.playingId !== null && !state.videoError) {
        state.videoError = true
        render()
      }
      return
    }
    if (target instanceof HTMLImageElement
      && (target.classList.contains('cover-img')
        || target.classList.contains('audio-poster')
        || target.classList.contains('channel-feed-img')
        || target.classList.contains('channel-avatar'))) {
      target.hidden = true
    }
  }

  function handleSubtitleTiming(event) {
    const target = event.target
    if (target instanceof HTMLMediaElement && target.id === 'player-video') {
      syncPlayerSubtitles(target.currentTime)
    }
  }

  document.addEventListener('click', handleClick)
  document.addEventListener('submit', handleSubmit)
  document.addEventListener('input', handleInput)
  document.addEventListener('change', handleChange)
  document.addEventListener('keydown', handleKeyDown)
  document.addEventListener('compositionstart', handleCompositionStart)
  document.addEventListener('compositionend', handleCompositionEnd)
  document.addEventListener('blur', handleBlur, true)
  els.content.addEventListener('error', handleMediaError, true)
  els.content.addEventListener('timeupdate', handleSubtitleTiming, true)
  els.content.addEventListener('seeked', handleSubtitleTiming, true)
  els.content.addEventListener('loadedmetadata', handleSubtitleTiming, true)
  // Media events do not bubble, so the capture phase on document is where they can be observed.
  document.addEventListener('ended', handleMediaEnded, true)
  document.addEventListener('timeupdate', handlePlaybackTiming, true)

  applyStaticTranslations()
  window.setInterval(syncAutomaticTheme, 60_000)
  // timeupdate drives the countdowns while playing; this tick also covers a paused player.
  window.setInterval(() => tickPlaybackTimers(), 1000)

  // Let the initial fetch paint the loading state and the tab controls.
  void loadVideos(true)
  void pollJobs()
  void loadChannels()
  if (state.tab === 'settings') void loadSettings()
})()
