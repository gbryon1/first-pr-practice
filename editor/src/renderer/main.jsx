import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { EFFECTS, TRANSITIONS } from './lib/catalog.js';
import './styles.css';

window.__catalog = { EFFECTS, TRANSITIONS };

// In a plain browser there is no desktop main process: use the web stand-in.
if (!window.api) {
  const { installWebApi } = await import('./web/webapi.js');
  await installWebApi();
}
createRoot(document.getElementById('root')).render(<App />);
