import { getHexagramDetail, getMeta } from '@yijing/core';

/** 全文检索命中摘录。 */
export interface LibrarySearchMatch {
  /** 命中文本类型标签（卦名 / 卦辞 / 彖传 / 大象 / 白话古注 / 爻辞 / 小象）。 */
  kind: string;
  /** 精简命中摘录（如 `初九：潜龙，勿用。`）。 */
  snippet: string;
  /** 命中爻位（1-6），经传命中为 null。 */
  linePosition: number | null;
}

/** 单卦检索结果：卡片摘录（最多 2 条）与全部命中爻位（用于抽屉高亮）。 */
export interface LibrarySearchResult {
  /** 经传与爻辞类命中摘录（最多 2 条，含爻位前缀），不含卦名内部拼接串。 */
  snippets: LibrarySearchMatch[];
  /** 全部命中爻位（1-6，去重升序）。 */
  matchedLines: number[];
}

interface LibraryIndexEntry {
  number: number;
  haystack: string;
  matches: LibrarySearchMatch[];
}

let cachedIndex: LibraryIndexEntry[] | null = null;

/**
 * 惰性构建并缓存 64 卦全经传全文索引（卦名、拼音、序号、卦辞、彖传、大象、白话古注、全部 384 爻辞与小象）。
 * @returns 64 卦索引条目
 */
function getLibraryIndex(): LibraryIndexEntry[] {
  if (cachedIndex) return cachedIndex;
  cachedIndex = getMeta().hexagramsSummary.map((summary) => {
    const detail = getHexagramDetail(summary.number);
    const fields: Array<{ kind: string; text: string; linePosition: number | null }> = [
      { kind: '卦名', text: `${summary.number} ${detail.name} ${detail.fullName} ${detail.pinyin} ${detail.palace}`, linePosition: null },
      { kind: '卦辞', text: detail.guaci, linePosition: null },
      { kind: '彖传', text: detail.tuanzhuan, linePosition: null },
      { kind: '大象', text: detail.daxiang, linePosition: null },
      { kind: '白话古注', text: detail.guaciPlain, linePosition: null },
      ...detail.lines.flatMap((line) => [
        { kind: '爻辞', text: line.yaoci, linePosition: line.position },
        { kind: '小象', text: line.xiaoxiang, linePosition: line.position }
      ])
    ];
    return {
      number: summary.number,
      haystack: fields.map((f) => f.text).join('\n').toLowerCase(),
      matches: fields.map((f) => ({
        kind: f.kind,
        snippet: f.linePosition === null ? f.text : `${detail.lines[f.linePosition - 1]!.label}：${f.text}`,
        linePosition: f.linePosition
      }))
    };
  });
  return cachedIndex;
}

/**
 * 在 64 卦全经传范围内检索关键词，返回各卦命中摘录与全部命中爻位。
 * @param keyword 检索关键词（大小写不敏感）
 * @returns 卦序 → 命中结果（卡片摘录最多 2 条，matchedLines 为完整命中爻位）
 */
export function searchLibrary(keyword: string): Map<number, LibrarySearchResult> {
  const kw = keyword.trim().toLowerCase();
  const result = new Map<number, LibrarySearchResult>();
  if (!kw) return result;
  for (const entry of getLibraryIndex()) {
    if (!entry.haystack.includes(kw)) continue;
    const snippets: LibrarySearchMatch[] = [];
    const matchedLines = new Set<number>();
    for (const field of entry.matches) {
      if (!field.snippet.toLowerCase().includes(kw)) continue;
      if (field.linePosition !== null) matchedLines.add(field.linePosition);
      if (field.kind !== '卦名' && snippets.length < 2) snippets.push(field);
    }
    result.set(entry.number, {
      snippets,
      matchedLines: [...matchedLines].sort((a, b) => a - b)
    });
  }
  return result;
}

/**
 * 计算交卦（上下经卦互易）对应的文王卦序；纯卦（乾坤等）为其自身。
 * @param binary 6 位二进制串（index 0 = 初爻）
 * @returns 交卦文王卦序
 */
export function getJiaoHexNumber(binary: string): number {
  const jiaoBinary = binary.slice(3, 6) + binary.slice(0, 3);
  const summary = getMeta().hexagramsSummary.find((hex) => hex.binary === jiaoBinary);
  if (!summary) throw new Error(`未找到交卦卦象: ${jiaoBinary}`);
  return summary.number;
}
