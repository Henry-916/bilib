import React from 'react';
import ReactDOM from 'react-dom/client';
import '../../assets/tailwind.css';
import { Workspace } from './Workspace';

document.documentElement.dataset.skin = 'exlibris';
document.documentElement.classList.add('dark');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Workspace />
  </React.StrictMode>,
);
