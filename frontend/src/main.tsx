import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { App } from './App'
import { AppProviders } from './app/AppProviders'
import { queryClient } from './app/queryClient'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Idioma y tema. El tema depende del idioma (MUI localiza sus componentes
        con el paquete `esES`/`enUS`), así que van juntos y en ese orden. */}
    <AppProviders>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </AppProviders>
  </StrictMode>
)
