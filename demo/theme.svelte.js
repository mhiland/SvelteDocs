// Host-side theme state for the demo. Svelte 5 props are only reactive when the
// props object itself is reactive, so the theme lives in a rune-backed store that
// main.js hands to mount() and the toggle mutates.
export const ui = $state({ theme: localStorage.getItem('theme') || 'light' })

export function applyTheme(next) {
  ui.theme = next
  document.documentElement.setAttribute('data-theme', next)
  localStorage.setItem('theme', next)
}

export function toggleTheme() {
  applyTheme(ui.theme === 'dark' ? 'light' : 'dark')
}
