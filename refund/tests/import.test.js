'use strict';
/*
 * 退费明细导入回归测试（Node 20 内置 test runner，无需 npm install）
 * 运行：cd web && node --test refund/tests/import.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../server.js');

const GBK_FIXTURE = path.join(__dirname, 'fixtures', 'legacy-template-gbk.csv');

test('decodeCsvBuffer：UTF-8 BOM、纯 UTF-8、纯 ASCII', () => {
  const bom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('学生姓名,餐费\n', 'utf8'),
  ]);
  assert.equal(m.decodeCsvBuffer(bom), '学生姓名,餐费\n');
  assert.equal(m.decodeCsvBuffer(Buffer.from('学生姓名,餐费\n', 'utf8')), '学生姓名,餐费\n');
  assert.equal(m.decodeCsvBuffer(Buffer.from('a,b\n', 'ascii')), 'a,b\n');
});

test('decodeCsvBuffer：Excel 另存的 GBK/ANSI CSV 能正确还原中文表头', () => {
  const text = m.decodeCsvBuffer(fs.readFileSync(GBK_FIXTURE));
  assert.match(text, /^学生姓名,所在班级/);
  assert.ok(!text.includes('\uFFFD'));
});

test('旧模板（9 列、仅退费总金额）：金额转入其他费用，总额与负数均保留', () => {
  const rows = m.parseCsv(m.decodeCsvBuffer(fs.readFileSync(GBK_FIXTURE)));
  const r = m.rowsToItems(rows);
  assert.equal(r.items.length, 2);
  assert.equal(r.converted, 2);
  assert.equal(r.items[0].otherFee, '920');
  assert.equal(r.items[0].refundTotal, '920');
  assert.equal(r.items[1].otherFee, '-88');
  assert.equal(r.items[1].refundTotal, '-88');
  assert.equal(r.items.reduce((s, it) => s + Number(it.refundTotal), 0), 832);
  assert.deepEqual(m.validateItems({ items: r.items, submitterName: '测试老师' }), []);
});

test('新模板（10 列）：总额一律按三项费用重算，示例行被忽略', () => {
  const text = '\uFEFF' + [
    '学生姓名,所在班级,入校就读时间,课程名称,学费,餐费,其他费用,退费总金额,收款户名,退费原因',
    '示例：张三（请删除本行）,小班,2025年9月,保教费,2000,500,0,2500,张三父亲,转园',
    '测试甲,1班,,保教费,100,20,5.5,999,家长甲,',
  ].join('\r\n');
  const r = m.rowsToItems(m.parseCsv(text));
  assert.equal(r.items.length, 1);
  assert.equal(r.converted, 0);
  assert.equal(r.items[0].otherFee, '5.5');
  assert.equal(r.items[0].refundTotal, '125.5');
  assert.deepEqual(m.validateItems({ items: r.items, submitterName: '测试老师' }), []);
});

test('表头别名：姓名/班级/入学时间/课程/其他/退费金额/收款人/原因', () => {
  const text = [
    '姓名,班级,入学时间,课程,学费,餐费,其他,退费金额,收款人,原因',
    '测试甲,1班,,,10,20,30,60,家长甲,转园',
  ].join('\r\n');
  const r = m.rowsToItems(m.parseCsv(text));
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].studentName, '测试甲');
  assert.equal(r.items[0].className, '1班');
  assert.equal(r.items[0].otherFee, '30');
  assert.equal(r.items[0].refundTotal, '60');
  assert.equal(r.items[0].payeeName, '家长甲');
});

test('表头缺失时给出明确错误', () => {
  assert.throws(
    () => m.rowsToItems(m.parseCsv('甲,乙\n1,2\n')),
    /未识别到表头/,
  );
});

test('computeRefundTotal：空值按 0、两位小数、负数扣减', () => {
  assert.equal(m.computeRefundTotal({}), 0);
  assert.equal(m.computeRefundTotal({ tuitionFee: '100', mealFee: '20.555', otherFee: '' }), 120.56);
  assert.equal(m.computeRefundTotal({ tuitionFee: '0', mealFee: '', otherFee: '-88' }), -88);
});

test('validateItems：三个选填字段与费用项可留空，必填与数字校验仍生效', () => {
  const base = { studentName: '测试甲', className: '1班', courseName: '保教费' };
  assert.deepEqual(m.validateItems({ items: [Object.assign({}, base)], submitterName: '老师' }), []);
  assert.deepEqual(m.validateItems({
    items: [Object.assign({}, base, { otherFee: '-88', payeeName: '', refundReason: '' })],
    submitterName: '老师',
  }), []);
  assert.ok(m.validateItems({
    items: [Object.assign({}, base, { studentName: '' })], submitterName: '老师',
  })[0].includes('学生姓名'));
  assert.ok(m.validateItems({
    items: [Object.assign({}, base, { mealFee: 'abc' })], submitterName: '老师',
  })[0].includes('餐费需为数字'));
  assert.ok(m.validateItems({ items: [base], submitterName: '' })[0].includes('填报人'));
});

test('cleanItem 补齐 otherFee，且不擅自改动历史单据的总额', () => {
  const it = m.cleanItem({ studentName: '甲', refundTotal: '999' }, 0);
  assert.equal(it.otherFee, '');
  assert.equal(it.refundTotal, '999');
});
