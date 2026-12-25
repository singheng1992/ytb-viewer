(() => {
  'use strict'

  let theme = null
  try {
    const savedTheme = localStorage.getItem('ytb-viewer-theme')
    if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme
  } catch {
    // Fall back to the local time when storage is unavailable.
  }

  if (theme === null) {
    const hour = new Date().getHours()
    theme = hour >= 7 && hour < 19 ? 'light' : 'dark'
  }

  document.documentElement.dataset.theme = theme
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.content = theme === 'dark' ? '#0d1117' : '#f4f6f9'
})()
