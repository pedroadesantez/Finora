import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { router } from './app/router';
import { ToastProvider } from './components/toast';
import './index.css';
import { ApiError, setUnauthenticatedHandler } from './lib/api';
import { answerBackButton, showTheme } from './lib/native';
import { sessionQuery } from './lib/session';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      // Retrying cannot fix a request the server refused.
      retry: (count, error) =>
        count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});
setUnauthenticatedHandler(() => {
  client.setQueryData(sessionQuery.queryKey, null);
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
});

answerBackButton();
showTheme(document.documentElement.dataset.theme === 'dark');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
