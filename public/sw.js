// Service worker básico: cache do app shell (HTML, JS, CSS, ícones).
// Navegação: rede primeiro; sem rede, serve a página em cache ou /offline.html.
// Chamadas à API (PocketBase /api/) nunca são cacheadas.
const VERSAO = 'mcc-pwa-v1'
const CACHE_SHELL = `${VERSAO}-shell`
const ARQUIVOS_SHELL = [
  '/',
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_SHELL)
      .then((cache) => cache.addAll(ARQUIVOS_SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((chaves) =>
        Promise.all(
          chaves
            .filter((c) => c.startsWith('mcc-pwa-') && c !== CACHE_SHELL)
            .map((c) => caches.delete(c)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copia = res.clone()
          caches.open(CACHE_SHELL).then((cache) => cache.put('/', copia))
          return res
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_SHELL)
          return (
            (await cache.match('/')) || (await cache.match('/offline.html')) || Response.error()
          )
        }),
    )
    return
  }

  // Recursos estáticos: cache primeiro, rede como fallback (e guarda o que vier da rede).
  event.respondWith(
    caches.match(req).then((emCache) => {
      if (emCache) return emCache
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copia = res.clone()
          caches.open(CACHE_SHELL).then((cache) => cache.put(req, copia))
        }
        return res
      })
    }),
  )
})
