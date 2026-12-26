import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../public/demo.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')

function bootDemo({ hostname = 'demo.github.io', search = '', force = false } = {}) {
  const listeners = []
  const nativeCalls = []
  const nativeFetch = async input => {
    nativeCalls.push(String(input))
    return new Response('{}', { status: 200 })
  }
  const context = {
    location: {
      hostname,
      search,
      protocol: 'https:',
      origin: `https://${hostname}`,
      href: `https://${hostname}/ytb-viewer/${search}`,
    },
    document: {
      readyState: 'loading',
      documentElement: { dataset: {} },
      addEventListener(type, handler, options) { listeners.push({ type, handler, options }) },
      getElementById() { return null },
    },
    URL,
    URLSearchParams,
    Response,
    Element: class {},
    HTMLFormElement: class {},
    fetch: nativeFetch,
    setTimeout,
    clearTimeout,
    __YTB_VIEWER_DEMO__: force,
  }
  vm.runInNewContext(source, context)
  return { context, listeners, nativeCalls, nativeFetch }
}

test('demo mode leaves the production server untouched unless explicitly enabled', () => {
  const booted = bootDemo({ hostname: 'video.example.com' })
  assert.equal(booted.context.YtbDemo, undefined)
  assert.equal(booted.context.fetch, booted.nativeFetch)
  assert.equal(booted.listeners.length, 0)
})

test('GitHub Pages serves local fixtures without sending API requests to a backend', async () => {
  const booted = bootDemo()
  assert.equal(booted.context.YtbDemo.active, true)
  const response = await booted.context.fetch('/api/videos')
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.videos.length, 4)
  assert.equal(body.videos.some(video => video.dubbed), true)
  assert.deepEqual(booted.nativeCalls, [])

  const jobs = await (await booted.context.fetch('/api/jobs')).json()
  assert.deepEqual(jobs, { jobs: [] })
  const channels = await (await booted.context.fetch('/api/channels')).json()
  assert.equal(channels.channels.length, 2)
  const settings = await (await booted.context.fetch('/api/settings')).json()
  assert.equal(Object.keys(settings.models).length, 4)
  assert.equal(settings.download.autoSync, false)
  assert.match(booted.context.YtbDemo.thumbnailUrl('demo-video-1'), /^data:image\/svg\+xml/)
})

test('demo search returns local title, subtitle and summary matches', async () => {
  const { context } = bootDemo()
  const title = await (await context.fetch('/api/search?q=DeepSeek&type=all')).json()
  assert.ok(title.total >= 2)
  assert.equal(title.results[0].matches.some(match => match.field === 'title'), true)

  const subtitle = await (await context.fetch('/api/search?q=字幕识别&type=audio')).json()
  assert.equal(subtitle.total, 1)
  assert.equal(subtitle.results[0].id, 'audio-demo-1')
  assert.equal(subtitle.results[0].matches.some(match => match.field === 'subtitle'), true)

  const none = await (await context.fetch('/api/search?q=not-present')).json()
  assert.equal(none.total, 0)
})

test('demo rejects writes and only forwards non-API requests', async () => {
  const booted = bootDemo({ hostname: 'example.com', search: '?demo=1' })
  const response = await booted.context.fetch('/api/download', { method: 'POST' })
  assert.equal(response.status, 403)
  assert.equal((await response.json()).error.code, 'demo_read_only')
  await booted.context.fetch('/favicon.svg')
  assert.deepEqual(booted.nativeCalls, ['/favicon.svg'])
})

test('read-only interactions are stopped before the application handlers', () => {
  const { context, listeners } = bootDemo()
  const click = listeners.find(listener => listener.type === 'click')
  let prevented = false
  let stopped = false
  const target = new context.Element()
  target.closest = () => ({ dataset: { action: 'download-channel-video' } })
  click.handler({
    target,
    preventDefault() { prevented = true },
    stopImmediatePropagation() { stopped = true },
  })
  assert.equal(prevented, true)
  assert.equal(stopped, true)
})

test('static HTML uses repository-relative assets and loads demo before app', () => {
  assert.doesNotMatch(index, /(?:src|href)="\/[^/]/)
  assert.ok(index.indexOf('src="./demo.js"') < index.indexOf('src="./app.js"'))
  assert.ok(index.indexOf('src="./demo.js"') >= 0)
})
