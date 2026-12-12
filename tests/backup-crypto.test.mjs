import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptBackup, encryptBackup, isEncryptedBackup } from '../web/backup-crypto.js';

test('加密备份可还原，密文不含明文 Key，错误密码会失败', async () => {
  const payload = {
    readings: [{ chartId: 'chart-1', question: '测试占问' }],
    aiConfigs: [{ name: 'DeepSeek', apiKey: 'sk-plain-secret' }]
  };
  const envelope = await encryptBackup(payload, 'correct-password-1');

  assert.equal(isEncryptedBackup(envelope), true);
  assert.equal(envelope.format, 'yijing-backup-encrypted');
  assert.equal(JSON.stringify(envelope).includes('sk-plain-secret'), false, '加密信封不能包含明文 Key');
  assert.equal(JSON.stringify(envelope).includes('测试占问'), false, '加密信封不能包含明文内容');

  const restored = await decryptBackup(envelope, 'correct-password-1');
  assert.deepEqual(restored, payload);
  await assert.rejects(() => decryptBackup(envelope, 'wrong-password-1'), /密码错误|损坏/);
});

test('普通 JSON 不会被误判为加密备份', () => {
  assert.equal(isEncryptedBackup({ readings: [] }), false);
  assert.equal(isEncryptedBackup(null), false);
  assert.equal(isEncryptedBackup('yijing-backup-encrypted'), false);
});
