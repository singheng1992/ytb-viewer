(() => {
  'use strict'

  const API = '/api'

  const els = {
    content: document.getElementById('content'),
    mainScroll: document.getElementById('main-scroll'),
    noticeArea: document.getElementById('notice-area'),
    liveStatus: document.getElementById('live-status'),
    liveAlert: document.getElementById('live-alert'),
    tabDownload: document.getElementById('tab-download'),
    tabLibrary: document.getElementById('tab-library'),
    tabSearch: document.getElementById('tab-search'),
    libraryCount: document.getElementById('library-count'),
  }

  const state = {
    tab: 'download',
    videos: [],
    libraryType: 'video',
    videosStatus: 'loading',
    videosError: null,
    jobs: [],
    jobsSignature: '',
    url: '',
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
    pendingRecognition: new Map(),
    recognitionQueue: [],
    summary: null,
    summaryRun: 0,
    playerSubtitles: [],
    playerSummaryText: '',
    playerSummaryStatus: 'idle',
    playerSummaryError: null,
    playerSummaryRun: 0,
    playerActiveSubtitle: -1,
    search: {
      query: '',
      submitted: '',
      type: 'all',
      status: 'idle',
      error: null,
      results: null,
      total: 0,
      truncated: false,
      run: 0,
    },
  }

  let noticeTimer = null
  let pollTimer = null
  let pollInFlight = false
  let renderedNotice = null
  let summaryController = null
  let searchController = null
  let searchTimer = null
  let composing = false
  let deferredRender = false

  const TAB_ORDER = ['download', 'library', 'search']
  const SEARCH_TYPES = [['all', '全部'], ['video', '视频'], ['audio', '音频']]
  const SEARCH_DEBOUNCE_MS = 300

  const ERROR_MESSAGES = {
    network: '无法连接到服务，请检查网络或确认服务正在运行。',
    unauthorized: '需要登录认证，请刷新页面并输入正确的用户名和密码。',
    invalid_url: '请输入 YouTube 视频链接或 B 站 BV、av 视频页链接。',
    invalid_query: '请输入 1 到 100 个字符的搜索关键词，最多 8 个。',
    ffmpeg_required: '此操作需要 ffmpeg，请确认服务端已安装并可用。',
    upload_config: '请配置接收端的 HTTPS 地址 CLOUD_URL 和上传令牌 UPLOAD_TOKEN。',
    upload_denied: '接收端拒绝上传，请检查两端的 UPLOAD_TOKEN。',
    upload_size: '文件超过接收端或反向代理的大小限制。',
    upload_failed: '上传失败，请检查接收端地址、网络和可用空间。',
    conversion_active: '该视频的音频正在生成，请等待当前转换完成。',
    conversion_failed: '转为音频失败，请确认视频包含可解码的音轨。',
    conversion_timeout: '转为音频超时，请稍后重试。',
    file_exists: '目标音频文件已存在，但库存记录不完整，请检查数据目录。',
    asr_config: '请检查 ASR_BASE_URL 和 ASR_MODEL 配置。',
    chat_config: '请检查 CHAT_BASE_URL、CHAT_MODEL 和提示词配置。',
    audio_extract_failed: '无法从该文件提取音轨，请确认文件包含可解码的音频。',
    asr_failed: '字幕识别失败，请检查 ASR 服务、模型名称和 API 密钥。',
    asr_empty: 'ASR 服务没有返回可识别的字幕。',
    chat_failed: '内容总结失败，请检查对话模型服务、模型名称和 API 密钥。',
    chat_empty: '对话模型没有返回内容总结。',
    summary_timeout: '识别或总结超时，请稍后重试。',
    summary_active: '该媒体正在识别或总结，请等待当前任务完成。',
    summary_corrupt: '已保存的识别结果已损坏，请检查 data/summaries 中对应的 JSON 文件。',
    invalid_json: '请求内容无法解析。',
    body_too_large: '请求内容过大。',
    nothing_selected: '请先选择要操作的项目。',
    not_found: '找不到请求的内容。',
    library_corrupt: '库存文件已损坏，请检查服务端的 data/library.json。',
    ytdlp_not_found: '服务端找不到 yt-dlp，请确认容器镜像或 YTDLP_PATH 配置。',
    metadata_failed: '无法读取视频信息。请检查服务器能否访问该视频，以及视频是否需要登录。',
    download_failed: '下载失败。若服务端网络受限，可在 YTDLP_ARGS 中配置 --proxy。',
    no_compatible_format: '这个视频没有可在无 ffmpeg 时保存的音视频合一格式。请安装 ffmpeg 后重试。',
    spawn_failed: '无法启动 yt-dlp 进程。',
    job_active: '任务仍在进行中。',
    internal_error: '服务器内部错误。',
    method_not_allowed: '不支持的请求方法。',
    unknown: '发生了未知错误。',
  }

  const PHASE_LABELS = {
    queued: '排队中',
    metadata: '读取视频信息',
    downloading: '正在下载',
    finalize: '正在保存',
  }

  const ICONS = {
    play: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>',
    film: '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="14" rx="4"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor" stroke="none"/></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h16"/><path d="M9 7V4.8h6V7"/><path d="M6.5 7l.8 12.2h9.4L17.5 7"/><path d="M10 11v4.5M14 11v4.5"/></svg>',
    back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>',
    calendar: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4" y="5.5" width="16" height="14" rx="3"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/></svg>',
    close: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    error: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.4" r="0.8" fill="currentColor" stroke="none"/></svg>',
    search: '<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/></svg>',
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

  function formatDateTime(value) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return String(value)
    try {
      return new Intl.DateTimeFormat('zh-CN', {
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
    const base = (code && ERROR_MESSAGES[code]) || ERROR_MESSAGES.unknown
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
    return PHASE_LABELS[phase] || PHASE_LABELS.queued
  }

  function videoStreamUrl(id) {
    return `${API}/videos/${encodeURIComponent(id)}/stream`
  }

  function videoThumbnailUrl(id) {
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
    return ['loading', 'transcribing', 'summarizing'].includes(state.summary?.phase)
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
    if (active instanceof HTMLInputElement
      && (active.type === 'text' || active.type === 'url' || active.type === 'search')) {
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
      && target instanceof HTMLInputElement) {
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
      && target instanceof HTMLInputElement) {
      try {
        target.setSelectionRange(info.start, info.end)
      } catch {
        // Selection restoration is best effort.
      }
    }
  }

  function applyNotice(kind, text) {
    state.notice = { kind, text }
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
    const status = state.notice && state.notice.kind !== 'error' ? state.notice.text : ''
    const alert = state.notice && state.notice.kind === 'error' ? state.notice.text : ''
    if (els.liveStatus.textContent !== status) els.liveStatus.textContent = status
    if (els.liveAlert.textContent !== alert) els.liveAlert.textContent = alert
  }

  function updateNoticeArea() {
    if (state.notice === renderedNotice) return
    renderedNotice = state.notice
    if (!state.notice) {
      els.noticeArea.hidden = true
      els.noticeArea.innerHTML = ''
      return
    }
    const notice = state.notice
    els.noticeArea.hidden = false
    els.noticeArea.innerHTML = `
      <div class="notice notice-${escapeHtml(notice.kind)}">
        <span>${escapeHtml(notice.text)}</span>
        <button type="button" class="notice-close" data-action="dismiss-notice" data-focus="notice-close" aria-label="关闭通知">
          ${ICONS.close}
        </button>
      </div>
    `
  }

  function updateHeader() {
    const tabs = { download: els.tabDownload, library: els.tabLibrary, search: els.tabSearch }
    for (const [name, element] of Object.entries(tabs)) {
      const selected = state.tab === name
      element.setAttribute('aria-selected', selected ? 'true' : 'false')
      element.tabIndex = selected ? 0 : -1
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
    els.content.innerHTML = state.tab === 'download'
      ? renderDownloadTab()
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

  function renderDownloadTab() {
    const errorId = state.formError ? 'form-error' : ''
    const describedBy = errorId ? `${errorId} download-hint` : 'download-hint'
    const orderedJobs = [...state.jobs].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    const activeJobs = orderedJobs.filter(job => job.status === 'queued' || job.status === 'running')
    const failedJobs = orderedJobs.filter(job => job.status === 'error')
    const formHtml = `
      <div class="card">
        <h2 class="section-title">新建下载</h2>
        <form class="form" id="download-form" novalidate>
          <label class="field-label" for="video-url">目前支持 YouTube、哔哩哔哩</label>
          <div class="form-row">
            <input
              id="video-url"
              class="url-input"
              data-focus="url-input"
              type="url"
              inputmode="url"
              autocomplete="off"
              spellcheck="false"
              placeholder="粘贴 YouTube 或 B 站视频链接"
              value="${escapeHtml(state.url)}"
              aria-invalid="${state.formError ? 'true' : 'false'}"
              aria-describedby="${describedBy}"
            >
            <div class="download-actions">
              <button type="submit" value="video" class="btn btn-primary download-btn" data-focus="download-button"${state.submitting ? ' disabled' : ''}>${state.submitting === 'video' ? '提交中…' : '下载视频'}</button>
              <button type="submit" value="audio" class="btn btn-secondary download-btn" data-focus="audio-button" title="下载 MP3 音频"${state.submitting ? ' disabled' : ''}>${state.submitting === 'audio' ? '提交中…' : '下载音频'}</button>
              <button type="submit" value="audio-summary" class="btn btn-secondary download-btn" data-focus="audio-summary-button" title="下载 MP3 音频，自动识别字幕并生成内容总结"${state.submitting ? ' disabled' : ''}>${state.submitting === 'audio-summary' ? '提交中…' : '下载并识别'}</button>
            </div>
          </div>
          ${state.formError
            ? `<p id="form-error" class="inline-error" role="alert">${escapeHtml(state.formError)}</p>`
            : ''}
          <p id="download-hint" class="hint">视频保留原声，音频单独保存为 MP3；「下载并识别」会在音频保存后自动识别字幕并生成内容总结。</p>
        </form>
      </div>
    `
    const activeHtml = activeJobs.length > 0
      ? `
        <section class="jobs" aria-label="下载任务">
          <h2 class="section-title">下载任务</h2>
          ${activeJobs.map(renderJob).join('')}
        </section>
      `
      : ''
    const failedHtml = failedJobs.length > 0
      ? `
        <section class="failures" aria-label="失败的下载">
          ${failedJobs.map(renderFailedJob).join('')}
        </section>
      `
      : ''
    return `${formHtml}${activeHtml}${failedHtml}`
  }

  function renderJob(job) {
    const title = mediaTitle(job)
    const autoRecognize = state.pendingRecognition.has(job.id)
    const percent = Math.max(0, Math.min(100, Number(job.progress) || 0))
    const unfinished = job.phase === 'queued' || job.phase === 'metadata'
    const indeterminate = unfinished || percent <= 0
    const progressValue = indeterminate ? '' : ` value="${Math.round(percent)}"`
    const percentLabel = indeterminate ? '' : `<span class="job-percent" aria-hidden="true">${Math.round(percent)}%</span>`
    return `
      <div class="job">
        <div class="job-head">
          <div class="job-title-wrap">
            <span class="job-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
            <span class="job-phase">${escapeHtml(phaseLabel(job.phase))}${autoRecognize ? ' · 完成后自动识别' : ''}</span>
          </div>
          ${percentLabel}
        </div>
        <progress
          class="progress"
          max="100"${progressValue}
          aria-label="下载进度：${escapeHtml(title)}"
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
          <span class="error-head">${ICONS.error}<strong>下载失败</strong></span>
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
          >${retrying ? '正在重试…' : '重试'}</button>
          <button
            type="button"
            class="btn btn-ghost btn-small"
            data-action="dismiss-job"
            data-job-id="${escapeHtml(job.id)}"
            ${retrying ? 'disabled' : ''}
          >忽略</button>
        </div>
      </div>
    `
  }

  function renderLibraryTypeTabs() {
    const videoCount = state.videos.filter(video => video.type !== 'audio').length
    const audioCount = state.videos.length - videoCount
    return `
      <div class="tabs library-type-tabs" role="tablist" aria-label="库存类型">
        ${['video', 'audio'].map(type => {
          const selected = state.libraryType === type
          const label = type === 'video' ? '视频' : '音频'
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
            >${label}<span class="tab-count">${count}</span></button>
          `
        }).join('')}
      </div>
    `
  }

  function renderLibraryTab() {
    if (state.videosStatus === 'loading' && state.videos.length === 0) {
      return `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>正在加载库存…</p>
        </div>
      `
    }
    if (state.videosStatus === 'error' && state.videos.length === 0) {
      return `
        <div class="state" role="alert">
          <span class="state-icon">${ICONS.film}</span>
          <h2>无法加载库存</h2>
          <p>${escapeHtml(errorText(state.videosError))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-load">重试</button>
        </div>
      `
    }
    if (state.videos.length === 0) {
      return `
        <div class="state">
          <span class="state-icon">${ICONS.film}</span>
          <h2>库存还是空的</h2>
          <p>暂无已下载的视频或音频。</p>
          <button type="button" class="btn btn-primary" data-action="go-download" data-focus="go-download">去下载</button>
        </div>
      `
    }

    const errorBanner = state.videosStatus === 'error'
      ? `
        <div class="notice notice-error" role="alert">
          <span>${escapeHtml(errorText(state.videosError))}</span>
          <button type="button" class="btn btn-secondary btn-small notice-action" data-action="refresh-library">重试</button>
        </div>
      `
      : ''
    const items = libraryVideos()
    if (items.length === 0) {
      const label = state.libraryType === 'video' ? '视频' : '音频'
      return `
        ${errorBanner}
        ${renderLibraryTypeTabs()}
        <div class="state" id="library-panel" role="tabpanel" aria-labelledby="library-tab-${state.libraryType}">
          <span class="state-icon">${ICONS.film}</span>
          <h2>暂无${label}</h2>
          <p>当前页签没有已下载的${label}。</p>
          <button type="button" class="btn btn-primary" data-action="go-download" data-focus="go-download">去下载</button>
        </div>
      `
    }
    const selectedCount = selectedLibraryIds().length
    const summarizing = state.libraryType === 'audio' && summaryBusy()
    const converting = state.libraryType === 'video' && state.convertingId !== null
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
            <strong id="confirm-title">删除 ${selectedCount} 项？</strong>
            <p id="confirm-body">媒体文件和封面会从磁盘移除，此操作无法撤销。</p>
          </div>
          <div class="confirm-actions">
            <button type="button" class="btn btn-secondary btn-small" data-action="cancel-delete"${state.deleting ? ' disabled' : ''}>取消</button>
            <button type="button" class="btn btn-danger-filled btn-small" data-action="confirm-delete"${state.deleting ? ' disabled' : ''}>
              ${state.deleting ? '正在删除…' : '删除'}
            </button>
          </div>
        </div>
      `
      : ''
    return `
      ${errorBanner}
      ${renderLibraryTypeTabs()}
      <div class="library-head">
        <div class="library-head-main">
          <h2 class="section-title">已下载</h2>
          <p class="muted">共 ${items.length} 项</p>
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
            <span>全选</span>
          </label>
          <span class="selected-count" aria-live="polite">已选 ${selectedCount} 个</span>
          <button type="button" class="btn btn-primary btn-small" data-action="upload-selected" data-focus="upload-selected"
            ${!selectedCount || state.uploadProgress || state.deleting || state.confirmDelete || summarizing || converting ? 'disabled' : ''}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-7 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/></svg>
            ${state.uploadProgress || '上传'}
          </button>
          ${state.libraryType === 'video' ? `
            <button
              type="button"
              class="btn btn-secondary btn-small"
              data-action="convert-audio"
              data-focus="convert-audio"
              title="将选中视频的音轨转换为 MP3"
              aria-busy="${converting ? 'true' : 'false'}"
              ${selectedCount !== 1 || state.uploadProgress || state.deleting || state.confirmDelete || converting ? 'disabled' : ''}
            >${converting ? '转换中…' : '转为音频'}</button>
          ` : ''}
          ${state.libraryType === 'audio' ? `
            <button
              type="button"
              class="btn btn-secondary btn-small"
              data-action="summarize-selected"
              data-focus="summarize-selected"
              title="选择一个音频，识别字幕并生成内容总结"
              aria-busy="${summarizing ? 'true' : 'false'}"
              ${selectedCount !== 1 || state.uploadProgress || state.deleting || state.confirmDelete || summarizing ? 'disabled' : ''}
            >${state.summary?.phase === 'loading' ? '加载中…' : state.summary?.phase === 'transcribing' ? '识别中…' : state.summary?.phase === 'summarizing' ? '总结中…' : '内容识别'}</button>
          ` : ''}
          <button
            type="button"
            class="btn btn-danger btn-small"
            data-action="delete-selected"
            data-focus="delete-selected"
            ${selectedCount === 0 || state.deleting || state.uploadProgress || summarizing || converting ? 'disabled' : ''}
          >${ICONS.trash}删除所选</button>
        </div>
      </div>
      ${confirm}
      <div class="grid" id="library-panel" role="tabpanel" aria-labelledby="library-tab-${state.libraryType}">
        ${items.map(video => `
          ${renderVideoCard(video)}
          ${state.summary?.id === video.id ? renderSummaryPanel() : ''}
        `).join('')}
      </div>
    `
  }

  function subtitleTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return ''
    const total = Math.floor(seconds)
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const remainder = total % 60
    return hours > 0
      ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
  }

  function renderMediaTab() {
    if (state.playingId !== null) {
      const playing = state.videos.find(video => video.id === state.playingId)
      if (playing) return renderPlayer(playing)
    }
    return state.tab === 'search' ? renderSearchTab() : renderLibraryTab()
  }

  function renderSearchTab() {
    const search = state.search
    return `
      <div class="card">
        <h2 class="section-title">搜索库存</h2>
        <form class="form" id="search-form" role="search" novalidate>
          <label class="field-label" for="search-input">搜索视频和音频的标题、字幕与内容总结</label>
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
              placeholder="输入关键词，例如：GPU 微调"
              value="${escapeHtml(search.query)}"
              aria-describedby="search-hint"
            >
            <button type="submit" class="btn btn-primary search-submit" data-focus="search-button">搜索</button>
          </div>
          <p id="search-hint" class="hint">多个关键词用空格分隔，需全部命中；字幕和内容总结来自已完成的「内容识别」。</p>
        </form>
        <div class="tabs search-type-tabs" role="tablist" aria-label="搜索范围">
          ${SEARCH_TYPES.map(([value, label]) => `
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
            >${label}</button>
          `).join('')}
        </div>
      </div>
      ${renderSearchResults()}
    `
  }

  function searchStatusText() {
    const search = state.search
    if (search.status === 'loading') return '正在搜索…'
    if (search.results.length === 0) return `没有找到与「${search.submitted}」相关的内容`
    return `找到 ${search.total} 项${search.truncated ? `，显示前 ${search.results.length} 项` : ''}`
  }

  function renderSearchResults() {
    const search = state.search
    const loading = search.status === 'loading'
    if (search.status === 'error') {
      return `
        <div class="state" role="alert">
          <span class="state-icon">${ICONS.search}</span>
          <h2>搜索失败</h2>
          <p>${escapeHtml(errorText(search.error))}</p>
          <button type="button" class="btn btn-secondary" data-action="retry-search" data-focus="retry-search">重试</button>
        </div>
      `
    }
    if (loading && (search.results === null || search.results.length === 0)) {
      return `
        <div class="state" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <p>正在搜索…</p>
        </div>
      `
    }
    if (search.results === null) {
      return `
        <div class="state">
          <span class="state-icon">${ICONS.search}</span>
          <h2>搜索标题、字幕和内容总结</h2>
          <p>输入关键词开始搜索，例如标题中的词、字幕里听到的话，或总结里的要点。</p>
        </div>
      `
    }
    if (search.results.length === 0) {
      return `
        <div class="state">
          <span class="state-icon">${ICONS.search}</span>
          <h2>没有找到「${escapeHtml(search.submitted)}」</h2>
          <p>试试更短的关键词，或切换搜索范围。只有完成「内容识别」的音频才有字幕和内容总结可搜索。</p>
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
      `<span class="video-created">${ICONS.calendar}<time datetime="${escapeHtml(result.createdAt)}" title="${escapeHtml(created)}">创建于 ${escapeHtml(created)}</time></span>`,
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
          ${renderCover(result, `播放 ${titleText}`)}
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
            <span class="search-badge">${result.type === 'audio' ? '音频' : '视频'}</span>
          </div>
          <p class="video-meta">${metaParts.join('')}</p>
          ${matches.length > 0 ? `
            <ul class="search-matches">
              ${matches.map((match, index) => renderSearchMatch(result, match, index)).join('')}
            </ul>
          ` : ''}
          ${remaining > 0 ? `<p class="search-more">还有 ${remaining} 处匹配未显示</p>` : ''}
        </div>
      </article>
    `
  }

  function renderSearchMatch(result, match, index) {
    const id = result.id
    const subtitle = match.field === 'subtitle'
    const time = subtitle && Number.isFinite(match.start) ? subtitleTime(match.start) : ''
    const action = subtitle ? (time ? `从 ${time} 处播放` : '播放') : '查看内容总结'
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
          <span class="search-match-field">${subtitle ? '字幕' : '总结'}</span>
          ${time ? `<span class="search-match-time">${time}</span>` : ''}
          <span class="search-match-text">${highlightText(match.text, match.ranges)}</span>
        </button>
      </li>
    `
  }

  function renderSubtitles(summary) {
    if (summary.subtitles.length === 0) {
      return `<p class="summary-placeholder">${summary.phase === 'transcribing' ? '正在等待识别结果…' : '暂无字幕'}</p>`
    }
    return summary.subtitles.map(segment => `
      <p class="subtitle-line">${Number.isFinite(segment.start) ? `<span class="subtitle-time">${subtitleTime(segment.start)}</span>` : ''}<span>${escapeHtml(segment.text)}</span></p>
    `).join('')
  }

  function summaryOutput(summary) {
    if (summary.summary) return summary.summary
    if (summary.phase === 'loading') return '正在读取已保存的内容总结…'
    if (summary.phase === 'transcribing') return '字幕识别完成后开始总结。'
    if (summary.phase === 'summarizing') return '正在等待总结结果…'
    return '暂无内容总结。'
  }

  function renderSummaryPanel() {
    const summary = state.summary
    if (!summary || state.libraryType !== 'audio') return ''
    const busy = summaryBusy()
    const status = summary.phase === 'transcribing'
      ? '正在识别字幕，时长取决于音频长度和 ASR 服务。'
      : summary.phase === 'summarizing'
        ? '字幕识别完成，正在生成内容总结…'
        : summary.phase === 'loading'
          ? '正在读取已保存的字幕和总结…'
          : summary.phase === 'done' ? '字幕识别与内容总结已保存。' : '处理未完成。'
    return `
      <section class="summary-panel" data-focus="summary-panel" tabindex="-1" aria-labelledby="summary-panel-title">
        <div class="summary-head">
          <div class="summary-heading">
            <h2 class="section-title" id="summary-panel-title">内容识别</h2>
            <p class="muted" title="${escapeHtml(summary.title)}">${escapeHtml(summary.title)}</p>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-action="close-summary" data-focus="close-summary">关闭</button>
        </div>
        <p class="summary-status" role="status">
          ${busy ? '<span class="spinner spinner-small" aria-hidden="true"></span>' : ''}
          <span>${escapeHtml(status)}</span>
        </p>
        ${summary.error ? `<p class="inline-error" role="alert">${escapeHtml(errorText(summary.error))}</p>` : ''}
        <div class="summary-results">
          <section class="summary-result" aria-labelledby="subtitle-title">
            <h3 id="subtitle-title">字幕</h3>
            <div class="subtitle-output" id="subtitle-output">${renderSubtitles(summary)}</div>
          </section>
          <section class="summary-result" aria-labelledby="summary-title">
            <h3 id="summary-title">内容总结</h3>
            <pre class="summary-output${summary.summary ? '' : ' summary-placeholder'}" id="summary-output">${escapeHtml(summaryOutput(summary))}</pre>
          </section>
        </div>
      </section>
    `
  }

  function updateSummaryStreamOutput() {
    if (state.tab !== 'library' || state.libraryType !== 'audio' || state.playingId !== null || !state.summary) return
    const subtitles = document.getElementById('subtitle-output')
    if (subtitles) {
      subtitles.innerHTML = renderSubtitles(state.summary)
      subtitles.scrollTop = subtitles.scrollHeight
    }
    const output = document.getElementById('summary-output')
    if (output) {
      output.textContent = summaryOutput(state.summary)
      output.classList.toggle('summary-placeholder', !state.summary.summary)
      output.scrollTop = output.scrollHeight
    }
  }

  function mediaTitle(item) {
    return (item.type === 'audio' ? 'MP3 · ' : '') + (item.title || item.url || item.videoId)
  }

  function resetPlayerSummary() {
    state.playerSummaryRun += 1
    state.playerSubtitles = []
    state.playerSummaryText = ''
    state.playerSummaryStatus = 'idle'
    state.playerSummaryError = null
    state.playerActiveSubtitle = -1
    state.pendingSummaryFocus = false
  }

  function renderPlayerSubtitleContent() {
    if (state.playerSummaryStatus === 'loading') return '<p class="summary-placeholder">字幕加载中…</p>'
    if (state.playerSummaryStatus === 'empty') return '<p class="summary-placeholder">暂无已保存字幕，可先在音频页签进行内容识别。</p>'
    if (state.playerSummaryStatus === 'error') {
      return `<p class="inline-error" role="alert">${escapeHtml(errorText(state.playerSummaryError))}</p>`
    }
    if (state.playerSummaryStatus !== 'ready' || state.playerSubtitles.length === 0) {
      return '<p class="summary-placeholder">暂无字幕。</p>'
    }
    return state.playerSubtitles.map((segment, index) => `
      <p class="player-subtitle-line${index === state.playerActiveSubtitle ? ' is-active' : ''}" data-subtitle-index="${index}"${index === state.playerActiveSubtitle ? ' aria-current="true"' : ''}>${Number.isFinite(segment.start) ? `<span class="player-subtitle-time">${subtitleTime(segment.start)}</span>` : ''}<span>${escapeHtml(segment.text)}</span></p>
    `).join('')
  }

  function playerSummaryContent() {
    if (state.playerSummaryStatus === 'loading') return '内容总结加载中…'
    if (state.playerSummaryStatus === 'empty') return '暂无已保存内容总结，可先在音频页签进行内容识别。'
    if (state.playerSummaryStatus === 'error') return errorText(state.playerSummaryError)
    return state.playerSummaryText || '暂无内容总结。'
  }

  function playerSubtitleIndex(seconds) {
    if (!Number.isFinite(seconds)) return -1
    let active = -1
    for (const [index, segment] of state.playerSubtitles.entries()) {
      if (!Number.isFinite(segment.start)) continue
      if (segment.start > seconds) break
      active = index
    }
    if (active < 0) return -1
    const end = state.playerSubtitles[active].end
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
    const active = state.playerSummaryStatus === 'ready' ? playerSubtitleIndex(seconds) : -1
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
    const summaryOutput = document.getElementById('player-summary-output')
    if (summaryOutput) {
      summaryOutput.textContent = playerSummaryContent()
      summaryOutput.classList.toggle('summary-placeholder', !state.playerSummaryText)
    }
    const output = document.getElementById('player-subtitle-output')
    if (!output) return
    state.playerActiveSubtitle = -1
    output.innerHTML = renderPlayerSubtitleContent()
    const player = document.getElementById('player-video')
    if (player instanceof HTMLMediaElement) syncPlayerSubtitles(player.currentTime)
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

  function renderPlayer(video) {
    const audio = video.type === 'audio'
    const tag = audio ? 'audio' : 'video'
    const created = formatDateTime(video.createdAt)
    const poster = video.hasThumbnail
      ? ` poster="${escapeHtml(videoThumbnailUrl(video.id))}"`
      : ''
    const metaParts = [
      `<span>${ICONS.calendar}<time datetime="${escapeHtml(video.createdAt)}" title="${escapeHtml(created)}">创建于 ${escapeHtml(created)}</time></span>`,
    ]
    if (video.channel) metaParts.push(`<span>${escapeHtml(video.channel)}</span>`)
    if (video.size !== null && video.size !== undefined) metaParts.push(`<span>${escapeHtml(formatBytes(video.size))}</span>`)
    return `
      <div class="player-view">
        <button type="button" class="back-btn" data-action="back" data-focus="player-back">
          ${ICONS.back}${state.playingFrom === 'search' ? '返回搜索结果' : '返回库存'}
        </button>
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
            aria-label="播放器：${escapeHtml(mediaTitle(video))}"
          ></${tag}>
        </div>
        ${state.videoError
          ? '<p class="inline-error player-error" role="alert">无法播放该文件。文件可能已损坏，或编码不受当前浏览器支持。</p>'
          : ''}
        <h2 class="player-title">${escapeHtml(mediaTitle(video))}</h2>
        <p class="player-meta">${metaParts.join('')}</p>
        ${audio ? `
          <div class="player-analysis">
            <section class="player-subtitles" aria-labelledby="player-subtitles-title">
              <h3 id="player-subtitles-title">同步字幕</h3>
              <div class="player-subtitle-output" id="player-subtitle-output">${renderPlayerSubtitleContent()}</div>
            </section>
            <section class="player-summary" aria-labelledby="player-summary-title">
              <h3 id="player-summary-title">内容总结</h3>
              <pre class="player-summary-output${state.playerSummaryText ? '' : ' summary-placeholder'}" id="player-summary-output">${escapeHtml(playerSummaryContent())}</pre>
            </section>
          </div>
        ` : ''}
      </div>
    `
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
      <article class="video-card${selected ? ' is-selected' : ''}">
        <div class="cover-wrap">
          ${renderCover(video, `播放 ${mediaTitle(video)}`)}
          <input
            type="checkbox"
            class="card-check"
            data-select="video"
            data-video-id="${escapeHtml(id)}"
            data-focus="select-${escapeHtml(id)}"
            aria-label="选择 ${titleAttribute}"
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
              <time datetime="${escapeHtml(video.createdAt)}" title="${escapeHtml(created)}">创建于 ${escapeHtml(created)}</time>
            </span>
            ${size}
          </p>
        </div>
      </article>
    `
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
    pumpRecognition()
  }

  async function submitDownload(type) {
    if (state.submitting) return
    const recognize = type === 'audio-summary'
    const raw = state.url.trim()
    if (raw.length === 0) {
      state.formError = '请先粘贴视频链接。'
      render({ key: 'url-input', selection: 'end' })
      return
    }
    state.formError = null
    clearNotice()
    state.submitting = type
    render({ key: 'url-input', selection: 'end' })
    try {
      const data = await api('/download', postJson({ url: raw, type: recognize ? 'audio' : type }))
      if (data.existing) {
        state.url = ''
        state.submitting = false
        state.tab = 'library'
        state.playingId = null
        state.videoError = false
        state.confirmDelete = false
        state.restoreScroll = 0
        if (recognize && data.existing.type === 'audio') {
          const id = data.existing.id
          state.libraryType = 'audio'
          state.selected = new Set([id])
          applyNotice('info', `已在库存中：${mediaTitle(data.existing)}`)
          render({ key: 'tab-library' })
          if (data.existing.hasSummary) {
            void loadVideos(false).then(() => { void loadSavedSummary(id) })
          } else {
            queueRecognition(id)
            pumpRecognition()
            void loadVideos(false)
          }
          return
        }
        applyNotice('info', `已在库存中：${mediaTitle(data.existing)}`)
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
        if (recognize && data.job.videoId) state.pendingRecognition.set(data.job.id, data.job.videoId)
        render({ key: 'url-input', selection: 'end' })
        return
      }
      state.submitting = false
      state.formError = ERROR_MESSAGES.unknown
      render({ key: 'url-input', selection: 'end' })
    } catch (error) {
      state.submitting = false
      state.formError = errorText(error)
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
      applyNotice('error', errorText(error))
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
      const data = await api('/download', postJson({ url: job.url, type: job.type }))
      state.retryingId = null
      if (data.existing) {
        applyNotice('info', `已在库存中：${mediaTitle(data.existing)}`)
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
      applyNotice('error', ERROR_MESSAGES.unknown)
      render({ key: 'tab-download' })
    } catch (error) {
      state.retryingId = null
      applyNotice('error', errorText(error))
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
    let failure = ''
    clearNotice()
    for (const [i, id] of ids.entries()) {
      state.uploadProgress = `上传中 ${i + 1}/${ids.length}`
      renderBackground()
      try {
        const result = await api('/upload', postJson({ id }))
        if (result.existing) skipped++
        else uploaded++
        state.selected.delete(id)
      } catch (error) {
        failure = errorText(error)
        if (['upload_config', 'upload_denied'].includes(error.code)) break
      }
    }
    state.uploadProgress = ''
    const remaining = ids.length - uploaded - skipped
    const summary = `已上传 ${uploaded} 项，跳过已有 ${skipped} 项。`
    applyNotice(failure ? 'error' : 'success', remaining ? `${summary}还有 ${remaining} 项未上传。${failure}` : summary)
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
      applyNotice('success', data.existing ? '该视频已有音频，可在音频页签查看。' : '转换完成，可在音频页签查看。')
      render({ key: `library-type-${state.libraryType}` })
      void loadVideos(false)
    } catch (error) {
      state.convertingId = null
      applyNotice('error', errorText(error))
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
    if (state.libraryType !== 'audio' || summaryBusy() || ids.length !== 1 || ids[0] !== id || !video?.hasSummary) return
    summaryController?.abort()
    const controller = new AbortController()
    summaryController = controller
    const run = state.summaryRun + 1
    state.summaryRun = run
    state.summary = {
      run, id, title: mediaTitle(video), phase: 'loading', subtitles: [], summary: '', error: null, updatedAt: null,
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
      pumpRecognition()
    }
  }

  function maybeLoadSavedSummary() {
    const ids = selectedLibraryIds()
    if (state.libraryType === 'audio' && ids.length === 1) void loadSavedSummary(ids[0])
  }

  function queueRecognition(id) {
    if (!id || state.recognitionQueue.includes(id)) return
    state.recognitionQueue.push(id)
  }

  function pumpRecognition() {
    if (summaryBusy()) return
    while (state.recognitionQueue.length > 0) {
      const id = state.recognitionQueue[0]
      const video = state.videos.find(candidate => candidate.id === id && candidate.type === 'audio')
      if (!video) {
        if (state.videosStatus !== 'ready') return
        state.recognitionQueue.shift()
        continue
      }
      state.recognitionQueue.shift()
      state.tab = 'library'
      state.libraryType = 'audio'
      state.playingId = null
      state.pendingSeek = null
      resetPlayerSummary()
      state.videoError = false
      state.confirmDelete = false
      state.formError = null
      state.selected = new Set([id])
      void startSummary(id)
      document.getElementById('summary-panel')?.scrollIntoView({ block: 'nearest' })
      return
    }
  }

  async function summarizeSelected() {
    const ids = selectedLibraryIds()
    if (state.libraryType !== 'audio' || summaryBusy() || state.uploadProgress || state.deleting
      || state.confirmDelete || ids.length !== 1) return
    await startSummary(ids[0])
  }

  async function startSummary(id) {
    const video = state.videos.find(candidate => candidate.id === id)
    if (!video) return
    summaryController?.abort()
    const controller = new AbortController()
    summaryController = controller
    const run = state.summaryRun + 1
    state.summaryRun = run
    state.summary = {
      run, id, title: mediaTitle(video), phase: 'transcribing', subtitles: [], summary: '', error: null,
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
        if (event.type === 'status' && ['transcribing', 'summarizing'].includes(event.phase)) {
          state.summary.phase = event.phase
          renderBackground()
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
        if (event.type === 'error') {
          failed = true
          state.summary.phase = 'error'
          state.summary.error = event.error && typeof event.error === 'object' ? event.error : { code: 'unknown' }
          renderBackground()
          return
        }
        if (event.type === 'done') {
          completed = true
          state.summary.phase = 'done'
          state.summary.updatedAt = typeof event.updatedAt === 'string' ? event.updatedAt : null
          state.videos = state.videos.map(video => video.id === id ? { ...video, hasSummary: true } : video)
          renderBackground()
          if (state.playingId === id) void loadPlayerSummary(id)
        }
      })
      if (!completed && !failed) throw { code: 'unknown' }
    } catch (error) {
      if (state.summary?.run === run && !controller.signal.aborted) {
        state.summary.phase = 'error'
        state.summary.error = error && typeof error === 'object' ? error : { code: 'unknown' }
        renderBackground()
      }
    } finally {
      if (summaryController === controller) summaryController = null
      pumpRecognition()
    }
  }

  function closeSummary() {
    summaryController?.abort()
    summaryController = null
    state.summaryRun += 1
    state.summary = null
    state.recognitionQueue = []
    state.pendingRecognition.clear()
    render({ key: selectedLibraryIds().length === 1 ? 'summarize-selected' : `library-type-${state.libraryType}` })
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
      state.selected = new Set()
      state.confirmDelete = false
      state.deleting = false
      applyNotice('success', `已删除 ${typeof data.deleted === 'number' ? data.deleted : ids.length} 项。`)
      render({ key: 'tab-library' })
      void loadVideos(false)
    } catch (error) {
      state.deleting = false
      applyNotice('error', errorText(error))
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
    state.playerSummaryStatus = video.type === 'audio' ? 'empty' : 'idle'
    state.playingId = videoId
    render({ key: 'player-back' })
    if (video.type === 'audio' && video.hasSummary) void loadPlayerSummary(videoId)
    applyPendingSeek()
  }

  function stopPlay() {
    const focus = state.lastPlayedFocus
    state.tab = state.playingFrom
    state.playingId = null
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.restoreScroll = state.savedScroll
    render(focus ? { key: focus } : null)
  }

  function switchLibraryType(next) {
    if (next !== 'video' && next !== 'audio' || next === state.libraryType) return
    state.libraryType = next
    state.selected = new Set()
    state.confirmDelete = false
    state.playingId = null
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.restoreScroll = 0
    render({ key: `library-type-${next}` })
  }

  function switchTab(next) {
    if (!TAB_ORDER.includes(next)) return
    state.tab = next
    state.playingId = null
    state.pendingSeek = null
    resetPlayerSummary()
    state.videoError = false
    state.confirmDelete = false
    state.formError = null
    state.restoreScroll = 0
    render({ key: `tab-${next}` })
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
          if (state.pendingRecognition.has(job.id)) {
            queueRecognition(state.pendingRecognition.get(job.id))
            state.pendingRecognition.delete(job.id)
            needsRefresh = true
          }
        } else if (job.status === 'error') {
          const previousStatus = state.jobStates.get(job.id)
          const tracked = state.tracked.has(job.id)
          if (tracked || (!firstPoll && previousStatus && previousStatus !== 'error')) failedJob = job
          state.tracked.delete(job.id)
          state.pendingRecognition.delete(job.id)
        }
      }
      state.jobStates = new Map(list.map(job => [job.id, job.status]))
      state.firstPoll = false
      const liveIds = new Set(list.map(job => job.id))
      for (const id of [...state.tracked]) {
        if (!liveIds.has(id)) {
          state.tracked.delete(id)
          needsRefresh = true
        }
      }
      for (const id of [...state.pendingRecognition.keys()]) {
        if (!liveIds.has(id)) state.pendingRecognition.delete(id)
      }
      if (state.pollFailed) {
        state.pollFailed = false
        needsRefresh = true
      }
      if (completed) {
        needsRefresh = true
        applyNotice('success', `下载完成：${mediaTitle(completed)}`)
        changed = true
      }
      if (failedJob) {
        applyNotice('error', `下载失败：${mediaTitle(failedJob)}`)
        changed = true
      }
      if (needsRefresh) {
        void loadVideos(false)
      } else if (changed) {
        if (state.tab === 'download' && !playerMounted()) render()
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
    if (action === 'tab') {
      switchTab(target.dataset.tab)
      return
    }
    if (action === 'library-type') {
      switchLibraryType(target.dataset.libraryType)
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
    if (form.id === 'search-form') {
      event.preventDefault()
      void runSearch()
      return
    }
    if (form.id !== 'download-form') return
    event.preventDefault()
    void submitDownload(event.submitter?.value || 'video')
  }

  function handleInput(event) {
    const target = event.target
    if (!(target instanceof HTMLInputElement)) return
    if (target.id === 'video-url') {
      state.url = target.value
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
    if (!(target instanceof HTMLInputElement)) return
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
    if (tab && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'
      || event.key === 'Home' || event.key === 'End')) {
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : -1
      if (tab.dataset.action === 'library-type') {
        switchLibraryType(cycle(['video', 'audio'], tab.dataset.libraryType, event.key, step))
        return
      }
      if (tab.dataset.action === 'search-type') {
        switchSearchType(cycle(SEARCH_TYPES.map(([value]) => value), tab.dataset.searchType, event.key, step))
        return
      }
      switchTab(cycle(TAB_ORDER, tab.dataset.tab, event.key, step))
      return
    }
    if (event.key === 'Escape' && state.confirmDelete && !state.deleting) {
      event.preventDefault()
      event.stopPropagation()
      cancelDelete()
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
    if (target instanceof HTMLImageElement && target.classList.contains('cover-img')) {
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

  // Let the initial fetch paint the loading state and the tab controls.
  void loadVideos(true)
  void pollJobs()
})()
