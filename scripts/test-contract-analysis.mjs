import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mammoth = require('mammoth');
const { validateResult, buildDocument } = require('../server/contract-analysis.js');

test('revised Word document contains the full amended text', async () => {
  const original = 'ДОГОВОР ПОСТАВКИ\nЦена товара 1000 рублей.\n'.repeat(8);
  const revised = 'ДОГОВОР ПОСТАВКИ\nЦена товара 1000 рублей.\nУточнить срок поставки.\n'.repeat(8);
  const result = validateResult({
    findings: [{ problem: 'Не указан срок поставки', proposal: 'Добавить срок и ответственность за просрочку' }],
    revised_contract: revised,
  }, original);
  const buffer = await buildDocument(result.revised);
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  const text = (await mammoth.extractRawText({ buffer })).value;
  assert.match(text, /Цена товара 1000 рублей/);
  assert.match(text, /Уточнить срок поставки/);
  assert.equal(result.findings[0].problem, 'Не указан срок поставки');
});

test('truncated model output is rejected rather than offered as a corrected contract', () => {
  assert.throws(() => validateResult({ findings: [], revised_contract: 'Краткое резюме' }, 'Договор. '.repeat(100)), /слишком короткий/);
  assert.throws(() => validateResult({ findings: [{ problem: 'Риск' }], revised_contract: 'Договор. '.repeat(100) }, 'Договор. '.repeat(100)), /Неполный/);
});
