import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMemoryHost, YijingApp } from '@yijing/app-features';
import { divine } from '@yijing/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileApp, type CapAppPluginLike } from '../src/App';

function resetLocation(): void {
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}`
  );
}

function createCapAppMock() {
  let backCallback: ((event: { canGoBack: boolean }) => void) | null = null;
  const minimizeApp = vi.fn(async () => undefined);
  const exitApp = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const capApp: CapAppPluginLike = {
    async addListener(_eventName, listenerFunc) {
      backCallback = listenerFunc;
      return { remove };
    },
    minimizeApp,
    exitApp
  };
  return {
    capApp,
    minimizeApp,
    exitApp,
    remove,
    getBackCallback: () => backCallback
  };
}

const statusBarMock = {
  setStyle: vi.fn(async () => undefined),
  setBackgroundColor: vi.fn(async () => undefined)
};

function getMobileNav(): HTMLElement {
  return screen.getByRole('navigation', { name: '移动端工作台导航' });
}

beforeAll(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false
      })
    });
  }
  if (typeof Element !== 'undefined') {
    if (typeof Element.prototype.scrollIntoView !== 'function') {
      Element.prototype.scrollIntoView = () => {};
    }
    if (typeof Element.prototype.hasPointerCapture !== 'function') {
      Element.prototype.hasPointerCapture = () => false;
    }
    if (typeof Element.prototype.setPointerCapture !== 'function') {
      Element.prototype.setPointerCapture = () => {};
    }
    if (typeof Element.prototype.releasePointerCapture !== 'function') {
      Element.prototype.releasePointerCapture = () => {};
    }
  }
});

beforeEach(() => {
  resetLocation();
  delete document.documentElement.dataset.yijingCanGoBack;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('@yijing/mobile shell, navigation history, back button, and access gate', () => {
  it('使用 h-full 全高根、唯一 main 滚动区、shrink-0 底栏外层，并在切换空间时重置滚动', async () => {
    const { container } = render(<YijingApp host={createMemoryHost()} />);

    const root = container.querySelector<HTMLElement>('[data-yijing-app-shell]');
    expect(root).not.toBeNull();
    expect(root!).toHaveClass('h-full', 'min-h-0', 'overflow-hidden');
    expect(root!.className).not.toMatch(/\bh-screen\b/);

    const main = container.querySelector<HTMLElement>('main');
    expect(main).not.toBeNull();
    expect(main).toHaveAttribute('data-app-main-scroll');
    expect(main!).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain');

    const wrapper = container.querySelector<HTMLElement>('[data-mobile-nav-wrapper]');
    expect(wrapper).not.toBeNull();
    expect(wrapper!).toHaveClass('relative', 'z-30', 'shrink-0', 'md:hidden');
    expect(wrapper!.contains(getMobileNav())).toBe(true);

    // 切换底部导航空间后 main 滚动位置归零，且 hash 同步为目标空间
    main!.scrollTop = 240;
    fireEvent.click(within(getMobileNav()).getByRole('button', { name: '典籍' }));
    await waitFor(() => expect(window.location.hash).toBe('#library'));
    expect(main!.scrollTop).toBe(0);

    const mobileCss = readFileSync(resolve(process.cwd(), 'src/styles/mobile.css'), 'utf8');
    expect(mobileCss).toContain('100dvh');
    expect(mobileCss).toContain('overscroll-behavior');
    expect(mobileCss).toContain('env(safe-area-inset-top');
    expect(mobileCss).toContain('env(safe-area-inset-bottom');
    expect(mobileCss).toContain('@import "@yijing/ui/base.css"');
      expect(mobileCss).toContain('--text-xs: 0.6875rem');
      expect(mobileCss).toContain('--text-xs--line-height: 1.55');
      expect(mobileCss).toContain('--text-sm--line-height: 1.55');
      expect(mobileCss).toContain('--text-base--line-height: 1.6');
      expect(mobileCss).toContain('--text-2xl: 1.25rem');
      expect(mobileCss).toContain('--text-2xl--line-height: 1.25');
      expect(mobileCss).toContain('scrollbar-width: none');
      expect(mobileCss).toContain('*::-webkit-scrollbar');
      expect(mobileCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('应用内路由历史：首次 replaceState，切换空间 pushState 去重，popstate/hashchange 恢复状态', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<YijingApp host={createMemoryHost()} />);

    await waitFor(() => expect(window.location.hash).toBe('#cast'));
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('false');

    const nav = getMobileNav();
    const ledgerButton = within(nav).getByRole('button', { name: '卦录' });
    fireEvent.click(ledgerButton);
    await waitFor(() => expect(window.location.hash).toBe('#ledger'));
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy.mock.calls[0]?.[2]).toBe('#ledger');
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('true');

    // 同一目标重复点击不重复写入历史
    fireEvent.click(ledgerButton);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // 设置空间写入 #settings/<tab>
    fireEvent.click(within(nav).getByRole('button', { name: '设置' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings/strategy'));
    expect(pushSpy).toHaveBeenCalledTimes(2);

    // 模拟浏览器后退到 #ledger（popstate + hashchange 同时触发只处理一次）
    act(() => {
      window.history.replaceState(null, '', '#ledger');
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() =>
      expect(within(nav).getByRole('button', { name: '卦录' })).toHaveAttribute(
        'aria-current',
        'page'
      )
    );
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('true');

    // 继续后退到底层 #cast，应用内历史耗尽
    act(() => {
      window.history.replaceState(null, '', '#cast');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(within(nav).getByRole('button', { name: '起卦' })).toHaveAttribute(
        'aria-current',
        'page'
      )
    );
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('false');

    // 外部 hash 恢复深链 #library/<n>
    act(() => {
      window.history.pushState(null, '', '#library/3');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.getByText(/第 3 卦 · 水雷屯/)).toBeInTheDocument());
    expect(window.location.hash).toBe('#library/3');
  });

  it('初始深链 #workbench/<id> 只 replaceState，不 push 中间 #workbench，且 canGoBack=false', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [7, 8, 7, 8, 9, 6],
      question: '深链刷新测试',
      datetime: '2025-06-01T09:00:00+08:00'
    });
    const deepHash = `#workbench/${encodeURIComponent(chart.chartId)}`;
    window.history.replaceState(null, '', deepHash);
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    const pushSpy = vi.spyOn(window.history, 'pushState');

    // 使用门禁态隔离路由测试，避免无关的 WorkbenchView 渲染；鉴权与详情解析仍会完整执行
    const host = createMemoryHost({
      initialCharts: [chart],
      initialAuth: {
        connected: true,
        serverUrl: 'https://deep-link.example.com',
        user: null,
        accessSession: null,
        policy: {
          registrationMode: 'open',
          allowUserInvite: true,
          userInviteQuota: 5,
          userInviteAutoApprove: true,
          requireEmailOnRegister: false,
          requireReasonOnApproval: false,
          requireLoginToAccess: true,
          allowAccessCode: false,
          accessCodeSessionHours: 24
        }
      }
    });
    let resolveDetail: ((value: unknown) => void) | null = null;
    const pendingDetail = new Promise<
      Awaited<ReturnType<typeof host.storage.getReadingDetail>>
    >((resolve) => {
      resolveDetail = (value) =>
        resolve(value as Awaited<ReturnType<typeof host.storage.getReadingDetail>>);
    });
    vi.spyOn(host.storage, 'getReadingDetail').mockImplementation((chartId) =>
      chartId === chart.chartId ? pendingDetail : Promise.resolve(null)
    );

    render(<YijingApp host={host} />);
    await screen.findByTestId('site-access-gate');

    // 详情尚未返回：不得 push 中间 #workbench
    expect(pushSpy).not.toHaveBeenCalled();

    await act(async () => {
      resolveDetail!({ chart });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.location.hash).toBe(deepHash);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(replaceSpy.mock.calls.length).toBeGreaterThan(0);
    expect(replaceSpy.mock.calls.every((call) => call[2] === deepHash)).toBe(true);
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('false');
  });

  it('初始深链详情不存在时无新增历史地回退 #workbench，之后导航仍可正常 push', async () => {
    window.history.replaceState(null, '', '#workbench/missing-chart-id');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    const pushSpy = vi.spyOn(window.history, 'pushState');

    render(<YijingApp host={createMemoryHost()} />);

    await waitFor(() => expect(window.location.hash).toBe('#workbench'));
    expect(pushSpy).not.toHaveBeenCalled();
    expect(
      replaceSpy.mock.calls.every(
        (call) => call[2] === '#workbench/missing-chart-id' || call[2] === '#workbench'
      )
    ).toBe(true);
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('false');

    // pending 已被清理，后续用户导航正常写入一条新历史
    fireEvent.click(within(getMobileNav()).getByRole('button', { name: '典籍' }));
    await waitFor(() => expect(window.location.hash).toBe('#library'));
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).toHaveBeenCalledWith(null, '', '#library');
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('true');
  });

  it('异步解析 #workbench/<id> 期间用户切换空间：旧详情晚到不得覆盖用户选择', async () => {
    const chart = divine({
      mode: 'liuyao',
      method: 'coins',
      lines: [6, 7, 8, 9, 7, 8],
      question: '异步竞态测试',
      datetime: '2025-06-02T09:00:00+08:00'
    });
    const host = createMemoryHost({ initialCharts: [chart] });
    let resolveDetail: ((value: unknown) => void) | null = null;
    const pendingDetail = new Promise<
      Awaited<ReturnType<typeof host.storage.getReadingDetail>>
    >((resolve) => {
      resolveDetail = (value) =>
        resolve(value as Awaited<ReturnType<typeof host.storage.getReadingDetail>>);
    });
    vi.spyOn(host.storage, 'getReadingDetail').mockImplementation((chartId) =>
      chartId === chart.chartId ? pendingDetail : Promise.resolve(null)
    );

    render(<YijingApp host={host} />);
    await waitFor(() => expect(window.location.hash).toBe('#cast'));
    const nav = getMobileNav();

    // 外部/回放导航到深链，详情解析挂起
    act(() => {
      window.history.pushState(null, '', `#workbench/${encodeURIComponent(chart.chartId)}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const pushSpy = vi.spyOn(window.history, 'pushState');

    // 详情尚未返回，用户点击「典籍」
    fireEvent.click(within(nav).getByRole('button', { name: '典籍' }));
    await waitFor(() => expect(window.location.hash).toBe('#library'));
    expect(within(nav).getByRole('button', { name: '典籍' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).toHaveBeenCalledWith(null, '', '#library');

    // 旧详情晚到：必须被 epoch 丢弃，不能把空间拉回 workbench 或追加历史
    await act(async () => {
      resolveDetail!({ chart });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(window.location.hash).toBe('#library');
    expect(within(nav).getByRole('button', { name: '典籍' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('backButton 在有应用内历史时调用 history.back，在无历史时最小化应用', async () => {
    const firstCap = createCapAppMock();
    const first = render(
      <MobileApp
        host={createMemoryHost()}
        native={true}
        statusBar={statusBarMock}
        capApp={firstCap.capApp}
      />
    );
    await waitFor(() => expect(firstCap.getBackCallback()).not.toBeNull());

    const nav = await screen.findByRole('navigation', { name: '移动端工作台导航' });
    fireEvent.click(within(nav).getByRole('button', { name: '典籍' }));
    await waitFor(() => expect(window.location.hash).toBe('#library'));
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('true');

    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    firstCap.getBackCallback()!({ canGoBack: false });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(firstCap.minimizeApp).not.toHaveBeenCalled();
    backSpy.mockRestore();

    first.unmount();
    expect(document.documentElement.dataset.yijingCanGoBack).toBeUndefined();
    resetLocation();

    // 无任何应用内历史场景：仍按原行为最小化
    const secondCap = createCapAppMock();
    const second = render(
      <MobileApp
        host={createMemoryHost()}
        native={true}
        statusBar={statusBarMock}
        capApp={secondCap.capApp}
      />
    );
    await waitFor(() => expect(secondCap.getBackCallback()).not.toBeNull());
    expect(document.documentElement.dataset.yijingCanGoBack).toBe('false');

    secondCap.getBackCallback()!({ canGoBack: false });
    expect(secondCap.minimizeApp).toHaveBeenCalledTimes(1);
    second.unmount();
  });

  it('backButton 优先向打开的 role=dialog 浮层派发 Escape，而非返回或最小化', async () => {
    const cap = createCapAppMock();
    const view = render(
      <MobileApp
        host={createMemoryHost()}
        native={true}
        statusBar={statusBarMock}
        capApp={cap.capApp}
      />
    );
    await waitFor(() => expect(cap.getBackCallback()).not.toBeNull());

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const onKeyDown = vi.fn((event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    });
    dialog.addEventListener('keydown', onKeyDown);
    document.body.appendChild(dialog);

    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    cap.getBackCallback()!({ canGoBack: false });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(backSpy).not.toHaveBeenCalled();
    expect(cap.minimizeApp).not.toHaveBeenCalled();

    dialog.remove();
    view.unmount();
  });

  it('backButton 优先关闭开启中的 listbox/menu 弹出层，再回退 dialog/历史/最小化', async () => {
    const cap = createCapAppMock();
    const view = render(
      <MobileApp
        host={createMemoryHost()}
        native={true}
        statusBar={statusBarMock}
        capApp={cap.capApp}
      />
    );
    await waitFor(() => expect(cap.getBackCallback()).not.toBeNull());

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const dialogKeyDown = vi.fn();
    dialog.addEventListener('keydown', dialogKeyDown);

    const listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    listbox.setAttribute('data-state', 'open');
    const listboxKeyDown = vi.fn((event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    });
    listbox.addEventListener('keydown', listboxKeyDown);

    document.body.append(dialog, listbox);

    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    cap.getBackCallback()!({ canGoBack: false });
    expect(listboxKeyDown).toHaveBeenCalledTimes(1);
    expect(dialogKeyDown).not.toHaveBeenCalled();
    expect(backSpy).not.toHaveBeenCalled();
    expect(cap.minimizeApp).not.toHaveBeenCalled();

    // 关闭弹出层后，下一次返回才轮到 dialog
    listbox.remove();
    cap.getBackCallback()!({ canGoBack: false });
    expect(dialogKeyDown).toHaveBeenCalledTimes(1);
    expect(backSpy).not.toHaveBeenCalled();

    dialog.remove();
    view.unmount();
  });

  it('SiteAccessGate 全屏门禁与登录弹窗支持滚动、安全区 padding 与 dvh 最大高度', async () => {
    const policy = {
      registrationMode: 'open' as const,
      allowUserInvite: true,
      userInviteQuota: 5,
      userInviteAutoApprove: true,
      requireEmailOnRegister: false,
      requireReasonOnApproval: false,
      requireLoginToAccess: true,
      allowAccessCode: true,
      accessCodeSessionHours: 24
    };

    const gated = render(
      <YijingApp
        host={createMemoryHost({
          initialAuth: {
            connected: true,
            serverUrl: 'https://gated.example.com',
            user: null,
            accessSession: null,
            policy
          }
        })}
      />
    );

    const fullGate = await screen.findByTestId('site-access-gate');
    expect(fullGate.className).toContain('overflow-y-auto');
    expect(fullGate.className).toContain('overscroll-contain');
    expect(fullGate.className).toContain('h-full');
    expect(fullGate.className).toContain('env(safe-area-inset-top)');
    expect(fullGate.className).toContain('env(safe-area-inset-bottom)');
    const fullCard = screen.getByTestId('site-access-card');
    expect(fullCard.className).toContain('my-auto');
    expect(fullCard.className).toContain('max-h-[calc(100dvh-4rem)]');
    expect(fullCard.className).toContain('overflow-y-auto');
    // 注册页签表单可访问到底部提交按钮
    const registerTab = screen.getByRole('tab', { name: '注册' });
    fireEvent.mouseDown(registerTab, { button: 0, ctrlKey: false });
    fireEvent.click(registerTab);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '提交注册' })).toBeInTheDocument()
    );
    gated.unmount();

    // 主动登录弹窗模式
    resetLocation();
    const openHost = createMemoryHost({
      initialAuth: {
        connected: true,
        serverUrl: 'https://open.example.com',
        user: null,
        accessSession: null,
        policy: { ...policy, requireLoginToAccess: false }
      }
    });
    render(<YijingApp host={openHost} />);
    const loginButton = await screen.findByRole('button', { name: '登录' });
    fireEvent.click(loginButton);

    const modalGate = await screen.findByTestId('site-access-gate');
    expect(modalGate.className).toContain('fixed inset-0');
    expect(modalGate.className).toContain('overflow-y-auto');
    expect(modalGate.className).toContain('overscroll-contain');
    expect(modalGate.className).toContain('env(safe-area-inset-bottom)');
    const modalCard = screen.getByTestId('site-access-card');
    expect(modalCard).toHaveAttribute('role', 'dialog');
    expect(modalCard.className).toContain('my-auto');
    expect(modalCard.className).toContain('max-h-[calc(100dvh-4rem)]');
    expect(modalCard.className).toContain('overflow-y-auto');

    // 打开中的 listbox 存在时，Escape 应优先给弹出层，不关闭整个门禁
    const openListbox = document.createElement('div');
    openListbox.setAttribute('role', 'listbox');
    openListbox.setAttribute('data-state', 'open');
    document.body.appendChild(openListbox);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId('site-access-gate')).toBeInTheDocument());
    openListbox.remove();

    // 已被其它监听器消费（defaultPrevented）的 Escape 不得重复关闭门禁
    const consumed = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true
    });
    consumed.preventDefault();
    document.dispatchEvent(consumed);
    await waitFor(() => expect(screen.getByTestId('site-access-gate')).toBeInTheDocument());

    // 无弹出层且事件未被消费时，Esc 可关闭登录弹窗（对应 Android 返回键优先关闭浮层）
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('site-access-gate')).not.toBeInTheDocument()
    );
  });
});
