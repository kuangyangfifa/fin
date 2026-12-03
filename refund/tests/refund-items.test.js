'use strict';
/*
 * 明细级退费信息（退费方式 / 退款日期 / 备注）回归测试
 * 运行：cd web && node --test refund/tests/refund-items.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../server.js');

function makeForm() {
  return {
    id: 'R20261203001',
    status: 'completed',
    items: [
      m.cleanItem({ studentName: '甲', className: '1班', tuitionFee: '100', refundTotal: '100' }, 0),
      m.cleanItem({ studentName: '乙', className: '2班', tuitionFee: '200', refundTotal: '200' }, 1),
      m.cleanItem({ studentName: '丙', className: '3班', tuitionFee: '300', refundTotal: '300' }, 2),
    ],
    refundMethod: '', refundDate: '', refundNote: '', refundFilledAt: 0,
  };
}

test('cleanItem 保留明细级退费信息，不会被字段白名单清空', () => {
  const it = m.cleanItem({
    studentName: '甲', refundTotal: '100',
    refundMethod: '微信', refundDate: '2026年12月3日', refundNote: '流水号 A1',
  }, 0);
  assert.equal(it.refundMethod, '微信');
  assert.equal(it.refundDate, '2026年12月3日');
  assert.equal(it.refundNote, '流水号 A1');
});

test('cleanItem 对缺失的退费信息补空字符串，便于判断是否已登记', () => {
  const it = m.cleanItem({ studentName: '甲' }, 0);
  assert.equal(it.refundMethod, '');
  assert.equal(it.refundDate, '');
  assert.equal(it.refundNote, '');
  assert.equal(m.isItemRefundFilled(it), false);
});

test('normalizeCnDate 接受常见日期写法并统一为中文格式', () => {
  for (const s of ['2026-12-03', '2026/12/3', '2026.12.3', '2026年12月3日', '2026 12 3']) {
    assert.equal(m.normalizeCnDate(s), '2026年12月3日', s);
  }
  assert.equal(m.normalizeCnDate(''), '');
  assert.equal(m.normalizeCnDate('2026-13-01'), '');
  assert.equal(m.normalizeCnDate('2026-02-30'), '');
  assert.equal(m.normalizeCnDate('昨天'), '');
});

test('parseRefundPatch：允许整行留空（未退款），方式与日期必须同时填写', () => {
  const f = makeForm();
  let r = m.parseRefundPatch(f, [
    { index: 0, refundMethod: '微信', refundDate: '2026-12-03', refundNote: '流水号 A1' },
    { index: 1, refundMethod: '', refundDate: '', refundNote: '' },
    { index: 2, refundMethod: '', refundDate: '', refundNote: '' },
  ]);
  assert.deepEqual(r.errs, []);
  assert.equal(r.applied.length, 3);
  assert.equal(r.applied[0].refundDate, '2026年12月3日');

  r = m.parseRefundPatch(f, [{ index: 0, refundMethod: '微信', refundDate: '' }]);
  assert.ok(r.errs[0].includes('请填写退款日期'));

  r = m.parseRefundPatch(f, [{ index: 0, refundMethod: '', refundDate: '2026-12-03' }]);
  assert.ok(r.errs[0].includes('请选择退费方式'));

  r = m.parseRefundPatch(f, [{ index: 0, refundMethod: '微信', refundDate: 'abc' }]);
  assert.ok(r.errs[0].includes('退款日期格式不正确'));

  r = m.parseRefundPatch(f, [{ index: 9, refundMethod: '微信', refundDate: '2026-12-03' }]);
  assert.ok(r.errs[0].includes('明细序号无效'));
});

test('applyRefundPatch：部分登记时清空单据级字段，全部登记时取首条', () => {
  const f = makeForm();
  const r = m.parseRefundPatch(f, [
    { index: 0, refundMethod: '微信', refundDate: '2026-12-03', refundNote: '流水号 A1' },
    { index: 1, refundMethod: '', refundDate: '', refundNote: '' },
  ]);
  const st = m.applyRefundPatch(f, r.applied);
  assert.deepEqual(st, { total: 3, done: 1, all: false });
  assert.equal(f.items[0].refundMethod, '微信');
  assert.equal(f.items[0].refundDate, '2026年12月3日');
  // 部分登记不能留下「整单已退」的假象
  assert.equal(f.refundMethod, '');
  assert.equal(f.refundDate, '');

  const all = m.parseRefundPatch(f, [
    { index: 0, refundMethod: '微信', refundDate: '2026-12-03' },
    { index: 1, refundMethod: '现金', refundDate: '2026-12-04' },
    { index: 2, refundMethod: '银行转账', refundDate: '2026-12-05' },
  ]);
  const st2 = m.applyRefundPatch(f, all.applied);
  assert.deepEqual(st2, { total: 3, done: 3, all: true });
  assert.equal(f.refundMethod, '微信');
  assert.equal(f.refundDate, '2026年12月3日');
});

test('normalizeForm：历史单据的单据级退费信息回填到各明细', () => {
  const f = m.normalizeForm({
    id: 'OLD1', status: 'completed',
    items: [
      m.cleanItem({ studentName: '甲', refundTotal: '100' }, 0),
      m.cleanItem({ studentName: '乙', refundTotal: '200' }, 1),
    ],
    refundMethod: '现金', refundDate: '2026年11月20日', refundNote: '整单一次退',
  });
  assert.equal(f.items[0].refundMethod, '现金');
  assert.equal(f.items[1].refundDate, '2026年11月20日');
  assert.deepEqual(m.refundStats(f), { total: 2, done: 2, all: true });
});

test('normalizeForm：已按明细保存过的单据不回填，清空后保持未登记', () => {
  const f = m.normalizeForm({
    id: 'NEW1', status: 'completed', refundInfoMode: 'items',
    items: [
      m.cleanItem({ studentName: '甲', refundTotal: '100' }, 0),
      m.cleanItem({ studentName: '乙', refundTotal: '200' }, 1),
    ],
    refundMethod: '现金', refundDate: '2026年11月20日',
  });
  assert.equal(f.items[0].refundMethod, '');
  assert.deepEqual(m.refundStats(f), { total: 2, done: 0, all: false });
});

test('normalizeForm：同时存在明细值与单据级值时，以明细为准', () => {
  const f = m.normalizeForm({
    id: 'MIX1', status: 'completed',
    items: [
      m.cleanItem({ studentName: '甲', refundTotal: '100', refundMethod: '微信', refundDate: '2026年12月1日' }, 0),
      m.cleanItem({ studentName: '乙', refundTotal: '200' }, 1),
    ],
    refundMethod: '现金', refundDate: '2026年11月20日',
  });
  assert.equal(f.items[0].refundMethod, '微信');
  // 乙没有明细值，仍按历史单据口径回填
  assert.equal(f.items[1].refundMethod, '现金');
});
