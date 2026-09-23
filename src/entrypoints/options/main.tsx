import React from 'react';
import ReactDOM from 'react-dom/client';
import '../../assets/tailwind.css';
import { Options } from './Options';

document.documentElement.dataset.skin = 'exlibris';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Options />
  </React.StrictMode>,
);
