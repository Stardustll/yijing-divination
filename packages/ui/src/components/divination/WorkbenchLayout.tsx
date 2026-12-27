import { BookOpen, Compass, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { ResizableSplitPane, type SplitPaneItem } from '../primitives/ResizableSplitPane';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../primitives/Tabs';
import { MobileBottomNav, type MobileNavItem } from './MobileBottomNav';
import type { WorkbenchPaneId } from './types';

/** WorkbenchLayout 工作台容器属性。 */
export interface WorkbenchLayoutProps {
  chartPane: ReactNode;
  classicsPane?: ReactNode;
  aiPane: ReactNode;
  chartTitle?: string;
  classicsTitle?: string;
  aiTitle?: string;
  chartActions?: ReactNode;
  classicsActions?: ReactNode;
  aiActions?: ReactNode;
  header?: ReactNode;
  focusedPaneId?: string | null;
  onFocusChange?: (paneId: string | null) => void;
  activeMobileTab?: WorkbenchPaneId;
  defaultMobileTab?: WorkbenchPaneId;
  onMobileTabChange?: (paneId: WorkbenchPaneId) => void;
  extraMobileNavItems?: MobileNavItem[];
  onExtraMobileNavSelect?: (id: string) => void;
  showMobileBottomNav?: boolean;
  /** 显式覆盖响应式档位（desktop=3栏 / compact=2栏合并右栏 / mobile=单栏标签页）。 */
  forceViewport?: 'desktop' | 'compact' | 'mobile';
  className?: string;
}

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';
const COMPACT_MIN_WIDTH = 680;
const DESKTOP_MIN_WIDTH = 1040;

/**
 * 易学现代化响应式工作台容器（基于容器实际宽度三档自适应）：
 * - 宽屏（>= 1040px）：3 栏可拖拽分屏（卦盘 | 经传 | AI 解卦）；
 * - 中等/小桌面（680px ~ 1039px）：2 栏可拖拽分屏（左卦盘 | 右侧「AI 解卦 / 经传典籍」切换），避免三栏挤压变形；
 * - 窄屏/手机（< 680px 或视口 < 768px）：顶部标签页单栏切换，并支持按需显式开启底部导航栏（默认关闭避免双底栏）。
 *
 * @param props 各栏内容、受控专注与响应式档位配置
 * @returns 响应式工作台根容器
 */
export function WorkbenchLayout({
  chartPane,
  classicsPane,
  aiPane,
  chartTitle = '卦盘',
  classicsTitle = '经传典籍',
  aiTitle = 'AI 解卦',
  chartActions,
  classicsActions,
  aiActions,
  header,
  focusedPaneId,
  onFocusChange,
  activeMobileTab,
  defaultMobileTab = 'chart',
  onMobileTabChange,
  extraMobileNavItems = [],
  onExtraMobileNavSelect,
  showMobileBottomNav = false,
  forceViewport,
  className
}: WorkbenchLayoutProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [matchedMobile, setMatchedMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  });

  const [internalMobileTab, setInternalMobileTab] = useState<WorkbenchPaneId>(defaultMobileTab);
  const [compactRightTab, setCompactRightTab] = useState<'ai' | 'classics'>('ai');

  useEffect(() => {
    if (forceViewport !== undefined) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    setMatchedMobile(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatchedMobile(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [forceViewport]);

  useEffect(() => {
    if (forceViewport !== undefined) return;
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? 0;
      if (width > 0) setContainerWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [forceViewport]);

  const viewportTier: 'desktop' | 'compact' | 'mobile' = forceViewport
    ? forceViewport
    : matchedMobile
      ? 'mobile'
      : containerWidth > 0
        ? containerWidth < COMPACT_MIN_WIDTH
          ? 'mobile'
          : containerWidth < DESKTOP_MIN_WIDTH && classicsPane
            ? 'compact'
            : 'desktop'
        : 'desktop';

  const currentMobileTab = activeMobileTab ?? internalMobileTab;

  const setMobileTab = (next: WorkbenchPaneId) => {
    if (activeMobileTab === undefined) {
      setInternalMobileTab(next);
    }
    onMobileTabChange?.(next);
  };

  const panes = useMemo<SplitPaneItem[]>(() => {
    if (viewportTier === 'compact' && classicsPane) {
      return [
        {
          id: 'chart',
          title: chartTitle,
          content: chartPane,
          defaultSize: 54,
          minSize: 36,
          headerActions: chartActions
        },
        {
          id: 'side',
          title: compactRightTab === 'ai' ? aiTitle : classicsTitle,
          content: (
            <div className="flex h-full min-h-0 flex-col gap-3">
              <div className="shrink-0">
                <Tabs
                  value={compactRightTab}
                  onValueChange={(next) => setCompactRightTab(next as 'ai' | 'classics')}
                >
                  <TabsList className="grid w-full grid-cols-2">
                    <TabsTrigger value="ai">{aiTitle}</TabsTrigger>
                    <TabsTrigger value="classics">{classicsTitle}</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <div className="min-h-0 flex-1 overflow-auto pr-0.5">
                {compactRightTab === 'ai' ? aiPane : classicsPane}
              </div>
            </div>
          ),
          defaultSize: 46,
          minSize: 32,
          headerActions: compactRightTab === 'ai' ? aiActions : classicsActions
        }
      ];
    }

    const list: SplitPaneItem[] = [
      {
        id: 'chart',
        title: chartTitle,
        content: chartPane,
        defaultSize: classicsPane ? 40 : 48,
        minSize: 24,
        headerActions: chartActions
      }
    ];
    if (classicsPane) {
      list.push({
        id: 'classics',
        title: classicsTitle,
        content: classicsPane,
        defaultSize: 28,
        minSize: 20,
        headerActions: classicsActions
      });
    }
    list.push({
      id: 'ai',
      title: aiTitle,
      content: aiPane,
      defaultSize: classicsPane ? 32 : 52,
      minSize: 24,
      headerActions: aiActions
    });
    return list;
  }, [
    aiActions,
    aiPane,
    aiTitle,
    chartActions,
    chartPane,
    chartTitle,
    classicsActions,
    classicsPane,
    classicsTitle,
    compactRightTab,
    viewportTier
  ]);

  const mobileNavItems = useMemo<MobileNavItem[]>(() => {
    const base: MobileNavItem[] = [
      { id: 'chart', label: chartTitle, icon: <Compass className="h-4 w-4" /> }
    ];
    if (classicsPane) {
      base.push({ id: 'classics', label: classicsTitle, icon: <BookOpen className="h-4 w-4" /> });
    }
    base.push({ id: 'ai', label: aiTitle, icon: <Sparkles className="h-4 w-4" /> });
    return [...base, ...extraMobileNavItems];
  }, [aiTitle, chartTitle, classicsPane, classicsTitle, extraMobileNavItems]);

  const handleMobileNavSelect = (id: string) => {
    if (id === 'chart' || id === 'classics' || id === 'ai') {
      setMobileTab(id);
    } else {
      onExtraMobileNavSelect?.(id);
    }
  };

  const layoutTier =
    viewportTier === 'mobile'
      ? '1-pane'
      : viewportTier === 'compact' || !classicsPane
        ? '2-pane'
        : '3-pane';

  return (
    <div
      ref={rootRef}
      data-viewport={viewportTier}
      data-layout-tier={layoutTier}
      className={cn('flex h-full min-h-0 w-full flex-col bg-surface-canvas text-ink-primary', className)}
    >
      {header && (
        <div
          className={cn(
            'shrink-0',
            viewportTier === 'mobile'
              ? 'bg-surface-canvas'
              : 'border-b border-border-subtle bg-surface-rail'
          )}
        >
          {header}
        </div>
      )}

      {viewportTier === 'mobile' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <Tabs
            value={currentMobileTab}
            onValueChange={(next) => setMobileTab(next as WorkbenchPaneId)}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="px-2 pb-2">
              <TabsList className="w-full grid grid-flow-col auto-cols-fr p-1">
                <TabsTrigger value="chart">{chartTitle}</TabsTrigger>
                {classicsPane && <TabsTrigger value="classics">{classicsTitle}</TabsTrigger>}
                <TabsTrigger value="ai">{aiTitle}</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="chart" className="mt-0 min-h-0 flex-1 overflow-auto p-2">
              {chartPane}
            </TabsContent>
            {classicsPane && (
              <TabsContent value="classics" className="mt-0 min-h-0 flex-1 overflow-auto p-2">
                {classicsPane}
              </TabsContent>
            )}
            <TabsContent value="ai" className="mt-0 min-h-0 flex-1 overflow-auto p-2">
              {aiPane}
            </TabsContent>
          </Tabs>

          {showMobileBottomNav && (
            <MobileBottomNav
              items={mobileNavItems}
              activeId={currentMobileTab}
              onSelect={handleMobileNavSelect}
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 p-3">
          <ResizableSplitPane
            panes={panes}
            focusedPaneId={focusedPaneId}
            onFocusChange={onFocusChange}
          />
        </div>
      )}
    </div>
  );
}
