import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const mammoth = require('mammoth');
const browserMammoth = require('../js/vendor/mammoth.browser.min.js');
const { validateResult, buildDocument, ANALYSIS_SYSTEM_PROMPT } = require('../server/contract-analysis.js');

test('analysis asks for absent clauses and includes proposed clauses in the revision', () => {
  assert.match(ANALYSIS_SYSTEM_PROMPT, /условий в договоре вообще нет/);
  assert.match(ANALYSIS_SYSTEM_PROMPT, /Каждое важное отсутствующее условие отрази отдельным объектом findings/);
  assert.match(ANALYSIS_SYSTEM_PROMPT, /Все предложенные новые пункты включи в логичные разделы полного revised_contract/);
  assert.match(ANALYSIS_SYSTEM_PROMPT, /не добавляй не относящиеся к конкретному договору условия/);
});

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
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const previewText = (await browserMammoth.extractRawText({ arrayBuffer })).value;
  assert.match(previewText, /Уточнить срок поставки/);
});

test('truncated model output is rejected rather than offered as a corrected contract', () => {
  assert.throws(() => validateResult({ findings: [], revised_contract: 'Краткое резюме' }, 'Договор. '.repeat(100)), /слишком короткий/);
  assert.throws(() => validateResult({ findings: [{ problem: 'Риск' }], revised_contract: 'Договор. '.repeat(100) }, 'Договор. '.repeat(100)), /Неполный/);
});

test('corrected document offers inline preview and a separate Word download', async () => {
  const [html, source] = await Promise.all([
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
    readFile(new URL('../js/contract-analysis.js', import.meta.url), 'utf8'),
  ]);
  assert.match(html, /id="contractDocumentDialog"/);
  assert.match(source, /preview\.textContent = 'Просмотреть исправленный договор'/);
  assert.match(source, /downloadButton\.textContent = 'Скачать \.docx'/);
});
