import {
  classifyQuestion,
  divine,
  getMeta,
  inspectQuestionClarity,
  type ChartResult,
  type DayBoundary,
  type DivinationMode,
  type DivineOptions
} from '@yijing/core';
import type {
  CastingMethod,
  CategoryId,
  CustomYongshen,
  IllnessDuration,
  SubjectRole
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CastingRitual,
  Input,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast,
  type CastingMode,
  type HexagramLineTuple,
  type YaoValue
} from '@yijing/ui';
import { AlertTriangle, Clock, Compass, Hash, Sparkles, Type } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { ILLNESS_DURATION_OPTIONS, SCHOOL_LABELS, SUBJECT_ROLE_OPTIONS } from '../lib/labels';

/** CastView 起卦页属性。 */
export interface CastViewProps {
  host: AppHostAdapter;
  onCastComplete: (chart: ChartResult) => void;
}

const META = getMeta();

function toLocalDatetimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 正统三派起卦视图：支持京房纳甲六爻、梅花易数、周易古筮严格隔离起卦，
 * 内置 18 类占问智能识别与一事一问清晰度提示、自占/代占、真太阳时与子时换日口径，
 * 起卦后通过本地 `@yijing/core` 排盘并持久化，直达排盘工作台。
 *
 * @param props 宿主适配器与起卦完成导航回调
 * @returns 起卦页面容器
 */
