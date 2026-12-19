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
    libraryCount: document.getElementById('library-count'),
  }

  const state = {
    tab: 'download',
    videos: [],
    videosStatus: 'loading',
    videosError: null,
    jobs: [],
    jobsSignature: '',
    url: '',
    submitting: false,
    uploadProgress: '',
    formError: null,
    notice: null,
    selected: new Set(),
    confirmDelete: false,
    deleting: false,
    playingId: null,
    videoError: false,
    retryingId: null,
    savedScroll: 0,
    lastPlayedFocus: null,
    restoreScroll: null,
    firstPoll: true,
    jobStates: new Map(),
    tracked: new Set(),
    pollFailed: false,
  }

  let noticeTimer = null
  let pollTimer = null
  let pollInFlight = false
  let renderedNotice = null

  const ERROR_MESSAGES = {
    network: '无法连接到服务，请检查网络或确认服务正在运行。',
    unauthorized: '需要登录认证，请刷新页面并输入正确的用户名和密码。',
    invalid_url: '请输入 YouTube 视频链接或 B 站 BV、av 视频页链接。',
    ffmpeg_required: '下载 MP3 音频需要在服务器安装 ffmpeg。',
    upload_config: '请配置接收端的 HTTPS 地址 CLOUD_URL 和上传令牌 UPLOAD_TOKEN。',
    upload_denied: '接收端拒绝上传，请检查两端的 UPLOAD_TOKEN。',
    upload_size: '文件超过接收端或反向代理的大小限制。',
    upload_failed: '上传失败，请检查接收端地址、网络和可用空间。',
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

  function phaseLabel(phase) {
    return PHASE_LABELS[phase] || PHASE_LABELS.queued
  }

  function videoStreamUrl(id) {
    return `${API}/videos/${encodeURIComponent(id)}/stream`
  }

  function videoThumbnailUrl(id) {
    return `${API}/videos/${encodeURIComponent(id)}/thumbnail`
  }

  function allSelected() {
    return state.videos.length > 0 && state.videos.every(video => state.selected.has(video.id))
  }

  function someSelected() {
    return state.selected.size > 0 && !allSelected()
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
    const selectedTab = state.tab === 'download' ? els.tabDownload : els.tabLibrary
    const otherTab = state.tab === 'download' ? els.tabLibrary : els.tabDownload
    selectedTab.setAttribute('aria-selected', 'true')
    selectedTab.tabIndex = 0
    otherTab.setAttribute('aria-selected', 'false')
    otherTab.tabIndex = -1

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
    const focusInfo = focusOverride === undefined ? captureFocus() : focusOverride
    renderChrome()
    els.content.setAttribute('aria-labelledby', state.tab === 'download' ? 'tab-download' : 'tab-library')
    els.content.innerHTML = state.tab === 'download' ? renderDownloadTab() : renderLibraryTab()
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
    const activeJobs = state.jobs.filter(job => job.status === 'queued' || job.status === 'running')
    const failedJobs = state.jobs.filter(job => job.status === 'error')
    const formHtml = `
      <div class="card">
        <h2 class="section-title">新建下载</h2>
        <form class="form" id="download-form" novalidate>
          <label class="field-label" for="video-url">YouTube 或 Bilibili 视频链接</label>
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
            </div>
          </div>
          ${state.formError
            ? `<p id="form-error" class="inline-error" role="alert">${escapeHtml(state.formError)}</p>`
            : ''}
          <p id="download-hint" class="hint">视频保留原声，音频单独保存为 MP3。</p>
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
            <span class="job-phase">${escapeHtml(phaseLabel(job.phase))}</span>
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

  function renderLibraryTab() {
    if (state.playingId !== null) {
      const playing = state.videos.find(video => video.id === state.playingId)
      if (playing) return renderPlayer(playing)
    }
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
    const selectedCount = state.selected.size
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
      <div class="library-head">
        <div class="library-head-main">
          <h2 class="section-title">已下载</h2>
          <p class="muted">共 ${state.videos.length} 项</p>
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
            ${!selectedCount || state.uploadProgress || state.deleting || state.confirmDelete ? 'disabled' : ''}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-7 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/></svg>
            ${state.uploadProgress || '上传'}
          </button>
          <button
            type="button"
            class="btn btn-danger btn-small"
            data-action="delete-selected"
            data-focus="delete-selected"
            ${selectedCount === 0 || state.deleting || state.uploadProgress ? 'disabled' : ''}
          >${ICONS.trash}删除所选</button>
        </div>
      </div>
      ${confirm}
      <div class="grid">
        ${state.videos.map(renderVideoCard).join('')}
      </div>
    `
  }

  function mediaTitle(item) {
    return (item.type === 'audio' ? 'MP3 · ' : '') + (item.title || item.url || item.videoId)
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
          ${ICONS.back}返回库存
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
      </div>
    `
  }

  function renderVideoCard(video) {
    const id = video.id
    const selected = state.selected.has(id)
    const created = formatDateTime(video.createdAt)
    const titleAttribute = escapeHtml(mediaTitle(video))
    const thumbnail = video.hasThumbnail
      ? `<img class="cover-img" src="${escapeHtml(videoThumbnailUrl(id))}" alt="" loading="lazy" decoding="async">`
      : ''
    const duration = video.duration !== null && video.duration !== undefined
      ? `<span class="cover-duration" aria-hidden="true">${escapeHtml(formatDuration(video.duration))}</span>`
      : ''
    const size = video.size !== null && video.size !== undefined
      ? `<span class="video-size">${escapeHtml(formatBytes(video.size))}</span>`
      : ''
    return `
      <article class="video-card${selected ? ' is-selected' : ''}">
        <div class="cover-wrap">
          <button
            type="button"
            class="cover"
            data-action="play"
            data-video-id="${escapeHtml(id)}"
            data-focus="play-cover-${escapeHtml(id)}"
            aria-label="播放 ${titleAttribute}"
          >
            <span class="cover-fallback" aria-hidden="true">${ICONS.film}</span>
            ${thumbnail}
            <span class="cover-play" aria-hidden="true">${ICONS.play}</span>
            ${duration}
          </button>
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
      state.formError = '请先粘贴视频链接。'
      render({ key: 'url-input', selection: 'end' })
      return
    }
    state.formError = null
    clearNotice()
    state.submitting = type
    render({ key: 'url-input', selection: 'end' })
    try {
      const data = await api('/download', postJson({ url: raw, type }))
      if (data.existing) {
        state.url = ''
        state.submitting = false
        state.tab = 'library'
        state.playingId = null
        state.videoError = false
        state.confirmDelete = false
        state.restoreScroll = 0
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
    if (state.uploadProgress || state.deleting || state.confirmDelete || !state.selected.size) return
    const ids = [...state.selected]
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

  function toggleOne(videoId, checked) {
    if (checked) state.selected.add(videoId)
    else state.selected.delete(videoId)
    render()
  }

  function toggleAll(checked) {
    state.selected = checked ? new Set(state.videos.map(video => video.id)) : new Set()
    render()
  }

  async function confirmDeletion() {
    const ids = [...state.selected]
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

  function startPlay(videoId, focusKey) {
    const video = state.videos.find(candidate => candidate.id === videoId)
    if (!video) return
    state.confirmDelete = false
    state.savedScroll = els.mainScroll.scrollTop
    state.lastPlayedFocus = focusKey || `video-title-${videoId}`
    state.videoError = false
    state.playingId = videoId
    render({ key: 'player-back' })
  }

  function stopPlay() {
    const focus = state.lastPlayedFocus
    state.playingId = null
    state.videoError = false
    state.restoreScroll = state.savedScroll
    render(focus ? { key: focus } : null)
  }

  function switchTab(next) {
    if (next !== 'download' && next !== 'library') return
    state.tab = next
    state.playingId = null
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
        } else if (job.status === 'error') {
          const previousStatus = state.jobStates.get(job.id)
          const tracked = state.tracked.has(job.id)
          if (tracked || (!firstPoll && previousStatus && previousStatus !== 'error')) failedJob = job
          state.tracked.delete(job.id)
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
    if (action === 'delete-selected') {
      if (state.selected.size === 0 || state.deleting) return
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
    if (!(form instanceof HTMLFormElement) || form.id !== 'download-form') return
    event.preventDefault()
    void submitDownload(event.submitter?.value || 'video')
  }

  function handleInput(event) {
    const target = event.target
    if (target instanceof HTMLInputElement && target.id === 'video-url') {
      state.url = target.value
    }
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

  function handleKeyDown(event) {
    const target = event.target instanceof Element ? event.target : null
    const tab = target ? target.closest('[role="tab"]') : null
    if (tab && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'
      || event.key === 'Home' || event.key === 'End')) {
      event.preventDefault()
      const next = event.key === 'Home'
        ? 'download'
        : event.key === 'End'
          ? 'library'
          : state.tab === 'download' ? 'library' : 'download'
      switchTab(next)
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

  document.addEventListener('click', handleClick)
  document.addEventListener('submit', handleSubmit)
  document.addEventListener('input', handleInput)
  document.addEventListener('change', handleChange)
  document.addEventListener('keydown', handleKeyDown)
  els.content.addEventListener('error', handleMediaError, true)

  // Let the initial fetch paint the loading state and the tab controls.
  void loadVideos(true)
  void pollJobs()
})()
