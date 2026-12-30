import type {
  ChartResult,
  DayBoundary,
  DivinationMode,
  DivineOptions
} from '@yijing/core';
import { randomInt } from '@yijing/core/crypto';
import { getCastMeta } from '@yijing/core/meta';
import { classifyQuestion, inspectQuestionClarity } from '@yijing/core/question-classifier';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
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
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  Compass,
  Hash,
  HelpCircle,
  MapPin,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Type
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import {
  clearCastPreferences,
  DEFAULT_CAST_PREFERENCES,
  loadCastPreferences,
  saveCastPreferences
} from '../lib/castPreferences';
import { ILLNESS_DURATION_OPTIONS, SCHOOL_LABELS, SUBJECT_ROLE_OPTIONS } from '../lib/labels';

/** CastView 起卦页属性。 */
export interface CastViewProps {
  host: AppHostAdapter;
  onCastComplete: (chart: ChartResult) => void;
  presetLines?: { lines: HexagramLineTuple; label: string } | null;
  onClearPresetLines?: () => void;
}

const META = getCastMeta();
const EMPTY_LINES: (YaoValue | null)[] = [null, null, null, null, null, null];

const HEAVENLY_STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
const EARTHLY_BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;
const SIXTY_JIAZI: readonly string[] = Array.from(
  { length: 60 },
  (_, idx) => `${HEAVENLY_STEMS[idx % 10]}${EARTHLY_BRANCHES[idx % 12]}`
);

const SOLAR_TIME_CITIES: readonly { label: string; lon: string }[] = [
  { label: '北京', lon: '116.40' },
  { label: '上海', lon: '121.47' },
  { label: '广州', lon: '113.26' },
  { label: '深圳', lon: '114.06' },
  { label: '成都', lon: '104.07' },
  { label: '杭州', lon: '120.15' },
  { label: '南京', lon: '118.80' },
  { label: '武汉', lon: '114.30' },
  { label: '西安', lon: '108.94' },
  { label: '重庆', lon: '106.55' },
  { label: '天津', lon: '117.20' },
  { label: '苏州', lon: '120.58' },
  { label: '郑州', lon: '113.62' },
  { label: '长沙', lon: '112.94' },
  { label: '沈阳', lon: '123.43' },
  { label: '青岛', lon: '120.38' },
  { label: '宁波', lon: '121.55' },
  { label: '昆明', lon: '102.71' },
  { label: '合肥', lon: '117.23' },
  { label: '福州', lon: '119.30' },
  { label: '厦门', lon: '118.09' },
  { label: '济南', lon: '117.12' },
  { label: '哈尔滨', lon: '126.53' },
  { label: '长春', lon: '125.32' },
  { label: '石家庄', lon: '114.51' },
  { label: '太原', lon: '112.55' },
  { label: '南昌', lon: '115.86' },
  { label: '南宁', lon: '108.37' },
  { label: '贵阳', lon: '106.63' },
  { label: '兰州', lon: '103.83' },
  { label: '乌鲁木齐', lon: '87.62' },
  { label: '拉萨', lon: '91.11' },
  { label: '台北', lon: '121.56' },
  { label: '香港', lon: '114.17' },
  { label: '澳门', lon: '113.54' }
];

const MEIHUA_OMEN_CHIPS = ['东方来人', '红衣经过', '钟声鸣笛', '骤风起', '器物坠落', '鸟鸣飞过'] as const;

/**
 * 起卦仪轨默认随机源：基于 @yijing/core 同构 CSPRNG 返回 [0, 1) 均匀随机数。
 *
 * @returns [0, 1) 区间均匀随机数
 */
