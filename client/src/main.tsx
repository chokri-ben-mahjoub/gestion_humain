import '@fontsource-variable/figtree';
import '@fontsource-variable/noto-sans-arabic';
import '@fontsource-variable/bricolage-grotesque';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App';
import { AuthProvider } from './auth';
import Confirmation from './components/Confirmation';
import MiseAJour from './components/MiseAJour';
import './index.css';
import './i18n';
import { applyTheme, lightWhenPrinting } from './theme';

applyTheme();
lightWhenPrinting();
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 15_000 } },
  // Une demande traitée quitte aussitôt la cloche, quel que soit l'écran.
  mutationCache: new MutationCache({ onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['notifications'] }); } }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter><App /></BrowserRouter>
      </AuthProvider>
      <Confirmation />
      <MiseAJour />
    </QueryClientProvider>
  </StrictMode>,
);
