import { YijingApp } from '@yijing/app-features';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createWebHost } from './host/webHost';
import './styles.css';

const webHost = createWebHost({ autoDetectSameOrigin: true });

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <YijingApp host={webHost} />
    </StrictMode>
  );
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
