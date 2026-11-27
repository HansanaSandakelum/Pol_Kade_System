import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/inter';
import './index.css';
import './i18n';
import { App } from './App';
import { bindTheme } from './stores/uiStore';

bindTheme();

window.addEventListener('error', (e) => window.pos?.app.logError(`window error: ${e.message}`, e.error?.stack));
window.addEventListener('unhandledrejection', (e) => window.pos?.app.logError(`unhandled rejection: ${String(e.reason?.message ?? e.reason)}`, e.reason?.stack));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
