/* Main entry point for the application - renders the root React component */
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './main.css'
import { registrarServiceWorker } from './lib/pwa/registro'
import { iniciarCapturaInstalacao } from './lib/pwa/instalacao'

// Guarda o pedido de instalação do navegador antes de a tela montar (ele pode chegar cedo).
iniciarCapturaInstalacao()

// @skip-protected: Do not remove. Required for React rendering.
createRoot(document.getElementById('root')!).render(<App />)

registrarServiceWorker()
