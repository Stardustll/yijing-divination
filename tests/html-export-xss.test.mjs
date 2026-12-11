import test from 'node:test';
import assert from 'node:assert/strict';
import { divine, exportChartHtml } from '../src/core/divine.mjs';

test('HTML 导出：导入卦录中的字段必须转义并附带 CSP', () => {
  const chart = divine({
    mode: 'liuyao',
    method: 'manual',
    lines: [7, 8, 9, 7, 8, 7],
    question: '导出转义检查',
    category: 'career'
  });

  chart.hexagrams.ben.unicode = '<img src=x onerror=alert(1)>';
  chart.liuyao.lines[0].symbol = '<img src=x onerror=alert(2)>';
  chart.liuyao.lines[0].badges = [{ code: 'x', label: 'x', tone: 'x" onmouseover="alert(3)' }];

  const html = exportChartHtml(chart);
  assert.equal(html.includes('<img src=x onerror=alert'), false, '标签必须被转义');
  assert.equal(html.includes('onmouseover="alert'), false, '属性注入必须被转义');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '转义后应保留可见文本');
  assert.match(html, /http-equiv="Content-Security-Policy"/, '导出文档应带 CSP');
});
