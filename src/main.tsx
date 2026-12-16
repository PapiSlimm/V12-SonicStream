import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { ToastProvider } from './components/ui/Toast'
import { Elements } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import { ErrorBoundary } from './components/ErrorBoundary';

// V12 Ecosystem SSO: if another V12 app handed this user off with ?v12_sso=<token>,
// adopt it as our session token before anything reads auth, then clean the URL.
// SonicStream signs/verifies with the shared JWT_SECRET, so a peer's handoff token
// is immediately a valid SonicStream session (the user is auto-provisioned on first use).
(function consumeV12Sso() {
  try {
    const url = new URL(window.location.href);
    const t = url.searchParams.get('v12_sso');
    if (t) {
      localStorage.setItem('sonic_token', t);
      url.searchParams.delete('v12_sso');
      window.history.replaceState({}, '', url.toString());
    }
  } catch { /* storage/URL unavailable — ignore */ }
})();

let stripePromise: any;
try {
  const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || 'pk_test_51P4B2vH6oJuJzK7Fp8oK9L7mNs8vR9tX1yZ3xW5vU7tS9rQ7pB6aC5dE4fG3hI2jK1lM0nO9pP8qQ7rR6sS5tT4uU3vV2wW1xX0yP';
  stripePromise = loadStripe(stripePublishableKey);
} catch (e) {
  console.error("Stripe initialization failed (non-blocking):", e);
  stripePromise = Promise.resolve(null);
}

// Service worker policy (2026-12-04): we NO LONGER register a caching service
// worker. The previous one cached the app shell and trapped returning users on
// stale builds after each redeploy (the app failed to mount; users could not
// even log out). We now proactively unregister any existing worker and clear
// its caches on every load, so returning browsers self-heal. public/sw.js is a
// no-op kill-switch that also unregisters itself for browsers whose old
// registration auto-updates to it.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then(registrations => registrations.forEach(r => r.unregister()))
    .catch(() => { /* ignore */ });
  if (typeof caches !== 'undefined') {
    caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => { /* ignore */ });
  }
}

// Safe Initialization logic wrapper to execute rendering only after DOM elements are fully ready.
const mountReactApplication = () => {
  console.log("%c[Main Entry] DOMContentLoaded event parsed. Mounting React application...", "color: #3b82f6; font-weight: bold;");
  
  const rootElement = document.getElementById('root');
  if (!rootElement) {
    console.error("%c[Main Entry] Fatal: Target container #root not found inside the index.html document!", "color: #ef4444; font-weight: bold;");
    return;
  }

  try {
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <ErrorBoundary>
          <ToastProvider>
            <Elements stripe={stripePromise}>
              <App />
            </Elements>
          </ToastProvider>
        </ErrorBoundary>
      </React.StrictMode>
    );
    console.log("%c[Main Entry] React.createRoot of #root successfully initiated and rendered without throw-exceptions.", "color: #c81e3a; font-weight: bold;");
  } catch (error) {
    console.error("%c[Main Entry] Failed during synchronous execution of ReactDOM.createRoot mount:", "color: #f59e0b;", error);
  }
};

// Register globel re-mount trigger for diagnostic recovery
(window as any).__reMountReactApp = () => {
  console.log("%c[Recovery] Executing programmatic React re-mount...", "color: #a78bfa; font-weight: bold;");
  mountReactApplication();
};

// Check ready state - if interactive or complete, we can mount immediately
if (document.readyState === 'loading') {
  console.log("%c[Main Entry] Document readyState is 'loading'. Waiting for DOMContentLoaded event...", "color: #a1a1aa;");
  document.addEventListener('DOMContentLoaded', mountReactApplication);
} else {
  console.log(`%c[Main Entry] Document readyState is already '${document.readyState}'. Bootstrapping immediately.`, "color: #a1a1aa;");
  mountReactApplication();
}

