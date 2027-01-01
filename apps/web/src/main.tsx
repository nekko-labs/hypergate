import React from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './styles.css';
import './components/map/map.css';
import { App } from './App';
import { SignInPage } from './components/connect/SignInPage';
import { ToastProvider } from './toast';

// `?signin=<server>` is where a provider's sign-in page lands in the browser.
const signIn = new URLSearchParams(window.location.search).get('signin');

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToastProvider>
      {signIn === null ? <App /> : <SignInPage serverId={signIn} />}
    </ToastProvider>
  </React.StrictMode>,
);
