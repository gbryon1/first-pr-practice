import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { EFFECTS, TRANSITIONS } from './lib/catalog.js';
import './styles.css';

window.__catalog = { EFFECTS, TRANSITIONS };
createRoot(document.getElementById('root')).render(<App />);
