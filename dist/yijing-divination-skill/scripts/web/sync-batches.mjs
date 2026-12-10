/**
 * 按最终 JSON 的 UTF-8 字节数分批。先传策略、卦录，再传依赖它们的验卦和对话；
 * 每批保持协议 v2，只有最后一次成功才允许调用端提交游标。
 * @param {object} envelope 含 items 的同步请求
 * @param {number} limit 单个请求体字节上限
 * @returns {string[]} 已序列化的同步请求
 */
export function encodeSyncBatches(envelope, limit = 2 * 1024 * 1024) {
  const encoder = new TextEncoder();
  const types = ['strategies', 'readings', 'verifications', 'interpretations', 'aiConfigs'];
  const empty = Object.fromEntries(types.map(type => [type, []]));
  const overhead = encoder.encode(JSON.stringify({ ...envelope, items: empty })).length;
  const batches = [];
  let items = structuredClone(empty), size = overhead;
  for (const type of types) {
    for (const record of envelope.items[type] || []) {
      const bytes = encoder.encode(JSON.stringify(record)).length;
      if (overhead + bytes > limit) throw Object.assign(new Error('单条同步记录超过请求上限，未提交同步进度'), { status: 413 });
      if (size + bytes + Number(items[type].length > 0) > limit) {
        batches.push(JSON.stringify({ ...envelope, items }));
        items = structuredClone(empty);
        size = overhead;
      }
      size += bytes + Number(items[type].length > 0);
      items[type].push(record);
    }
  }
  batches.push(JSON.stringify({ ...envelope, items }));
  return batches;
}
