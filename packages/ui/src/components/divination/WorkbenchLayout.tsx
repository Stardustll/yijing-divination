import { BookOpen, Compass, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
  forceViewport?: 'desktop' | 'mobile';
  className?: string;
}

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';

/**
 * 易学现代化响应式工作台容器：
 * 桌面端渲染可拖拽 3 栏（卦盘 | 经传 | AI 解卦）或 2 栏（卦盘 | AI 解卦）分屏并支持单栏专注模式；
 * 窄屏（< 768px）自动切换为移动端标签页 + 底部导航栏（MobileBottomNav）。
 *
 * @param props 各栏内容、受控专注与移动端切换配置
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
  forceViewport,
  className
}: WorkbenchLayoutProps) {
  const [matchedMobile, setMatchedMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  });

  const [internalMobileTab, setInternalMobileTab] = useState<WorkbenchPaneId>(defaultMobileTab);

  useEffect(() => {
    if (forceViewport !== undefined) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    setMatchedMobile(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatchedMobile(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [forceViewport]);

  const isMobile = forceViewport ? forceViewport === 'mobile' : matchedMobile;
  const currentMobileTab = activeMobileTab ?? internalMobileTab;

  const setMobileTab = (next: WorkbenchPaneId) => {
    if (activeMobileTab === undefined) {
      setInternalMobileTab(next);
    }
    onMobileTabChange?.(next);
  };

  const panes = useMemo<SplitPaneItem[]>(() => {
    const list: SplitPaneItem[] = [
      {
        id: 'chart',
        title: chartTitle,
        content: chartPane,
        defaultSize: classicsPane ? 38 : 48,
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
      defaultSize: classicsPane ? 34 : 52,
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
    classicsTitle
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

  return (
    <div
      data-viewport={isMobile ? 'mobile' : 'desktop'}
      className={cn('flex h-full min-h-0 w-full flex-col bg-surface-canvas text-ink-primary', className)}
    >
      {header && <div className="shrink-0 border-b border-border-subtle bg-surface-rail">{header}</div>}

      {isMobile ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <Tabs
            value={currentMobileTab}
            onValueChange={(next) => setMobileTab(next as WorkbenchPaneId)}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="border-b border-border-subtle bg-surface-rail px-3 py-2">
              <TabsList className="w-full grid grid-flow-col auto-cols-fr">
                <TabsTrigger value="chart">{chartTitle}</TabsTrigger>
                {classicsPane && <TabsTrigger value="classics">{classicsTitle}</TabsTrigger>}
                <TabsTrigger value="ai">{aiTitle}</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="chart" className="mt-0 min-h-0 flex-1 overflow-auto p-3">
              {chartPane}
            </TabsContent>
            {classicsPane && (
              <TabsContent value="classics" className="mt-0 min-h-0 flex-1 overflow-auto p-3">
                {classicsPane}
              </TabsContent>
            )}
            <TabsContent value="ai" className="mt-0 min-h-0 flex-1 overflow-auto p-3">
              {aiPane}
            </TabsContent>
          </Tabs>

          <MobileBottomNav
            items={mobileNavItems}
            activeId={currentMobileTab}
            onSelect={handleMobileNavSelect}
          />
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
