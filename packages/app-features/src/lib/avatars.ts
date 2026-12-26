import { MAX_AVATAR_URL_BYTES, VALID_AVATAR_PRESETS } from '@yijing/contracts';

/** 8 款经典头像预设标识。 */
export type AvatarPresetId = (typeof VALID_AVATAR_PRESETS)[number];

/** 单个预设头像的语义外观配置（零硬编码色值，仅引用主题语义类）。 */
export interface AvatarPresetMeta {
  id: AvatarPresetId;
  value: `preset:${AvatarPresetId}`;
  label: string;
  glyph: string;
  surfaceClass: string;
  inkClass: string;
  borderClass: string;
}

/** 8 款古典意象内置头像预设。 */
export const AVATAR_PRESETS: readonly AvatarPresetMeta[] = [
  {
    id: 'taiji',
    value: 'preset:taiji',
    label: '太极',
    glyph: '☯',
    surfaceClass: 'bg-surface-elevated',
    inkClass: 'text-ink-primary',
    borderClass: 'border-border-strong'
  },
  {
    id: 'qian',
    value: 'preset:qian',
    label: '乾元',
    glyph: '☰',
    surfaceClass: 'bg-accent-primary-soft',
    inkClass: 'text-accent-primary',
    borderClass: 'border-accent-primary-border'
  },
  {
    id: 'kun',
    value: 'preset:kun',
    label: '坤厚',
    glyph: '☷',
    surfaceClass: 'bg-accent-ochre-soft',
    inkClass: 'text-accent-ochre',
    borderClass: 'border-accent-ochre-border'
  },
  {
    id: 'cinnabar',
    value: 'preset:cinnabar',
    label: '朱砂印',
    glyph: '易',
    surfaceClass: 'bg-accent-primary-solid',
    inkClass: 'text-accent-primary-fg',
    borderClass: 'border-accent-primary-border'
  },
  {
    id: 'indigo',
    value: 'preset:indigo',
    label: '黛青',
    glyph: '☵',
    surfaceClass: 'bg-accent-secondary-soft',
    inkClass: 'text-accent-secondary',
    borderClass: 'border-accent-secondary-border'
  },
  {
    id: 'jade',
    value: 'preset:jade',
    label: '松竹玉',
    glyph: '☴',
    surfaceClass: 'bg-accent-jade-soft',
    inkClass: 'text-accent-jade',
    borderClass: 'border-accent-jade-border'
  },
  {
    id: 'ochre',
    value: 'preset:ochre',
    label: '赭石',
    glyph: '☶',
    surfaceClass: 'bg-accent-ochre-soft',
    inkClass: 'text-accent-ochre',
    borderClass: 'border-accent-ochre-border'
  },
  {
    id: 'plum',
    value: 'preset:plum',
    label: '梅花',
    glyph: '☲',
    surfaceClass: 'bg-accent-secondary',
    inkClass: 'text-accent-secondary-fg',
    borderClass: 'border-accent-secondary-border'
  }
];

/**
 * 解析 `avatarUrl` 是否匹配内置预设，未命中时返回 null。
 *
 * @param avatarUrl 用户头像字段（`preset:<id>` 或 Base64 data URL）
 * @returns 匹配的预设元信息或 null
 */
export function resolveAvatarPreset(avatarUrl?: string | null): AvatarPresetMeta | null {
  if (!avatarUrl || !avatarUrl.startsWith('preset:')) return null;
  const id = avatarUrl.slice('preset:'.length);
  return AVATAR_PRESETS.find((item) => item.id === id) ?? null;
}

/**
 * 将用户上传的图片文件居中裁切并缩放至 160x160 PNG/JPEG Base64 Data URL，严格校验 <= 160KB 上限。
 *
 * @param file 浏览器选择的文件对象
 * @returns 符合 `AvatarUrlSchema` 的安全图片 Data URL
 */
export async function resizeAvatarFileToDataUrl(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('仅支持 PNG / JPEG / WebP 格式图片（禁止 SVG）');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取头像图片'));
      el.src = objectUrl;
    });

    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 Canvas 头像缩放');

    const minSide = Math.min(img.width, img.height);
    const sx = Math.floor((img.width - minSide) / 2);
    const sy = Math.floor((img.height - minSide) / 2);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    const webpUrl = canvas.toDataURL('image/webp', 0.85);
    const dataUrl = webpUrl.startsWith('data:image/webp;base64,')
      ? webpUrl
      : canvas.toDataURL('image/jpeg', 0.85);

    if (new TextEncoder().encode(dataUrl).length > MAX_AVATAR_URL_BYTES) {
      throw new Error('缩放后图片仍超出 160KB 限制，请换用更简洁的图片');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
