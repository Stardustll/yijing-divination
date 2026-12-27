import { RotateCcw } from 'lucide-react';
import { cn } from '../../lib/cn';

/** RangeSlider 语义化滑块属性。 */
export interface RangeSliderProps {
  /** 无障碍标签与展示标题（直接绑定到 `<input type="range" aria-label={label}>`）。 */
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (nextValue: number) => void;
  /** 右侧当前值格式化文本；默认保留两位小数并附带安全范围。 */
  formatValue?: (val: number) => string;
  /** 可选默认值；当当前值偏离默认值时自动显示一键复位按钮。 */
  defaultValue?: number;
  disabled?: boolean;
  className?: string;
}

/**
 * 适配四套语义主题的范围滑块组件：数值采用 `tabular-nums` 等宽排版，
 * 内置可选默认值一键复位钮，并保持标准 `<input type="range">` 键盘与无障碍交互。
 *
 * @param props 滑块取值、边界、默认复位值与变更回调
 * @returns 语义化滑块控件
 */
export function RangeSlider({
  label,
  value,
  min,
  max,
  step = 0.05,
  onChange,
  formatValue,
  defaultValue,
  disabled = false,
  className
}: RangeSliderProps) {
  const showReset = defaultValue !== undefined && Math.abs(value - defaultValue) > 1e-6;
  const display = formatValue
    ? formatValue(value)
    : `${value.toFixed(2)}（${min.toFixed(1)} ~ ${max.toFixed(1)}）`;

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-ink-secondary">{label}</span>
        <div className="flex items-center gap-1.5">
          <span className="font-mono tabular-nums text-[11px] text-ink-muted">{display}</span>
          {showReset && !disabled && (
            <button
              type="button"
              aria-label={`复位${label}`}
              title={`复位为默认值 ${defaultValue}`}
              onClick={() => onChange(defaultValue)}
              className="relative inline-flex h-4 w-4 touch-manipulation items-center justify-center rounded text-ink-muted transition-[color,background-color,transform] hover:bg-surface-hover hover:text-ink-primary active:scale-90 cursor-pointer before:absolute before:-inset-3 before:content-[''] pointer-coarse:before:-inset-4"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="yijing-range w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}
