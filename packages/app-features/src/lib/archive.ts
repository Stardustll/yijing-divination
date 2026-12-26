import {
  YijingArchivePlainV2Schema,
  detectArchiveEnvelopeKind,
  type ArchiveScope,
  type SyncChangeSet,
  type YijingArchivePlainV2
} from '@yijing/contracts';

/**
 * 构建符合 `@yijing/contracts` 规范的明文 `.yijing` v2 便携档案。
 *
 * @param data 待导出的多实体数据集
 * @param options 导出范围、版本号与是否包含个人 AI Key
 * @returns 标准化的 `YijingArchivePlainV2` 档案对象
 */
export function buildPlainYijingArchiveV2(
  data: SyncChangeSet,
  options: { scope?: ArchiveScope; includeAiKeys?: boolean; appVersion?: string } = {}
): YijingArchivePlainV2 {
  const scope = options.scope ?? 'full';
  const includeAiKeys = Boolean(options.includeAiKeys);
  const filtered: SyncChangeSet = {
    readings: scope === 'strategies' ? [] : data.readings,
    verifications: scope === 'strategies' ? [] : data.verifications,
    interpretations: scope === 'strategies' ? [] : data.interpretations,
    strategies: scope === 'readings' ? [] : data.strategies,
    aiConfigs:
      scope === 'full' || scope === 'account'
        ? data.aiConfigs.map((cfg) => (includeAiKeys ? cfg : { ...cfg, apiKey: undefined }))
        : []
  };

  return YijingArchivePlainV2Schema.parse({
    format: 'yijing-archive',
    schemaVersion: 2,
    encrypted: false,
    scope,
    includeAiKeys,
    exportedAt: new Date().toISOString(),
    appVersion: options.appVersion ?? '2.0.0',
    data: filtered
  });
}

/**
 * 解析 `.yijing` v2 明文档案或 v1.4.3 明文导出包，返回统一的 `SyncChangeSet`。
 *
 * @param raw 经 JSON.parse 解析的档案对象
 * @returns 识别类型与抽取出的变更集
 */
export function parsePlainArchiveInput(raw: unknown): {
  kind: ReturnType<typeof detectArchiveEnvelopeKind>;
  data: SyncChangeSet;
} {
  const kind = detectArchiveEnvelopeKind(raw);
  if (kind === 'v2-plain') {
    const parsed = YijingArchivePlainV2Schema.parse(raw);
    return { kind, data: parsed.data };
  }
  if (kind === 'v2-encrypted' || kind === 'legacy-v1-encrypted') {
    throw new Error('该档案已加密，请接入 WebCrypto 解密口令或在完整同步引擎中导入');
  }
  if (kind === 'legacy-v1-plain') {
    const obj = raw as Record<string, unknown>;
    return {
      kind,
      data: {
        readings: Array.isArray(obj.readings) ? (obj.readings as SyncChangeSet['readings']) : [],
        verifications: Array.isArray(obj.verifications)
          ? (obj.verifications as SyncChangeSet['verifications'])
          : [],
        interpretations: Array.isArray(obj.interpretations)
          ? (obj.interpretations as SyncChangeSet['interpretations'])
          : [],
        strategies: Array.isArray(obj.strategies)
          ? (obj.strategies as SyncChangeSet['strategies'])
          : [],
        aiConfigs: Array.isArray(obj.aiConfigs) ? (obj.aiConfigs as SyncChangeSet['aiConfigs']) : []
      }
    };
  }
  throw new Error('无法识别的档案格式，请选择合法的 .yijing 或旧版 .json 备份文件');
}

/**
 * 在浏览器端触发文本文件下载（支持 `.yijing` 档案与古典卷宗 `.html`）。
 *
 * @param filename 下载文件名
 * @param content 文本内容
 * @param mimeType MIME 类型
 */
export function triggerBrowserDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const revoke = typeof URL.revokeObjectURL === 'function' ? URL.revokeObjectURL.bind(URL) : null;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (revoke) {
    setTimeout(() => revoke(url), 1000);
  }
}