function ritualCryptoRandom(): number {
  return randomInt(0, 0x100000000) / 0x100000000;
}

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
export function CastView({ host, onCastComplete, presetLines, onClearPresetLines }: CastViewProps) {
  const { toast } = useToast();
  const [school, setSchool] = useState<DivinationMode>(() => loadCastPreferences().school);
  const [question, setQuestion] = useState('');
  const [categoryOverride, setCategoryOverride] = useState<CategoryId | 'auto'>('auto');
  const [customCategoryName, setCustomCategoryName] = useState('');
  const [customPrimaryYongshen, setCustomPrimaryYongshen] = useState<CustomYongshen>('世爻');
  const [subjectRole, setSubjectRole] = useState<SubjectRole>('self');
  const [illnessDuration, setIllnessDuration] = useState<IllnessDuration>('acute');

  // 天文历法配置
  const [timeMode, setTimeMode] = useState<'now' | 'custom' | 'ganzhi'>('now');
  const [datetimeLocal, setDatetimeLocal] = useState<string>(() => toLocalDatetimeInputValue(new Date()));
  const [ganzhiYear, setGanzhiYear] = useState('甲辰');
  const [ganzhiMonth, setGanzhiMonth] = useState('丙寅');
  const [ganzhiDay, setGanzhiDay] = useState('戊午');
  const [ganzhiHour, setGanzhiHour] = useState('庚申');
  const [useTrueSolarTime, setUseTrueSolarTime] = useState(() => loadCastPreferences().useTrueSolarTime);
  const [longitude, setLongitude] = useState(() => loadCastPreferences().longitude);
  const [locating, setLocating] = useState(false);
  const [dayBoundary, setDayBoundary] = useState<DayBoundary>(() => loadCastPreferences().dayBoundary);
  const [schoolGuideOpen, setSchoolGuideOpen] = useState(false);

  // 起卦方式状态
  const [ritualMode, setRitualMode] = useState<CastingMode>(() => loadCastPreferences().ritualMode);
  const [meihuaMethod, setMeihuaMethod] = useState<'time' | 'numbers' | 'text' | 'manual'>(() => loadCastPreferences().meihuaMethod);
  const [meihuaNumbersText, setMeihuaNumbersText] = useState('3, 8');
  const [meihuaTextInput, setMeihuaTextInput] = useState('');
  const [externalOmen, setExternalOmen] = useState('');
  const [manualLines, setManualLines] = useState<(YaoValue | null)[]>([...EMPTY_LINES]);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // 稳定起卦偏好变更时写入本地版本化存储（跳过挂载首次与一键复位该轮）。
  const prefsMountedRef = useRef(false);
  const skipPrefsWriteRef = useRef(false);
  useEffect(() => {
    if (!prefsMountedRef.current) {
      prefsMountedRef.current = true;
      return;
    }
    if (skipPrefsWriteRef.current) {
      skipPrefsWriteRef.current = false;
      return;
    }
    saveCastPreferences({ school, ritualMode, meihuaMethod, useTrueSolarTime, longitude, dayBoundary });
  }, [school, ritualMode, meihuaMethod, useTrueSolarTime, longitude, dayBoundary]);

  const handleResetPreferences = () => {
    const hasDiff =
      school !== DEFAULT_CAST_PREFERENCES.school ||
      ritualMode !== DEFAULT_CAST_PREFERENCES.ritualMode ||
      meihuaMethod !== DEFAULT_CAST_PREFERENCES.meihuaMethod ||
      useTrueSolarTime !== DEFAULT_CAST_PREFERENCES.useTrueSolarTime ||
      longitude !== DEFAULT_CAST_PREFERENCES.longitude ||
      dayBoundary !== DEFAULT_CAST_PREFERENCES.dayBoundary;
    // 仅当本轮会产生真实状态变化（持久化 effect 将触发）时才跳过该轮写回，避免标记滞留吞掉下一次保存。
    if (hasDiff) skipPrefsWriteRef.current = true;
    clearCastPreferences();
    setSchool(DEFAULT_CAST_PREFERENCES.school);
    setRitualMode(DEFAULT_CAST_PREFERENCES.ritualMode);
    setMeihuaMethod(DEFAULT_CAST_PREFERENCES.meihuaMethod);
    setUseTrueSolarTime(DEFAULT_CAST_PREFERENCES.useTrueSolarTime);
    setLongitude(DEFAULT_CAST_PREFERENCES.longitude);
    setDayBoundary(DEFAULT_CAST_PREFERENCES.dayBoundary);
    toast({ title: '已恢复默认起卦偏好', tone: 'neutral' });
  };

  useEffect(() => {
    if (!presetLines) return;
    // 一次性预填不改写长期起卦方式偏好：仅当 ritual/meihua 将真实变化时跳过本轮持久化写回。
    if (ritualMode !== 'manual' || meihuaMethod !== 'manual') skipPrefsWriteRef.current = true;
    setManualLines([...presetLines.lines]);
    setRitualMode('manual');
    setMeihuaMethod('manual');
    toast({
      title: `已载入「${presetLines.label}」六爻`,
      description: '可在手动选爻器中调整动爻或切换干支直排后排盘',
      tone: 'neutral'
    });
    onClearPresetLines?.();
  }, [onClearPresetLines, presetLines, toast, ritualMode, meihuaMethod]);

  const classification = useMemo(() => classifyQuestion(question), [question]);
  const clarity = useMemo(() => inspectQuestionClarity(question, school), [question, school]);
  const effectiveCategoryId =
    categoryOverride === 'auto' ? (classification.categoryId as CategoryId) : categoryOverride;

  const handleSchoolChange = (next: DivinationMode) => {
    if (next === school) return;
    setSchool(next);
    setManualLines([...EMPTY_LINES]);
    if (next === 'zhouyi') setRitualMode('dayan');
    else if (next === 'liuyao') setRitualMode('coins');
  };

  const handleRitualModeChange = (next: CastingMode) => {
    if (next === ritualMode) return;
    setRitualMode(next);
    setManualLines([...EMPTY_LINES]);
  };

  const executeDivineAndSave = async (extra: Partial<DivineOptions>, method: CastingMethod) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const { divine } = await import('@yijing/core/divine');
      const activeStrategy = await host.storage.getActiveStrategy();
      const parsedLon = Number(longitude);
      const now = new Date();
      let castMoment = now;
      let dtInput = now.toISOString();
      if (timeMode === 'custom' && datetimeLocal) {
        // 自定义 datetime-local 按该本地时刻对应的 Date 取偏移，避免跨夏令时日期差 1 小时。
        castMoment = new Date(datetimeLocal);
        dtInput = datetimeLocal;
      }
      const utcOffsetMinutes = -castMoment.getTimezoneOffset();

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
        datetime: dtInput,
        utcOffsetMinutes,
        useTrueSolarTime,
        longitude: useTrueSolarTime && Number.isFinite(parsedLon) ? parsedLon : undefined,
        dayBoundary,
        ganzhiOverride:
          timeMode === 'ganzhi'
            ? {
                yearGanZhi: ganzhiYear,
                monthGanZhi: ganzhiMonth,
                dayGanZhi: ganzhiDay,
                hourGanZhi: ganzhiHour
              }
            : undefined,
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
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRitualComplete = (lines: HexagramLineTuple) => {
    void executeDivineAndSave({ lines: [...lines] }, 'manual');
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

  const handleGeolocateLongitude = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      toast({ title: '当前环境不支持地理定位', tone: 'warn' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLongitude(pos.coords.longitude.toFixed(2));
        setLocating(false);
        toast({ title: `已填充当地经度 ${pos.coords.longitude.toFixed(2)}°`, tone: 'good' });
      },
      (err) => {
        setLocating(false);
        toast({
          title: '定位获取失败',
          description: err.message || '请检查定位权限或手动选择城市',
          tone: 'warn'
        });
      },
      { timeout: 8000 }
    );
  };

  return (
     <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:gap-5 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl font-bold tracking-wide text-ink-primary">起卦排盘</h1>
          <p className="mt-1 text-xs text-ink-muted">
            严守京房六爻、梅花易数、周易古筮三派理法隔离，起卦即刻生成不可变原盘编号并落盘保存
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={schoolGuideOpen}
            onClick={() => setSchoolGuideOpen((v) => !v)}
          >
            <HelpCircle className="h-3.5 w-3.5" />
            <span>如何选派？</span>
          </Button>
          <Badge tone="accent">本地确定性天文排盘引擎</Badge>
        </div>
      </header>

      {schoolGuideOpen && (
        <section
          aria-label="三派选派指引"
          className="grid grid-cols-1 gap-2 rounded-[var(--radius-panel)] border border-border-subtle bg-surface-elevated p-3 text-xs text-ink-secondary md:grid-cols-3"
        >
          <div>
            <span className="font-serif font-bold text-ink-primary">京房六爻：</span>
            具体人事求精断与应期（事业、求财、婚恋、考试等具体事项）。
          </div>
          <div>
            <span className="font-serif font-bold text-ink-primary">梅花易数：</span>
            心动起念即时观体用外应（突发念头、数字、时刻与现场见闻）。
          </div>
          <div>
            <span className="font-serif font-bold text-ink-primary">周易古筮：</span>
            宏观抉择与经传义理参悟（人生方向、大势判断与德行省察）。
          </div>
        </section>
      )}

      {/* 1. 三派流派选择：手机端三列紧凑分段卡片，md+ 保留完整描述与典籍徽章 */}
      <section aria-label="选择易学流派" data-testid="school-selector" className="grid grid-cols-3 gap-2 md:gap-3">
        {META.modes.map((modeMeta) => {
          const active = school === modeMeta.id;
          const SCHOOL_TAGLINES: Record<string, string> = {
            liuyao: '纳甲 · 世应',
            meihua: '体用 · 外应',
            zhouyi: '大衍 · 经传'
          };
          return (
            <button
              key={modeMeta.id}
              type="button"
              data-school-option={modeMeta.id}
              aria-pressed={active}
              onClick={() => handleSchoolChange(modeMeta.id)}
              className={`relative flex w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-panel)] border px-2 py-2 text-center transition-colors pointer-coarse:min-h-11 min-h-[54px] cursor-pointer md:min-h-0 md:items-stretch md:justify-start md:gap-1.5 md:p-4 md:text-left ${
                active
                  ? 'border-accent-primary-border bg-accent-primary-soft shadow-subtle ring-1 ring-accent-primary-border'
                  : 'border-border-subtle bg-surface-panel hover:border-border-strong hover:bg-surface-elevated'
              }`}
            >
              <div className="flex min-w-0 w-full items-center justify-center gap-1 md:justify-between md:gap-2">
                <span className={`min-w-0 font-serif font-bold leading-snug whitespace-nowrap text-xs sm:text-[13px] md:text-sm ${active ? 'text-accent-primary md:text-ink-primary' : 'text-ink-primary'}`}>
                  {SCHOOL_LABELS[modeMeta.id]}
                </span>
                {active && (
                  <Badge tone="accent" className="hidden shrink-0 md:inline-flex">
                    当前流派
                  </Badge>
                )}
              </div>
              <span className={`md:hidden text-[10px] leading-tight whitespace-nowrap ${active ? 'text-accent-primary' : 'text-ink-muted'}`}>
                {SCHOOL_TAGLINES[modeMeta.id]}
              </span>
              <p className="hidden text-xs leading-relaxed text-ink-secondary md:block">
                {modeMeta.description}
              </p>
              <div className="mt-auto hidden flex-wrap gap-1 pt-1 md:flex">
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
            {school === 'meihua'
              ? '古礼「一事一问、一事不二占」，清晰交代事体、主体与时间范围有助体用参断'
              : school === 'zhouyi'
                ? '古礼「一事一问、一事不二占」，清晰交代事体、主体与时间范围有助审察卦爻辞意'
                : '古礼「一事一问、一事不二占」，清晰交代事体、主体与时间范围有助精准取用神'}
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
            <div
              data-testid="cast-sample-prompts"
              className="flex flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <span className="shrink-0 text-[11px] text-ink-muted">示例：</span>
              {[
                '下个月换新工作发展如何？',
                '这笔合作投资近期能顺利回款吗？',
                '近来身体疲劳调理何时见好？',
                '下半年备考能否顺利上岸？'
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQuestion(sample)}
                  className="inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-border-subtle bg-surface-elevated px-2.5 py-0.5 text-[11px] text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary pointer-coarse:min-h-11 cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>

          {question.trim().length > 0 && clarity.needsClarification && (
            <div
              role="status"
              data-testid="clarity-hint"
              className="flex min-w-0 items-start gap-2 rounded-[var(--radius-control)] border border-accent-ochre-border bg-accent-ochre-soft px-3 py-2 text-xs text-accent-ochre"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col gap-1 break-words">
                {clarity.reasons.map((reason, idx) => (
                  <span key={idx}>{reason}</span>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="cast-advanced-toggle"
            aria-expanded={advancedOpen}
            aria-controls="cast-advanced-settings"
            onClick={() => setAdvancedOpen((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2.5 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary md:hidden pointer-coarse:min-h-11 cursor-pointer"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span>高级设置 · 分类与历法</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-ink-muted">
              <span>{advancedOpen ? '收起' : '展开'}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
              />
            </span>
          </button>

          <div
            id="cast-advanced-settings"
            data-testid="cast-advanced-settings"
            data-state={advancedOpen ? 'open' : 'closed'}
            className={`${advancedOpen ? 'flex' : 'hidden'} min-w-0 flex-col gap-4 md:flex`}
          >
          <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="cast-category" className="text-xs font-medium text-ink-secondary">
                占问门类（18 类）
              </label>
              <Select
                value={categoryOverride}
                onValueChange={(v) => setCategoryOverride(v as CategoryId | 'auto')}
              >
                <SelectTrigger id="cast-category" aria-label="占问门类（18 类）" className="h-9 w-full min-w-0 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">自动识别（{classification.categoryName}）</SelectItem>
                  {META.categories.map((cat) => (
                    <SelectItem key={cat.id} value={cat.id}>
                      {cat.name}
                    </SelectItem>
                  ))}
                  <SelectItem value="custom">其他 / 自定义门类</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {school === 'liuyao' && (
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="cast-subject-role" className="text-xs font-medium text-ink-secondary">
                  自占 / 代占主体
                </label>
                <Select
                  value={subjectRole}
                  onValueChange={(v) => setSubjectRole(v as SubjectRole)}
                >
                  <SelectTrigger id="cast-subject-role" aria-label="自占 / 代占主体" className="h-9 w-full min-w-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUBJECT_ROLE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {school === 'liuyao' && effectiveCategoryId === 'health' && (
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="cast-illness-duration" className="text-xs font-medium text-ink-secondary">
                  近病 / 久病辨析
                </label>
                <Select
                  value={illnessDuration}
                  onValueChange={(v) => setIllnessDuration(v as IllnessDuration)}
                >
                  <SelectTrigger id="cast-illness-duration" aria-label="近病 / 久病辨析" className="h-9 w-full min-w-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ILLNESS_DURATION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {effectiveCategoryId === 'custom' && (
            <div className="grid min-w-0 grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3 md:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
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
                  <Select
                    value={customPrimaryYongshen}
                    onValueChange={(v) => setCustomPrimaryYongshen(v as CustomYongshen)}
                  >
                    <SelectTrigger id="cast-custom-yongshen" aria-label="指定主用神" className="h-9 w-full min-w-0 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {META.customYongshenOptions.map((opt) => (
                        <SelectItem key={opt.id} value={opt.id}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          {/* 历法、真太阳时与子时换日口径 */}
          <div className="grid min-w-0 grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3 md:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="cast-datetime" className="text-xs font-medium text-ink-secondary">
                  起卦时刻（公历）
                </label>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setTimeMode('now')}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                      timeMode === 'now'
                        ? 'bg-accent-primary-soft text-accent-primary'
                        : 'text-ink-muted hover:text-ink-primary'
                    }`}
                  >
                    实时当前
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDatetimeLocal(toLocalDatetimeInputValue(new Date()));
                      setTimeMode('custom');
                    }}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                      timeMode === 'custom'
                        ? 'bg-accent-primary-soft text-accent-primary'
                        : 'text-ink-muted hover:text-ink-primary'
                    }`}
                  >
                    指定时刻
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimeMode('ganzhi')}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                      timeMode === 'ganzhi'
                        ? 'bg-accent-primary-soft text-accent-primary'
                        : 'text-ink-muted hover:text-ink-primary'
                    }`}
                  >
                    干支直排
                  </button>
                </div>
              </div>
              {timeMode === 'now' ? (
                <div className="flex h-9 items-center rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel px-3 text-xs text-ink-secondary">
                  提交时自动取当前系统时刻
                </div>
              ) : timeMode === 'custom' ? (
                <Input
                  id="cast-datetime"
                  type="datetime-local"
                  value={datetimeLocal}
                  onChange={(e) => setDatetimeLocal(e.target.value)}
                  className="min-w-0"
                />
              ) : (
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: 'gz-year', label: '年柱', value: ganzhiYear, onChange: setGanzhiYear },
                    { id: 'gz-month', label: '月柱', value: ganzhiMonth, onChange: setGanzhiMonth },
                    { id: 'gz-day', label: '日柱', value: ganzhiDay, onChange: setGanzhiDay },
                    { id: 'gz-hour', label: '时柱', value: ganzhiHour, onChange: setGanzhiHour }
                  ].map((pillar) => (
                    <Select key={pillar.id} value={pillar.value} onValueChange={pillar.onChange}>
                      <SelectTrigger aria-label={pillar.label} className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SIXTY_JIAZI.map((gz) => (
                          <SelectItem key={gz} value={gz}>
                            {gz}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ))}
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs font-medium text-ink-secondary">子时换日口径</span>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant={dayBoundary === 'zi_23' ? 'primary' : 'outline'}
                  onClick={() => setDayBoundary('zi_23')}
                  className="min-w-0 flex-1"
                >
                  23:00 换日
                </Button>
                <Button
                  size="sm"
                  variant={dayBoundary === 'midnight_00' ? 'primary' : 'outline'}
                  onClick={() => setDayBoundary('midnight_00')}
                  className="min-w-0 flex-1"
                >
                  00:00 换日
                </Button>
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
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
                className="min-w-0"
              />
              {useTrueSolarTime && (
                <div className="flex flex-col gap-1.5 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <Select
                      value={
                        SOLAR_TIME_CITIES.some((c) => c.lon === longitude) ? longitude : '__custom__'
                      }
                      onValueChange={(val) => {
                        if (val !== '__custom__') setLongitude(val);
                      }}
                    >
                      <SelectTrigger aria-label="选择城市经度" className="h-8 min-w-0 flex-1 text-xs">
                        <SelectValue placeholder="快捷选择城市" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__custom__">自定义经度</SelectItem>
                        {SOLAR_TIME_CITIES.map((city) => (
                          <SelectItem key={city.label} value={city.lon}>
                            {city.label}（{city.lon}°）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={locating}
                      onClick={handleGeolocateLongitude}
                      className="h-8 shrink-0 px-2 text-xs"
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      <span>{locating ? '定位中…' : '定位填充'}</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={handleResetPreferences}
              data-testid="cast-reset-preferences"
              className="h-8 px-2 text-xs text-ink-muted hover:text-ink-primary"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>恢复默认偏好</span>
            </Button>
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
              onValueChange={(v) => {
                const next = v as 'time' | 'numbers' | 'text' | 'manual';
                if (next === meihuaMethod) return;
                setMeihuaMethod(next);
                setManualLines([...EMPTY_LINES]);
              }}
            >
              <TabsList className="w-full justify-start overflow-x-auto">
                <TabsTrigger value="time" className="shrink-0 whitespace-nowrap">
                  <Clock className="h-3.5 w-3.5" />
                  <span>时间起卦</span>
                </TabsTrigger>
                <TabsTrigger value="numbers" className="shrink-0 whitespace-nowrap">
                  <Hash className="h-3.5 w-3.5" />
                  <span>报数起卦</span>
                </TabsTrigger>
                <TabsTrigger value="text" className="shrink-0 whitespace-nowrap">
                  <Type className="h-3.5 w-3.5" />
                  <span>字占起卦</span>
                </TabsTrigger>
                <TabsTrigger value="manual" className="shrink-0 whitespace-nowrap">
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
                    className="min-w-0"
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
                    输入所触汉字（1~16 字，按汉字笔画数拆分上下卦）
                  </label>
                  <Input
                    id="meihua-text"
                    className="min-w-0"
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
                  className="min-w-0 [&_[role=tablist]]:flex-nowrap [&_[role=tablist]]:overflow-x-auto [&_[role=tab]]:shrink-0 [&_[data-manual-line]]:min-w-0 [&_[data-manual-line]_button]:min-h-9"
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
                className="min-w-0"
                value={externalOmen}
                onChange={(e) => setExternalOmen(e.target.value)}
                placeholder="例：窗外忽起清风，或桌旁茶杯微鸣"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {MEIHUA_OMEN_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() =>
                      setExternalOmen((prev) => (prev.trim() ? `${prev.trim()}，${chip}` : chip))
                    }
                    className="rounded-full border border-border-subtle bg-surface-elevated px-2.5 py-0.5 text-[11px] text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary cursor-pointer"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      ) : (
        <CastingRitual
          key={`${school}-${ritualMode}`}
          mode={ritualMode}
          random={ritualCryptoRandom}
          className="min-w-0 [&_[role=tablist]]:flex-nowrap [&_[role=tablist]]:overflow-x-auto [&_[role=tab]]:shrink-0 [&_[data-manual-line]]:min-w-0 [&_[data-manual-line]_button]:min-h-9"
          onModeChange={handleRitualModeChange}
          value={manualLines}
          onChange={setManualLines}
          onComplete={handleRitualComplete}
        />
      )}
    </div>
  );
}
