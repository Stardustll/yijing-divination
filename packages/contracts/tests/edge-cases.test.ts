import { describe, expect, it } from 'vitest';
import { isSafeEndpointUrl } from '../src/common.js';
import { CreateReadingRequestSchema, GanzhiOverrideSchema } from '../src/readings.js';

describe('@yijing/contracts edge-case hardening regressions', () => {
  it('端点 URL 校验阻断 IPv4-mapped IPv6 / 公网 IPv6 明文 HTTP / 尾点元数据主机绕过', () => {
    expect(isSafeEndpointUrl('https://sync.example.com', true)).toBe(true);
    expect(isSafeEndpointUrl('http://localhost:3000', true)).toBe(true);
    expect(isSafeEndpointUrl('http://127.0.0.1:8787', true)).toBe(true);
    expect(isSafeEndpointUrl('http://192.168.1.10:8080', true)).toBe(true);
    expect(isSafeEndpointUrl('http://[::1]:3000', true)).toBe(true);
    expect(isSafeEndpointUrl('http://[fd00::1]:8080', true)).toBe(true);
    expect(isSafeEndpointUrl('http://[fe80::1]:8080', true)).toBe(true);

    expect(isSafeEndpointUrl('http://sync.example.com', true)).toBe(false);
    expect(isSafeEndpointUrl('http://8.8.8.8:8080', true)).toBe(false);
    expect(isSafeEndpointUrl('http://169.254.169.254/latest', true)).toBe(false);
    expect(isSafeEndpointUrl('https://metadata.google.internal/latest', true)).toBe(false);
    expect(isSafeEndpointUrl('https://metadata.google.internal./latest', true)).toBe(false);
    expect(isSafeEndpointUrl('https://[::ffff:169.254.169.254]/latest', true)).toBe(false);
    expect(isSafeEndpointUrl('https://[::ffff:a9fe:a9fe]/latest', true)).toBe(false);
    expect(isSafeEndpointUrl('http://[2001:db8::1]/path', true)).toBe(false);
    expect(isSafeEndpointUrl('https://user:pass@sync.example.com', true)).toBe(false);

    // 0.0.0.0/8, NAT64, 6to4, and IPv4-compatible IPv6 metadata/private forms
    expect(isSafeEndpointUrl('http://0.0.0.0:8080', true)).toBe(false);
    expect(isSafeEndpointUrl('https://0.1.2.3/api', false)).toBe(false);
    expect(isSafeEndpointUrl('http://[::ffff:0.0.0.0]/api', true)).toBe(false);
    expect(isSafeEndpointUrl('https://[64:ff9b::169.254.169.254]/latest', false)).toBe(false);
    expect(isSafeEndpointUrl('http://[64:ff9b::7f00:1]:8080', true)).toBe(false);
    expect(isSafeEndpointUrl('http://[64:ff9b::10.0.0.1]/api', false)).toBe(false);
    expect(isSafeEndpointUrl('https://[2002:a9fe:a9fe::1]/latest', false)).toBe(false);
    expect(isSafeEndpointUrl('http://[2002:7f00:1::1]:8080', true)).toBe(false);
    expect(isSafeEndpointUrl('http://[2002:c0a8:101::1]/api', false)).toBe(false);
    expect(isSafeEndpointUrl('https://[::a9fe:a9fe]/latest', false)).toBe(false);
    expect(isSafeEndpointUrl('http://[::7f00:1]:8080', true)).toBe(false);
  });

  it('报数契约与 core 一致：只接受 1~3 个正整数', () => {
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers', numbers: [1] }).success).toBe(true);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers', numbers: [1, 2, 3] }).success).toBe(true);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers', numbers: [0, 12] }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers', numbers: [-1] }).success).toBe(false);
    expect(CreateReadingRequestSchema.safeParse({ mode: 'meihua', method: 'numbers', numbers: [1, 2, 3, 4] }).success).toBe(false);
  });

  it('干支覆盖契约拒绝非法天干地支字符', () => {
    expect(GanzhiOverrideSchema.safeParse({ yearGanZhi: '甲辰', dayGanZhi: '戊午' }).success).toBe(true);
    expect(GanzhiOverrideSchema.safeParse({ yearGanZhi: 'X辰' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: 'X' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ hourGanZhi: '甲猫' }).success).toBe(false);
    expect(GanzhiOverrideSchema.safeParse({ monthBranch: '申' }).success).toBe(true);
  });
});
