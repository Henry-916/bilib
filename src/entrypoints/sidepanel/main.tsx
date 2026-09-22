import React from 'react';
import ReactDOM from 'react-dom/client';
import '../../assets/tailwind.css';
import { App } from './App';

document.documentElement.dataset.skin = 'exlibris';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