export function CastView({ host, onCastComplete }: CastViewProps) {
  const { toast } = useToast();
  const [school, setSchool] = useState<DivinationMode>('liuyao');
  const [question, setQuestion] = useState('');
  const [categoryOverride, setCategoryOverride] = useState<CategoryId | 'auto'>('auto');
  const [customCategoryName, setCustomCategoryName] = useState('');
  const [customPrimaryYongshen, setCustomPrimaryYongshen] = useState<CustomYongshen>('世爻');
  const [subjectRole, setSubjectRole] = useState<SubjectRole>('self');
  const [illnessDuration, setIllnessDuration] = useState<IllnessDuration>('acute');

  // 天文历法配置
  const [datetimeLocal, setDatetimeLocal] = useState<string>(() => toLocalDatetimeInputValue(new Date()));
  const [useTrueSolarTime, setUseTrueSolarTime] = useState(false);
  const [longitude, setLongitude] = useState('116.40');
  const [dayBoundary, setDayBoundary] = useState<DayBoundary>('zi_23');

  // 起卦方式状态
  const [ritualMode, setRitualMode] = useState<CastingMode>('coins');
  const [meihuaMethod, setMeihuaMethod] = useState<'time' | 'numbers' | 'text' | 'manual'>('time');
  const [meihuaNumbersText, setMeihuaNumbersText] = useState('3, 8');
  const [meihuaTextInput, setMeihuaTextInput] = useState('');
  const [externalOmen, setExternalOmen] = useState('');
  const [manualLines, setManualLines] = useState<(YaoValue | null)[]>([null, null, null, null, null, null]);
  const [submitting, setSubmitting] = useState(false);

  const classification = useMemo(() => classifyQuestion(question), [question]);
  const clarity = useMemo(() => inspectQuestionClarity(question), [question]);
  const effectiveCategoryId =
    categoryOverride === 'auto' ? (classification.categoryId as CategoryId) : categoryOverride;

  const handleSchoolChange = (next: DivinationMode) => {
    setSchool(next);
    if (next === 'zhouyi') setRitualMode('dayan');
    else if (next === 'liuyao') setRitualMode('coins');
  };

  const executeDivineAndSave = async (extra: Partial<DivineOptions>, method: CastingMethod) => {
    setSubmitting(true);
    try {
      const activeStrategy = await host.storage.getActiveStrategy();
      const parsedLon = Number(longitude);
      const dtIso = datetimeLocal ? new Date(datetimeLocal).toISOString() : new Date().toISOString();

      const chart = divine({
        mode: school,
        method,
        question: question.trim(),
        category: categoryOverride === 'auto' ? undefined : categoryOverride,
        customCategoryName: effectiveCategoryId === 'custom' ? customCategoryName.trim() : undefined,
        customPrimaryYongshen:
          school === 'liuyao' && effectiveCategoryId === 'custom' ? customPrimaryYongshen : undefined,
        subjectRole: school === 'liuyao' ? subjectRole : undefined,
        illnessDuration:
          school === 'liuyao' && effectiveCategoryId === 'health' ? illnessDuration : undefined,
        datetime: dtIso,
        useTrueSolarTime,
        longitude: useTrueSolarTime && Number.isFinite(parsedLon) ? parsedLon : undefined,
        dayBoundary,
        externalOmen: school === 'meihua' && externalOmen.trim() ? externalOmen.trim() : undefined,
        strategy: {
          id: activeStrategy.id,
          version: activeStrategy.version,
          name: activeStrategy.name,
          config: activeStrategy.config as unknown as Record<string, unknown>
        },
        ...extra
      });

      await host.storage.saveReading(chart);
      toast({
        title: `排盘完成 · ${chart.hexagrams.ben.fullName}`,
        description: `原盘编号 ${chart.chartId} 已存档并进入工作台`,
        tone: 'good'
      });
      onCastComplete(chart);
    } catch (err) {
      toast({
        title: '起卦失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRitualComplete = (lines: HexagramLineTuple, meta: { mode: CastingMode }) => {
    const method: CastingMethod = meta.mode === 'manual' ? 'manual' : meta.mode;
    void executeDivineAndSave({ lines: [...lines] }, method);
  };

  const handleMeihuaSubmit = () => {
    if (meihuaMethod === 'time') {
      void executeDivineAndSave({}, 'time');
      return;
    }
    if (meihuaMethod === 'numbers') {
      const nums = meihuaNumbersText
        .split(/[\s,，、;；]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 0);
      if (nums.length === 0 || nums.length > 3) {
        toast({ title: '请输入 1~3 个非负整数（如 3, 8 或 12, 24, 5）', tone: 'warn' });
        return;
      }
      void executeDivineAndSave({ numbers: nums }, 'numbers');
      return;
    }
    if (meihuaMethod === 'text') {
      if (!meihuaTextInput.trim()) {
        toast({ title: '请输入汉字文本后再起卦', tone: 'warn' });
        return;
      }
      void executeDivineAndSave({ text: meihuaTextInput.trim() }, 'text');
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">起卦排盘</h1>
          <p className="mt-1 text-xs text-ink-muted">
            严守京房六爻、梅花易数、周易古筮三派理法隔离，起卦即刻生成不可变原盘编号并落盘保存
          </p>
        </div>
        <Badge tone="accent">本地确定性天文排盘引擎</Badge>
      </header>

      {/* 1. 三派流派选择 */}
      <section aria-label="选择易学流派" className="grid gap-3 md:grid-cols-3">
        {META.modes.map((modeMeta) => {
          const active = school === modeMeta.id;
          return (
            <button
              key={modeMeta.id}
              type="button"
              data-school-option={modeMeta.id}
              aria-pressed={active}
              onClick={() => handleSchoolChange(modeMeta.id)}
              className={`flex flex-col gap-1.5 rounded-[var(--radius-panel)] border p-4 text-left transition-colors cursor-pointer ${
                active
                  ? 'border-accent-primary-border bg-accent-primary-soft shadow-subtle'
                  : 'border-border-subtle bg-surface-panel hover:border-border-strong hover:bg-surface-elevated'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-serif text-sm font-bold text-ink-primary">
                  {SCHOOL_LABELS[modeMeta.id]}
                </span>
                {active && <Badge tone="accent">当前流派</Badge>}
              </div>
              <p className="text-xs leading-relaxed text-ink-secondary">{modeMeta.description}</p>
              <div className="mt-auto flex flex-wrap gap-1 pt-1">
                {modeMeta.classics.slice(0, 3).map((book) => (
                  <Badge key={book} tone="neutral">
                    {book}
                  </Badge>
                ))}
              </div>
            </button>
          );
        })}
      </section>

      {/* 2. 占问与 18 类自动识别 + 清晰度提示 */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>诚意占问与分类取用</CardTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="info" data-testid="classified-category-badge">
                识别门类：{classification.categoryName}
              </Badge>
              <Badge tone={classification.confidence === 'high' ? 'good' : 'neutral'}>
                置信度：
                {classification.confidence === 'high'
                  ? '高'
                  : classification.confidence === 'medium'
                    ? '中'
                    : '通用'}
              </Badge>
            </div>
          </div>
          <CardDescription>
            古礼「一事一问、一事不二占」，清晰交代事体、主体与时间范围有助精准取用神
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cast-question" className="text-xs font-medium text-ink-secondary">
              占问事项
            </label>
            <Textarea
              id="cast-question"
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="例：本月申请调岗晋升能否顺利落地？或：与合作方签约新项目前景如何？"
            />
          </div>

          {question.trim().length > 0 && clarity.needsClarification && (
            <div
              role="status"
              data-testid="clarity-hint"
              className="flex items-start gap-2 rounded-[var(--radius-control)] border border-accent-ochre-border bg-accent-ochre-soft px-3 py-2 text-xs text-accent-ochre"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex flex-col gap-1">
                {clarity.reasons.map((reason, idx) => (
                  <span key={idx}>{reason}</span>
                ))}
              </div>
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cast-category" className="text-xs font-medium text-ink-secondary">
                占问门类（18 类）
              </label>
              <select
                id="cast-category"
                value={categoryOverride}
                onChange={(e) => setCategoryOverride(e.target.value as CategoryId | 'auto')}
                className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 text-sm text-ink-primary focus:border-accent-secondary focus:outline-none"
              >
                <option value="auto">自动识别（{classification.categoryName}）</option>
                {META.categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
                <option value="custom">其他 / 自定义门类</option>
              </select>
            </div>

            {school === 'liuyao' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="cast-subject-role" className="text-xs font-medium text-ink-secondary">
                  自占 / 代占主体
                </label>
                <select
                  id="cast-subject-role"
                  value={subjectRole}
                  onChange={(e) => setSubjectRole(e.target.value as SubjectRole)}
                  className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 text-sm text-ink-primary focus:border-accent-secondary focus:outline-none"
                >
                  {SUBJECT_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {school === 'liuyao' && effectiveCategoryId === 'health' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="cast-illness-duration" className="text-xs font-medium text-ink-secondary">
                  近病 / 久病辨析
                </label>
                <select
                  id="cast-illness-duration"
                  value={illnessDuration}
                  onChange={(e) => setIllnessDuration(e.target.value as IllnessDuration)}
                  className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 text-sm text-ink-primary focus:border-accent-secondary focus:outline-none"
                >
                  {ILLNESS_DURATION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {effectiveCategoryId === 'custom' && (
            <div className="grid gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="cast-custom-cat-name" className="text-xs font-medium text-ink-secondary">
                  自定义事项名称
                </label>
                <Input
                  id="cast-custom-cat-name"
                  value={customCategoryName}
                  onChange={(e) => setCustomCategoryName(e.target.value)}
                  placeholder="例：移居海外 / 开源项目推广"
                />
              </div>
              {school === 'liuyao' && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="cast-custom-yongshen" className="text-xs font-medium text-ink-secondary">
                    指定主用神
                  </label>
                  <select
                    id="cast-custom-yongshen"
                    value={customPrimaryYongshen}
                    onChange={(e) => setCustomPrimaryYongshen(e.target.value as CustomYongshen)}
                    className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-3 text-sm text-ink-primary"
                  >
                    {META.customYongshenOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* 历法、真太阳时与子时换日口径 */}
          <div className="grid gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3 md:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="cast-datetime" className="text-xs font-medium text-ink-secondary">
                起卦时刻（公历）
              </label>
              <Input
                id="cast-datetime"
                type="datetime-local"
                value={datetimeLocal}
                onChange={(e) => setDatetimeLocal(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-secondary">子时换日口径</span>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant={dayBoundary === 'zi_23' ? 'primary' : 'outline'}
                  onClick={() => setDayBoundary('zi_23')}
                  className="flex-1"
                >
                  23:00 换日
                </Button>
                <Button
                  size="sm"
                  variant={dayBoundary === 'midnight_00' ? 'primary' : 'outline'}
                  onClick={() => setDayBoundary('midnight_00')}
                  className="flex-1"
                >
                  00:00 换日
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-secondary">真太阳时经度修正</span>
                <Switch
                  checked={useTrueSolarTime}
                  onCheckedChange={setUseTrueSolarTime}
                  aria-label="启用真太阳时经度修正"
                />
              </div>
              <Input
                aria-label="当地经度"
                type="number"
                step="0.01"
                min="-180"
                max="180"
                disabled={!useTrueSolarTime}
                value={longitude}
                onChange={(e) => setLongitude(e.target.value)}
                placeholder="东经如 116.40"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 3. 流派专属起卦仪轨 */}
      {school === 'meihua' ? (
        <Card>
          <CardHeader>
            <CardTitle>梅花易数起卦法（先天象数）</CardTitle>
            <CardDescription>
              时间、报数、汉字笔画或手选六爻均可成卦，支持录入现场外应互参
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Tabs
              value={meihuaMethod}
              onValueChange={(v) => setMeihuaMethod(v as 'time' | 'numbers' | 'text' | 'manual')}
            >
              <TabsList className="w-full justify-start">
                <TabsTrigger value="time">
                  <Clock className="h-3.5 w-3.5" />
                  <span>时间起卦</span>
                </TabsTrigger>
                <TabsTrigger value="numbers">
                  <Hash className="h-3.5 w-3.5" />
                  <span>报数起卦</span>
                </TabsTrigger>
                <TabsTrigger value="text">
                  <Type className="h-3.5 w-3.5" />
                  <span>字占起卦</span>
                </TabsTrigger>
                <TabsTrigger value="manual">
                  <Compass className="h-3.5 w-3.5" />
                  <span>手动选爻</span>
                </TabsTrigger>
              </TabsList>

              <TabsContent value="time" className="flex flex-col gap-3">
                <p className="text-xs text-ink-secondary">
                  依农历年支数、月数、日数之和除以 8 得上卦，加时支数除以 8 得下卦，总和除以 6 取动爻。
                </p>
                <Button disabled={submitting} onClick={handleMeihuaSubmit} className="self-start">
                  <Sparkles className="h-4 w-4" />
                  <span>以当前时刻起梅花卦</span>
                </Button>
              </TabsContent>

              <TabsContent value="numbers" className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="meihua-numbers" className="text-xs font-medium text-ink-secondary">
                    输入 1~3 个自然数（逗号或空格分隔）
                  </label>
                  <Input
                    id="meihua-numbers"
                    value={meihuaNumbersText}
                    onChange={(e) => setMeihuaNumbersText(e.target.value)}
                    placeholder="如：3, 8 或 12, 24, 5"
                  />
                </div>
                <Button disabled={submitting} onClick={handleMeihuaSubmit} className="self-start">
                  <Sparkles className="h-4 w-4" />
                  <span>按报数排梅花盘</span>
                </Button>
              </TabsContent>

              <TabsContent value="text" className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="meihua-text" className="text-xs font-medium text-ink-secondary">
                    输入所触汉字（1~16 字，按规范康熙/常用笔画拆分上下卦）
                  </label>
                  <Input
                    id="meihua-text"
                    value={meihuaTextInput}
                    onChange={(e) => setMeihuaTextInput(e.target.value)}
                    placeholder="例：明月 / 顺遂 / 春风得意"
                  />
                </div>
                <Button disabled={submitting} onClick={handleMeihuaSubmit} className="self-start">
                  <Sparkles className="h-4 w-4" />
                  <span>按字占排梅花盘</span>
                </Button>
              </TabsContent>

              <TabsContent value="manual">
                <CastingRitual
                  mode="manual"
                  value={manualLines}
                  onChange={setManualLines}
                  onComplete={(lines) => void executeDivineAndSave({ lines: [...lines] }, 'manual')}
                />
              </TabsContent>
            </Tabs>

            <div className="flex flex-col gap-1.5 border-t border-border-subtle pt-3">
              <label htmlFor="meihua-omen" className="text-xs font-medium text-ink-secondary">
                现场外应记录（可选，无外应请留空）
              </label>
              <Input
                id="meihua-omen"
                value={externalOmen}
                onChange={(e) => setExternalOmen(e.target.value)}
                placeholder="例：窗外忽起清风，或桌旁茶杯微鸣"
              />
            </div>
          </CardContent>
        </Card>
      ) : (
        <CastingRitual
          mode={ritualMode}
          onModeChange={setRitualMode}
          value={manualLines}
          onChange={setManualLines}
          onComplete={handleRitualComplete}
        />
      )}
    </div>
  );
}
