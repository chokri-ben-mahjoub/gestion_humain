import '@fontsource-variable/figtree';
import '@fontsource-variable/noto-sans-arabic';
import '@fontsource-variable/bricolage-grotesque';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App';
import { AuthProvider } from './auth';
import MiseAJour from './components/MiseAJour';
import './index.css';
import './i18n';
import { applyTheme } from './theme';

applyTheme();
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter><App /></BrowserRouter>
      </AuthProvider>
      <MiseAJour />
    </QueryClientProvider>
  </StrictMode>,
);
