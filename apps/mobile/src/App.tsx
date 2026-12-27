import { App as CapApp } from '@capacitor/app';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { YijingApp, isYijingAppHistoryAvailable, type AppHostAdapter } from '@yijing/app-features';
import type { ThemeId } from '@yijing/ui';
import { useEffect, useMemo } from 'react';
import { createMobileHost } from './host/mobileHost';

/** Minimal Capacitor StatusBar surface for theme-synced status bar styling. */
export interface StatusBarPluginLike {
  setStyle(options: { style: Style }): Promise<void>;
  setBackgroundColor(options: { color: string }): Promise<void>;
}

/** Minimal Capacitor App surface for Android hardware back button integration. */
export interface CapAppPluginLike {
  addListener(
    eventName: 'backButton',
    listenerFunc: (event: { canGoBack: boolean }) => void
  ): Promise<PluginListenerHandle>;
  minimizeApp(): Promise<void>;
  exitApp(): Promise<void>;
}

/** MobileApp root component properties. */
export interface MobileAppProps {
  host?: AppHostAdapter;
  defaultTheme?: ThemeId;
  native?: boolean;
  statusBar?: StatusBarPluginLike;
  capApp?: CapAppPluginLike;
}

const THEME_SURFACE_COLORS: Record<ThemeId, { color: string; dark: boolean }> = {
  xuanzhi: { color: '#F4EFE6', dark: false },
  yaomo: { color: '#141311', dark: true },
  'minimal-light': { color: '#FAFAFA', dark: false },
  'minimal-dark': { color: '#09090B', dark: true }
};

/**
 * Synchronize HTML `<meta name="theme-color">` and native Android/iOS status bar styling
 * across all four Yijing themes (`xuanzhi`, `yaomo`, `minimal-light`, `minimal-dark`).
 *
 * @param theme Active semantic theme ID.
 * @param options Optional native toggle and StatusBar plugin override.
 */
export async function syncStatusBarTheme(
  theme: ThemeId,
  options: { native?: boolean; statusBar?: StatusBarPluginLike } = {}
): Promise<void> {
  const entry = THEME_SURFACE_COLORS[theme] ?? THEME_SURFACE_COLORS.xuanzhi;
  let resolvedColor = entry.color;

  if (typeof document !== 'undefined') {
    const computedCanvas = getComputedStyle(document.documentElement)
      .getPropertyValue('--surface-canvas')
      .trim();
    if (computedCanvas) resolvedColor = computedCanvas;

    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = resolvedColor;

    const appleMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="apple-mobile-web-app-status-bar-style"]'
    );
    if (appleMeta) {
      appleMeta.content = entry.dark ? 'black-translucent' : 'default';
    }
  }

  const isNative = options.native ?? Capacitor.isNativePlatform();
  if (!isNative) return;

  const bar = options.statusBar ?? StatusBar;
  await bar.setStyle({ style: entry.dark ? Style.Dark : Style.Light });
  if (Capacitor.getPlatform() !== 'ios') {
    await bar.setBackgroundColor({ color: resolvedColor });
  }
}

const OPEN_POPUP_SELECTOR =
  '[role="listbox"][data-state="open"], [role="menu"][data-state="open"]';
const OPEN_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

/**
 * 向当前最上层打开中的浮层派发 Escape 键盘事件：
 * 优先关闭 Select/下拉列表（role=listbox/menu data-state=open），再回退到 Dialog / Sheet。
 * 多个同类浮层时取文档顺序最后一个，返回是否找到了打开中的浮层。
 */
function dismissTopOpenOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  const popups = document.querySelectorAll<HTMLElement>(OPEN_POPUP_SELECTOR);
  const dialogs = popups.length > 0 ? null : document.querySelectorAll<HTMLElement>(OPEN_DIALOG_SELECTOR);
  const candidates = popups.length > 0 ? popups : dialogs;
  if (!candidates || candidates.length === 0) return false;
  const target = candidates[candidates.length - 1];
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true
    })
  );
  return true;
}

/**
 * Capacitor 7 mobile root shell wrapping `<YijingApp host={mobileHost} />` with safe-area styling,
 * 4-theme status-bar color synchronization, and Android hardware back-button handling.
 *
 * @param props Optional injected mobile host, default theme, and native plugin overrides.
 * @returns Mobile application root element.
 */
export function MobileApp({
  host,
  defaultTheme = 'xuanzhi',
  native,
  statusBar,
  capApp
}: MobileAppProps) {
  const activeHost = useMemo(() => host ?? createMobileHost(), [host]);

  useEffect(() => {
    const applyFromDom = () => {
      const current = (document.documentElement.dataset.theme as ThemeId) || defaultTheme;
      void syncStatusBarTheme(current, { native, statusBar });
    };
    applyFromDom();

    const observer = new MutationObserver(() => applyFromDom());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
    return () => observer.disconnect();
  }, [defaultTheme, native, statusBar]);

  useEffect(() => {
    const isNative = native ?? Capacitor.isNativePlatform();
    if (!isNative) return;

    const appPlugin = capApp ?? CapApp;
    let handle: PluginListenerHandle | null = null;
    let disposed = false;

    void appPlugin
      .addListener('backButton', ({ canGoBack }) => {
        if (dismissTopOpenOverlay()) {
          return;
        }
        const hasAppHistory = isYijingAppHistoryAvailable();
        const canUseBrowserHistory = canGoBack && window.history.length > 1;
        if (
          (hasAppHistory || canUseBrowserHistory) &&
          typeof window.history.back === 'function'
        ) {
          window.history.back();
          return;
        }
        void appPlugin.minimizeApp().catch(() => appPlugin.exitApp());
      })
      .then((listener) => {
        if (disposed) {
          void listener.remove();
        } else {
          handle = listener;
        }
      });

    return () => {
      disposed = true;
      if (handle) void handle.remove();
    };
  }, [capApp, native]);

  return (
    <div className="mobile-safe-shell">
      <YijingApp host={activeHost} defaultTheme={defaultTheme} />
    </div>
  );
}

export default MobileApp;
