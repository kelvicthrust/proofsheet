import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ReviewRoute } from './App.tsx';
import './d7.css';
import './shell.css';
import './panel.css';

// Strip the one-time grant before anything renders or loads.
const grant = new URLSearchParams(location.hash.slice(1)).get('grant');
if (grant) history.replaceState(history.state, '', location.pathname + location.search);

// A fresh link pasted into this tab only changes the fragment, so reload to redeem it.
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#grant=')) location.reload();
});

const router = createBrowserRouter([
  { path: '/r/:review', element: <ReviewRoute grant={grant} /> },
  {
    path: '*',
    element: (
      <main className="gate">
        <h1>Proofsheet</h1>
        <p>Open the review link your agent gave you.</p>
      </main>
    ),
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
