import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startServer } from '../index.js'

const silentLogger = { warn() {}, info() {} }

test('compose defaults preserve explicitly empty summary, chapter, mindmap, and question system prompts', () => {
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8')
  for (const name of ['CHAT_SYSTEM_PROMPT', 'CHAT_CHAPTER_SYSTEM_PROMPT', 'CHAT_MINDMAP_SYSTEM_PROMPT', 'CHAT_QUESTION_SYSTEM_PROMPT']) {
    assert.match(compose, new RegExp(`${name}: \\$\\{${name}-`), `${name} defaults only when unset`)
    assert.doesNotMatch(compose, new RegExp(`${name}: \\$\\{${name}:-`), `${name} must not replace an explicit empty value`)
  }
})

async function launch(dataDir, overrides = {}) {
  return startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    ytDlpPath: process.execPath,
    ffmpegPath: process.execPath,
    logger: silentLogger,
    ...overrides,
  })
}

async function request(app, method, pathname, body) {
  const response = await fetch(`${app.url}${pathname}`, {
    method,
    ...(body === undefined ? {} : {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  return { status: response.status, body: await response.json() }
}

test('model settings hide secrets, persist overrides, retain blank keys, and reset to the environment', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-settings-'))
  const dataDir = path.join(workspace, 'data')
  const environment = {
    asrBaseUrl: 'https://asr-environment.example/v1',
    asrApiKey: 'environment-secret',
    asrModel: 'environment-whisper',
    asrType: 'MOSS-Transcribe-Diarize',
    chatBaseUrl: 'https://chat-environment.example/v1',
    chatModel: 'environment-chat',
    chatChapterSystemPrompt: '环境章节提示词',
    chatMindmapSystemPrompt: '环境思维导图提示词',
    chatQuestionSystemPrompt: '环境提问提示词',
    chatUserPrompt: '{{title}}\\n{{transcript}}',
    ttsApiKey: 'environment-tts-key',
  }
  let app = await launch(dataDir, environment)
  try {
    const initial = await request(app, 'GET', '/api/settings')
    assert.equal(initial.status, 200)
    assert.equal(initial.body.models.asr.values.baseUrl, environment.asrBaseUrl)
    assert.equal(initial.body.models.asr.values.model, 'environment-whisper')
    assert.equal(initial.body.models.asr.values.type, 'MOSS-Transcribe-Diarize')
    assert.equal(initial.body.models.asr.values.apiKey, '')
    assert.equal(initial.body.models.asr.apiKeySet, true)
    assert.equal(initial.body.models.asr.apiKeyStored, false)
    assert.equal(initial.body.models.chat.values.chapterSystemPrompt, '环境章节提示词')
    assert.equal(initial.body.models.chat.values.mindmapSystemPrompt, '环境思维导图提示词')
    assert.equal(initial.body.models.chat.values.questionSystemPrompt, '环境提问提示词')
    assert.deepEqual(initial.body.models.asr.overridden, [])
    assert.equal(initial.body.models.tts.values.voice, 'alloy')
    assert.deepEqual(initial.body.download, {
      autoSync: false, retries: 3, maxConcurrent: 2, metadataTimeoutMs: 60000,
      ytDlpArgs: '[]', overridden: false, cloudConfigured: false,
    })
    assert.equal(JSON.stringify(initial.body).includes('environment-secret'), false)
    assert.equal(JSON.stringify(initial.body).includes('environment-tts-key'), false)

    const saved = await request(app, 'PUT', '/api/settings', {
      models: {
        asr: { model: 'page-whisper', apiKey: 'page-secret' },
        chat: {
          systemPrompt: '',
          chapterSystemPrompt: '页面章节提示词',
          mindmapSystemPrompt: '页面思维导图提示词',
          questionSystemPrompt: '页面提问提示词',
          userPrompt: '字幕：\\n{{transcript}}',
        },
        translate: { systemPrompt: '自定义翻译提示词：保留编号。' },
        tts: { baseUrl: 'http://localhost:8000/v1', model: 'tts-local', voice: 'alloy' },
      },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.models.asr.values.model, 'page-whisper')
    assert.equal(saved.body.models.asr.values.type, 'MOSS-Transcribe-Diarize', 'an untouched type keeps the environment value')
    assert.equal(saved.body.models.asr.values.baseUrl, environment.asrBaseUrl)
    assert.equal(saved.body.models.asr.values.apiKey, '')
    assert.equal(saved.body.models.asr.apiKeyStored, true)
    assert.deepEqual(saved.body.models.asr.overridden, ['apiKey', 'model'])
    assert.equal(saved.body.models.chat.values.systemPrompt, '')
    assert.equal(saved.body.models.chat.values.chapterSystemPrompt, '页面章节提示词')
    assert.equal(saved.body.models.chat.values.mindmapSystemPrompt, '页面思维导图提示词')
    assert.equal(saved.body.models.chat.values.questionSystemPrompt, '页面提问提示词')
    assert.equal(saved.body.models.chat.values.userPrompt, '字幕：\\n{{transcript}}')
    assert.equal(saved.body.models.translate.values.systemPrompt, '自定义翻译提示词：保留编号。')
    assert.equal(JSON.stringify(saved.body).includes('page-secret'), false)

    const settingsFile = path.join(dataDir, 'settings.json')
    const stored = JSON.parse(readFileSync(settingsFile, 'utf8'))
    assert.equal(stored.models.asr.apiKey, 'page-secret')
    assert.equal(statSync(settingsFile).mode & 0o777, 0o600)

    const downloadOnly = await request(app, 'PUT', '/api/settings', { download: { autoSync: true } })
    assert.equal(downloadOnly.status, 200)
    assert.equal(downloadOnly.body.download.autoSync, true)
    assert.equal(downloadOnly.body.download.overridden, true)
    assert.equal(downloadOnly.body.models.asr.values.model, 'page-whisper')
    assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).download.autoSync, true)

    const configuredDownload = await request(app, 'PUT', '/api/settings', {
      download: {
        retries: 5,
        maxConcurrent: 4,
        metadataTimeoutMs: 120000,
        ytDlpArgs: '["--proxy","http://127.0.0.1:7890"]',
      },
    })
    assert.equal(configuredDownload.status, 200)
    assert.equal(configuredDownload.body.download.retries, 5)
    assert.equal(configuredDownload.body.download.maxConcurrent, 4)
    assert.equal(configuredDownload.body.download.metadataTimeoutMs, 120000)
    assert.equal(configuredDownload.body.download.ytDlpArgs, '["--proxy","http://127.0.0.1:7890"]')
    assert.equal(configuredDownload.body.download.autoSync, true)
    assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).download, {
      autoSync: true,
      retries: 5,
      maxConcurrent: 4,
      metadataTimeoutMs: 120000,
      ytDlpArgs: '["--proxy","http://127.0.0.1:7890"]',
    })
  } finally {
    await app.close()
  }

  app = await launch(dataDir, environment)
  try {
    const restored = await request(app, 'GET', '/api/settings')
    assert.equal(restored.body.models.asr.values.model, 'page-whisper')
    assert.equal(restored.body.models.asr.apiKeyStored, true)
    assert.equal(restored.body.models.translate.values.systemPrompt, '自定义翻译提示词：保留编号。')
    assert.equal(restored.body.models.chat.values.chapterSystemPrompt, '页面章节提示词')
    assert.equal(restored.body.models.chat.values.mindmapSystemPrompt, '页面思维导图提示词')
    assert.equal(restored.body.models.chat.values.questionSystemPrompt, '页面提问提示词')
    assert.equal(restored.body.download.autoSync, true)
    assert.equal(restored.body.download.retries, 5)
    assert.equal(restored.body.download.maxConcurrent, 4)
    assert.equal(restored.body.download.metadataTimeoutMs, 120000)
    assert.equal(restored.body.download.ytDlpArgs, '["--proxy","http://127.0.0.1:7890"]')

    const cleared = await request(app, 'PUT', '/api/settings', {
      models: { asr: { model: '', apiKey: '' } },
    })
    assert.equal(cleared.body.models.asr.values.model, 'environment-whisper')
    assert.equal(cleared.body.models.asr.apiKeyStored, true, 'a blank key retains the saved secret')
    assert.deepEqual(cleared.body.models.asr.overridden, ['apiKey'])

    const typed = await request(app, 'PUT', '/api/settings', {
      models: { asr: { type: 'whisper-large-v3-turbo' } },
    })
    assert.equal(typed.status, 200)
    assert.equal(typed.body.models.asr.values.type, 'whisper-large-v3-turbo')
    assert.deepEqual(typed.body.models.asr.overridden, ['apiKey', 'type'])
    assert.equal(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).models.asr.type, 'whisper-large-v3-turbo')
    const invalidType = await request(app, 'PUT', '/api/settings', {
      models: { asr: { type: 'gpt-4o-transcribe' } },
    })
    assert.equal(invalidType.status, 400)
    assert.equal(invalidType.body.error.code, 'bad_request')
    assert.equal(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).models.asr.type, 'whisper-large-v3-turbo', 'a rejected patch is not stored')
    const clearedType = await request(app, 'PUT', '/api/settings', {
      models: { asr: { type: '' } },
    })
    assert.equal(clearedType.body.models.asr.values.type, 'MOSS-Transcribe-Diarize', 'a blank type restores the environment value')
    assert.deepEqual(clearedType.body.models.asr.overridden, ['apiKey'])

    const mimo = await request(app, 'PUT', '/api/settings', {
      models: { tts: { provider: 'mimo' } },
    })
    assert.equal(mimo.status, 200)
    assert.equal(mimo.body.models.tts.values.provider, 'mimo')
    assert.equal(mimo.body.models.tts.apiKeySet, false, 'an OpenAI key is not sent to MIMO')
    assert.equal(mimo.body.models.tts.apiKeyStored, false)
    const mimoDefaultVoice = await request(app, 'PUT', '/api/settings', {
      models: { tts: { voice: '' } },
    })
    assert.equal(mimoDefaultVoice.body.models.tts.values.voice, 'Chloe')
    const openai = await request(app, 'PUT', '/api/settings', {
      models: { tts: { provider: 'openai' } },
    })
    assert.equal(openai.body.models.tts.apiKeySet, true, 'switching back restores the matching environment key')
    assert.equal(openai.body.models.tts.values.voice, 'alloy')

    const invalidDownload = await request(app, 'PUT', '/api/settings', { download: { autoSync: 'yes' } })
    assert.equal(invalidDownload.status, 400)
    assert.equal(invalidDownload.body.error.code, 'bad_request')
    for (const download of [
      { retries: -1 },
      { retries: 1.5 },
      { maxConcurrent: 5 },
      { metadataTimeoutMs: 999 },
      { ytDlpArgs: '--proxy http://127.0.0.1:7890' },
      { ytDlpArgs: '["--proxy",123]' },
    ]) {
      const invalid = await request(app, 'PUT', '/api/settings', { download })
      assert.equal(invalid.status, 400, JSON.stringify(download))
      assert.equal(invalid.body.error.code, 'bad_request')
    }

    const invalidUrl = await request(app, 'PUT', '/api/settings', {
      models: { chat: { baseUrl: 'file:///tmp/provider' } },
    })
    assert.equal(invalidUrl.status, 400)
    assert.equal(invalidUrl.body.error.code, 'bad_request')
    const invalidPrompt = await request(app, 'PUT', '/api/settings', {
      models: { chat: { userPrompt: 'missing placeholder' } },
    })
    assert.equal(invalidPrompt.status, 400)

    const reset = await request(app, 'DELETE', '/api/settings')
    assert.equal(reset.status, 200)
    assert.equal(reset.body.models.asr.values.model, 'environment-whisper')
    assert.equal(reset.body.models.asr.values.type, 'MOSS-Transcribe-Diarize')
    assert.equal(reset.body.models.asr.apiKeySet, true)
    assert.equal(reset.body.models.asr.apiKeyStored, false)
    assert.deepEqual(reset.body.models.asr.overridden, [])
    assert.equal(reset.body.models.tts.values.baseUrl, '')
    assert.deepEqual(reset.body.download, {
      autoSync: false, retries: 3, maxConcurrent: 2, metadataTimeoutMs: 60000,
      ytDlpArgs: '[]', overridden: false, cloudConfigured: false,
    })
    assert.deepEqual(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).models, {})
    assert.deepEqual(JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).download, {})
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('model connection tests use current values and environment fallbacks without saving them', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    let payload = null
    try { payload = JSON.parse(raw) } catch { /* ASR uses multipart form data. */ }
    requests.push({ url: req.url, authorization: req.headers.authorization || '', apiKey: req.headers['api-key'] || '', raw, payload })
    if (req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: '', segments: [] }))
      return
    }
    if (req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      res.end(Buffer.from('FAKE-MP3'))
      return
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (payload?.audio) {
        const data = payload.model === 'mimo-empty' ? '' : Buffer.from('FAKE-MIMO-WAV').toString('base64')
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', audio: { id: 'audio-1', data } } }] }))
        return
      }
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const address = provider.address()
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-settings-test-'))
  const app = await launch(path.join(workspace, 'data'), {
    chatBaseUrl: baseUrl,
    chatApiKey: 'environment-chat-key',
    chatModel: 'environment-chat',
    chatUserPrompt: '{{transcript}}',
    ttsProvider: 'openai',
    ttsBaseUrl: baseUrl,
    ttsApiKey: 'environment-openai-key',
    ttsModel: 'environment-tts',
  })
  try {
    const cases = [
      ['asr', { type: 'MOSS-Transcribe-Diarize', baseUrl, apiKey: 'asr-key', model: 'asr-test', responseFormat: '', prompt: 'terms' }],
      ['chat', { baseUrl, apiKey: 'chat-key', model: 'chat-test', systemPrompt: '', userPrompt: '{{transcript}}' }],
      ['translate', { baseUrl: '', apiKey: '', model: '', systemPrompt: '只输出编号和译文，不解释。' }],
      ['tts', { provider: 'openai', baseUrl, apiKey: 'tts-key', model: 'tts-test', voice: 'alloy', stylePrompt: '' }],
    ]
    for (const [model, values] of cases) {
      const result = await request(app, 'POST', '/api/settings/test', { model, values })
      assert.equal(result.status, 200, `${model}: ${JSON.stringify(result.body)}`)
      assert.deepEqual(result.body, { ok: true })
    }
    assert.deepEqual(requests.map(item => item.url), [
      '/v1/audio/transcriptions',
      '/v1/chat/completions',
      '/v1/chat/completions',
      '/v1/audio/speech',
    ])
    assert.equal(requests[0].authorization, 'Bearer asr-key')
    assert.equal(requests[0].raw.includes('asr-test'), true)
    assert.match(requests[0].raw, /name="response_format"\r\n\r\njson/, 'diarization asks for json by default')
    assert.equal(requests[1].payload.model, 'chat-test')
    assert.equal(requests[1].authorization, 'Bearer chat-key')
    assert.equal(requests[2].payload.model, 'environment-chat')
    assert.equal(requests[2].authorization, 'Bearer environment-chat-key')
    assert.equal(requests[2].payload.messages[0].role, 'system')
    assert.equal(requests[2].payload.messages[0].content, '只输出编号和译文，不解释。')
    assert.equal(requests[3].payload.model, 'tts-test')
    assert.equal(requests[3].payload.voice, 'alloy')
    assert.equal(requests[3].authorization, 'Bearer tts-key')

    const whisper = await request(app, 'POST', '/api/settings/test', {
      model: 'asr',
      values: { type: 'whisper-large-v3-turbo', baseUrl, apiKey: 'asr-key', model: 'whisper-large-v3-turbo', responseFormat: '', prompt: '' },
    })
    assert.equal(whisper.status, 200, JSON.stringify(whisper.body))
    assert.match(requests.at(-1).raw, /name="model"\r\n\r\nwhisper-large-v3-turbo/)
    assert.match(requests.at(-1).raw, /name="response_format"\r\n\r\nverbose_json/, 'whisper asks for verbose_json by default')
    const gptWhisper = await request(app, 'POST', '/api/settings/test', {
      model: 'asr',
      values: { type: 'whisper-large-v3-turbo', baseUrl, apiKey: 'asr-key', model: 'gpt-4o-transcribe', responseFormat: '', prompt: '' },
    })
    assert.equal(gptWhisper.status, 200, JSON.stringify(gptWhisper.body))
    assert.match(requests.at(-1).raw, /name="response_format"\r\n\r\njson/, 'gpt-4o* still answers with json')
    const invalidType = await request(app, 'POST', '/api/settings/test', {
      model: 'asr',
      values: { type: 'whisper-v2', baseUrl, apiKey: 'asr-key', model: 'asr-test', responseFormat: '', prompt: '' },
    })
    assert.equal(invalidType.status, 400)
    assert.equal(invalidType.body.error.code, 'bad_request')

    const withoutPrompt = await request(app, 'POST', '/api/settings/test', {
      model: 'translate',
      values: { baseUrl: '', apiKey: '', model: '', systemPrompt: '' },
    })
    assert.equal(withoutPrompt.status, 200)
    assert.deepEqual(requests.at(-1).payload.messages, [{ role: 'user', content: '[1] Hello world.' }])

    const mimo = await request(app, 'POST', '/api/settings/test', {
      model: 'tts',
      values: {
        provider: 'mimo', baseUrl, apiKey: 'mimo-key', model: 'mimo-v2.5-tts', voice: 'Chloe',
        stylePrompt: 'Bright, cheerful, and fast.',
      },
    })
    assert.equal(mimo.status, 200, JSON.stringify(mimo.body))
    const mimoRequest = requests.at(-1)
    assert.equal(mimoRequest.url, '/v1/chat/completions')
    assert.equal(mimoRequest.apiKey, 'mimo-key')
    assert.equal(mimoRequest.authorization, '')
    assert.deepEqual(mimoRequest.payload.messages, [
      { role: 'user', content: 'Bright, cheerful, and fast.' },
      { role: 'assistant', content: '你好' },
    ])
    assert.deepEqual(mimoRequest.payload.audio, { format: 'wav', voice: 'Chloe' })

    const emptyMimo = await request(app, 'POST', '/api/settings/test', {
      model: 'tts',
      values: { provider: 'mimo', baseUrl, apiKey: '', model: 'mimo-empty', voice: 'Chloe', stylePrompt: '' },
    })
    assert.equal(emptyMimo.status, 502)
    assert.equal(emptyMimo.body.error.code, 'tts_failed')

    await request(app, 'PUT', '/api/settings', {
      models: {
        tts: { provider: 'mimo', baseUrl, apiKey: 'saved-mimo-key', model: 'mimo-v2.5-tts', voice: 'Chloe' },
      },
    })
    const environmentFallback = await request(app, 'POST', '/api/settings/test', {
      model: 'tts',
      values: { provider: 'openai', baseUrl, apiKey: '', model: 'environment-tts', voice: '', stylePrompt: '' },
    })
    assert.equal(environmentFallback.status, 200, JSON.stringify(environmentFallback.body))
    assert.equal(requests.at(-1).url, '/v1/audio/speech')
    assert.equal(requests.at(-1).authorization, 'Bearer environment-openai-key')
    assert.equal(requests.at(-1).payload.voice, 'alloy')

    await request(app, 'PUT', '/api/settings', { models: { tts: { voice: '' } } })
    const mimoDefaultVoice = await request(app, 'POST', '/api/settings/test', {
      model: 'tts',
      values: { provider: 'mimo', baseUrl, apiKey: '', model: 'mimo-v2.5-tts', voice: '', stylePrompt: '' },
    })
    assert.equal(mimoDefaultVoice.status, 200)
    assert.equal(requests.at(-1).apiKey, 'saved-mimo-key')
    assert.equal(requests.at(-1).payload.audio.voice, 'Chloe')
    assert.equal((await request(app, 'GET', '/api/settings')).body.models.tts.values.voice, 'Chloe')

    await request(app, 'PUT', '/api/settings', {
      models: { chat: { model: 'saved-chat', apiKey: 'saved-chat-key' } },
    })
    const fallback = await request(app, 'POST', '/api/settings/test', {
      model: 'chat',
      values: { baseUrl, apiKey: '', model: '', systemPrompt: '', userPrompt: '{{transcript}}' },
    })
    assert.equal(fallback.status, 200)
    assert.equal(requests.at(-1).payload.model, 'environment-chat')
    assert.equal(requests.at(-1).authorization, 'Bearer saved-chat-key')

    const translatedDraft = await request(app, 'POST', '/api/settings/test', {
      model: 'translate',
      values: { baseUrl: '', apiKey: '', model: '' },
      chatValues: { baseUrl, apiKey: 'draft-chat-key', model: 'draft-chat', systemPrompt: '', userPrompt: '{{transcript}}' },
    })
    assert.equal(translatedDraft.status, 200)
    assert.equal(requests.at(-1).payload.model, 'draft-chat')
    assert.equal(requests.at(-1).authorization, 'Bearer draft-chat-key')
    assert.equal((await request(app, 'GET', '/api/settings')).body.models.chat.values.model, 'saved-chat')
  } finally {
    await app.close()
    await new Promise(resolve => provider.close(resolve))
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('Chinese dubbing decodes MIMO audio and passes WAV clips to ffmpeg', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-mimo-dub-'))
  const dataDir = path.join(workspace, 'data')
  mkdirSync(path.join(dataDir, 'videos'), { recursive: true })
  mkdirSync(path.join(dataDir, 'summaries'), { recursive: true })
  const id = 'audio-mimo'
  writeFileSync(path.join(dataDir, 'videos', `${id}.mp3`), 'SOURCE-AUDIO')
  writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
    version: 1,
    videos: [{
      id, type: 'audio', title: 'MIMO demo', channel: 'Demo', duration: 1, size: 12,
      mime: 'audio/mpeg', url: 'https://example.com/audio', filename: `videos/${id}.mp3`,
      createdAt: '2026-12-25T00:00:00.000Z',
    }],
  }))
  writeFileSync(path.join(dataDir, 'summaries', `${id}.json`), JSON.stringify({
    version: 1, id, subtitles: [{ start: 0, end: 1, text: 'Hello world.' }], summary: 'saved',
  }))
  const requests = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push({ url: req.url, headers: req.headers, payload })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (payload.audio) {
      res.end(JSON.stringify({
        id: 'mimo-response',
        choices: [{
          finish_reason: 'stop', index: 0,
          message: {
            role: 'assistant', content: '',
            audio: { id: 'audio-1', data: Buffer.from('RIFF-FAKE-MIMO-WAV').toString('base64') },
          },
        }],
      }))
      return
    }
    res.end(JSON.stringify({ choices: [{ message: { content: '[1] 你好，世界。' } }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`
  const ffmpegLog = path.join(workspace, 'ffmpeg.log')
  const ffmpeg = path.join(workspace, 'fake-ffmpeg')
  writeFileSync(ffmpeg, `#!${process.execPath}
const { appendFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('-version')) process.exit(0)
appendFileSync(${JSON.stringify(ffmpegLog)}, JSON.stringify(args) + '\\n')
writeFileSync(args[args.length - 1], 'FAKE-DUB-MP3')
`, 'utf8')
  chmodSync(ffmpeg, 0o755)
  const app = await launch(dataDir, {
    ffmpegPath: ffmpeg,
    chatBaseUrl: baseUrl,
    chatModel: 'chat-test',
    ttsProvider: 'mimo',
    ttsBaseUrl: baseUrl,
    ttsApiKey: 'mimo-secret',
    ttsModel: '',
    ttsVoice: '',
    ttsStylePrompt: ' cheerful and clear ',
  })
  try {
    const response = await fetch(`${app.url}/api/videos/${id}/dub`, { method: 'POST' })
    assert.equal(response.status, 200)
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(events.at(-1).type, 'done')
    assert.equal(events.at(-1).audio.id, `dub-${id}`)
    assert.equal(requests.length, 2, 'saved subtitles skip ASR; one translation and one MIMO synthesis')
    const synthesis = requests[1]
    assert.equal(synthesis.url, '/v1/chat/completions')
    assert.equal(synthesis.headers['api-key'], 'mimo-secret')
    assert.equal(synthesis.payload.model, 'mimo-v2.5-tts')
    assert.deepEqual(synthesis.payload.messages, [
      { role: 'user', content: 'cheerful and clear' },
      { role: 'assistant', content: '你好，世界。' },
    ])
    assert.deepEqual(synthesis.payload.audio, { format: 'wav', voice: 'Chloe' })
    const ffmpegCalls = readFileSync(ffmpegLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const conversion = ffmpegCalls.find(args => args.some(argument => argument.endsWith('speech-00000.wav')))
    assert.ok(conversion, 'the original MIMO WAV is sent to ffmpeg')
    assert.ok(conversion.at(-1).endsWith('speech-00000-normalized.wav'))
    assert.notEqual(conversion[conversion.indexOf('-i') + 1], conversion.at(-1), 'ffmpeg never overwrites its input')
    const chinese = JSON.parse(readFileSync(path.join(dataDir, 'summaries', `dub-${id}.json`), 'utf8'))
    assert.deepEqual(chinese.subtitles, [{ start: 0, end: 1, text: '你好，世界。' }])
    assert.equal(readFileSync(path.join(dataDir, 'subtitles', `dub-${id}.zh-CN.srt`), 'utf8'), [
      '1',
      '00:00:00,000 --> 00:00:01,000',
      '你好，世界。',
      '',
    ].join('\n'))
  } finally {
    await app.close()
    await new Promise(resolve => provider.close(resolve))
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('a damaged model settings file returns a localized configuration error', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'ytb-settings-corrupt-'))
  const dataDir = path.join(workspace, 'data')
  const app = await launch(dataDir)
  try {
    writeFileSync(path.join(dataDir, 'settings.json'), '{bad json', 'utf8')
    const result = await request(app, 'GET', '/api/settings')
    assert.equal(result.status, 500)
    assert.equal(result.body.error.code, 'settings_corrupt')
  } finally {
    await app.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})
