import { YijingApp } from '@yijing/app-features';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createDesktopHost } from './host/desktopHost';
import './styles.css';

declare global {
  interface Window {
    __yijingDesktopAction?: (space: string) => void;
  }
}

const defaultServerUrl = (import.meta.env.VITE_DEFAULT_SERVER_URL ?? '').trim() || null;
const desktopHost = createDesktopHost({ defaultServerUrl });

// 接收来自系统托盘 / macOS 原生菜单的空间切换指令（仅限 5 大核心空间，不含任何 Skill 菜单）
window.__yijingDesktopAction = (space: string) => {
  const navBtn = document.querySelector<HTMLButtonElement>(`[data-nav-space="${CSS.escape(space)}"]`);
  navBtn?.click();
};

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <YijingApp host={desktopHost} />
    </StrictMode>
  );
}
