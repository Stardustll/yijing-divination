import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MobileApp } from './App';
import { createMobileHost } from './host/mobileHost';
import './styles/mobile.css';

const defaultServerUrl = (import.meta.env.VITE_DEFAULT_SERVER_URL ?? '').trim() || null;
const mobileHost = createMobileHost({ defaultServerUrl });

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <MobileApp host={mobileHost} />
    </StrictMode>
  );
}
