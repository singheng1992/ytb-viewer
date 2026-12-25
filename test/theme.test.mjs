import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8')

function initializeTheme(hour, savedTheme = null) {
  const documentElement = { dataset: {} }
  const themeColor = { content: '' }
  const context = {
    Date: class {
      getHours() { return hour }
    },
    document: {
      documentElement,
      querySelector(selector) {
        assert.equal(selector, 'meta[name="theme-color"]')
        return themeColor
      },
    },
    localStorage: {
      getItem(key) {
        assert.equal(key, 'ytb-viewer-theme')
        return savedTheme
      },
    },
  }
  vm.runInNewContext(source, context)
  return { theme: documentElement.dataset.theme, color: themeColor.content }
}

test('theme follows local day and night hours', () => {
  assert.deepEqual(initializeTheme(7), { theme: 'light', color: '#f4f6f9' })
  assert.deepEqual(initializeTheme(12), { theme: 'light', color: '#f4f6f9' })
  assert.deepEqual(initializeTheme(18), { theme: 'light', color: '#f4f6f9' })
  assert.deepEqual(initializeTheme(19), { theme: 'dark', color: '#0d1117' })
  assert.deepEqual(initializeTheme(0), { theme: 'dark', color: '#0d1117' })
  assert.deepEqual(initializeTheme(6), { theme: 'dark', color: '#0d1117' })
})

test('saved manual theme overrides the time and invalid values are ignored', () => {
  assert.equal(initializeTheme(12, 'dark').theme, 'dark')
  assert.equal(initializeTheme(0, 'light').theme, 'light')
  assert.equal(initializeTheme(12, 'blue').theme, 'light')
})
