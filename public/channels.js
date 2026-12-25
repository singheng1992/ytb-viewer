(() => {
  'use strict'

  const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com'])

  function failure(code) {
    return { ok: false, code }
  }

  function decodeSegment(segment) {
    try {
      const value = decodeURIComponent(segment)
      return value.length > 0 && !/[\s/\\?#]/.test(value) ? value : ''
    } catch {
      return ''
    }
  }

  function parseChannelUrl(input) {
    const originalUrl = typeof input === 'string' ? input.trim() : ''
    if (originalUrl.length === 0) return failure('urlRequired')

    let url
    try {
      url = new URL(originalUrl)
    } catch {
      return failure('invalidUrl')
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return failure('invalidUrl')
    }

    const host = url.hostname.toLowerCase()
    const segments = url.pathname.split('/').filter(Boolean)
    if (YOUTUBE_HOSTS.has(host)) {
      if (segments.length === 1 && segments[0].startsWith('@')) {
        const handle = decodeSegment(segments[0].slice(1))
        if (handle) {
          return { ok: true, platform: 'youtube', url: originalUrl, key: `youtube:handle:${handle.toLowerCase()}` }
        }
      }
      if (segments.length === 2 && ['channel', 'c', 'user'].includes(segments[0])) {
        const name = decodeSegment(segments[1])
        if (name) {
          const kind = segments[0]
          const identity = kind === 'channel' ? name : name.toLowerCase()
          return { ok: true, platform: 'youtube', url: originalUrl, key: `youtube:${kind}:${identity}` }
        }
      }
      return failure('unsupportedPlatform')
    }

    if (host === 'space.bilibili.com' && segments.length === 1 && /^[1-9]\d{0,19}$/.test(segments[0])) {
      return { ok: true, platform: 'bilibili', url: originalUrl, key: `bilibili:${segments[0]}` }
    }
    return failure('unsupportedPlatform')
  }

  function normalizeFavorites(value) {
    if (!Array.isArray(value)) return []
    const channels = []
    for (const record of value) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue
      if (typeof record.name !== 'string' || record.name.trim().length === 0) continue
      if (typeof record.url !== 'string' || typeof record.key !== 'string') continue
      if (!Number.isSafeInteger(record.createdAt) || record.createdAt < 0) continue
      const parsed = parseChannelUrl(record.url)
      if (!parsed.ok || parsed.key !== record.key || parsed.platform !== record.platform) continue
      const channel = {
        key: record.key,
        name: record.name,
        url: record.url,
        platform: record.platform,
        createdAt: record.createdAt,
      }
      if (typeof record.avatar === 'string' && record.avatar.length > 0) channel.avatar = record.avatar
      channels.push(channel)
    }
    channels.sort((left, right) => right.createdAt - left.createdAt)
    const seen = new Set()
    return channels.filter(channel => {
      if (seen.has(channel.key)) return false
      seen.add(channel.key)
      return true
    })
  }

  globalThis.YtbChannels = Object.freeze({ parseChannelUrl, normalizeFavorites })
})()
