// Registra o service worker (public/sw.js) apenas em produção e em navegadores que suportam.
export function registrarServiceWorker(): void {
  if (!import.meta.env.PROD) return
  if (!('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Sem SW o app continua funcionando normalmente online.
    })
  })
}
