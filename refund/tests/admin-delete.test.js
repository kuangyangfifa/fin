/**
 * 财务后台删除单据（清理测试单据）回归测试
 * 覆盖：管理密码校验、确认口令、单号白名单、单据与附件一并删除、操作留痕
 */
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADMIN_KEY = 'test-admin-key-2026';
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let DATA_DIR;
let PORT;
let BASE;
let child;
let token;
let formId;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReady(timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const r = await fetch(BASE + '/api/me');
      if (r.status) return;
    } catch (e) { /* 未监听 */ }
    await sleep(120);
  }
  throw new Error('退费服务启动超时');
}

async function api(p, opt) {
  const r = await fetch(BASE + '/api' + p, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opt || {}));
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

test.before(async () => {
  DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-del-'));
  PORT = 3400 + Math.floor(Math.random() * 300);
  BASE = 'http://127.0.0.1:' + PORT;
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      REFUND_HOST: '127.0.0.1',
      REFUND_DATA_DIR: DATA_DIR,
      REFUND_BASE_PATH: '',
      ADMIN_KEY,
    }),
    stdio: 'ignore',
  });
  await waitReady();

  const reg = await api('/register', {
    method: 'POST',
    body: JSON.stringify({ phone: '13900000001', password: 'test123456', name: '测试老师' }),
  });
  assert.strictEqual(reg.status, 200, '注册应成功');
  token = reg.body.token;

  const created = await api('/forms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-auth-token': token },
    body: JSON.stringify({
      submitterName: '测试老师',
      items: [{
        studentName: '测试学生甲', className: '小班', enrollDate: '2025年9月', courseName: '保教费',
        tuitionFee: '1000', mealFee: '200', otherFee: '0',
        payeeName: '甲父亲', refundReason: '转园',
      }],
      attachments: [{ name: '测试附件.png', data: PNG_1PX }],
    }),
  });
  assert.strictEqual(created.status, 200, '创建单据应成功：' + JSON.stringify(created.body));
  formId = created.body.id;
});

test.after(() => {
  if (child) child.kill();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});

test('管理密码错误时拒绝删除', async () => {
  const r = await api('/admin/forms/' + formId + '?adminKey=wrong&confirm=' + encodeURIComponent('删除'), { method: 'DELETE' });
  assert.strictEqual(r.status, 401);
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'forms', formId + '.json')), '单据应仍然存在');
});

test('缺少或错误确认口令时拒绝删除', async () => {
  const empty = await api('/admin/forms/' + formId + '?adminKey=' + encodeURIComponent(ADMIN_KEY), { method: 'DELETE' });
  assert.strictEqual(empty.status, 400);
  assert.match(empty.body.error || '', /确认口令/);

  const wrong = await api('/admin/forms/' + formId + '?adminKey=' + encodeURIComponent(ADMIN_KEY) + '&confirm=' + encodeURIComponent('确定'), { method: 'DELETE' });
  assert.strictEqual(wrong.status, 400);
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'forms', formId + '.json')), '单据应仍然存在');
});

test('单号格式非法时拒绝', async () => {
  const r = await api('/admin/forms/bad.id?adminKey=' + encodeURIComponent(ADMIN_KEY) + '&confirm=' + encodeURIComponent('删除'), { method: 'DELETE' });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error || '', /单号格式/);
});

test('单据不存在时返回 404', async () => {
  const r = await api('/admin/forms/R2099010001?adminKey=' + encodeURIComponent(ADMIN_KEY) + '&confirm=' + encodeURIComponent('删除'), { method: 'DELETE' });
  assert.strictEqual(r.status, 404);
});

test('确认正确后删除单据、附件与签字数据，并写入审计日志', async () => {
  const formFile = path.join(DATA_DIR, 'forms', formId + '.json');
  const attDir = path.join(DATA_DIR, 'uploads', formId);
  assert.ok(fs.existsSync(formFile), '删除前单据文件应存在');
  assert.ok(fs.existsSync(attDir), '删除前附件目录应存在');

  const before = await api('/admin/forms?adminKey=' + encodeURIComponent(ADMIN_KEY));
  assert.strictEqual(before.body.forms.length, 1);

  const r = await api('/admin/forms/' + formId + '?adminKey=' + encodeURIComponent(ADMIN_KEY) + '&confirm=' + encodeURIComponent('删除'), { method: 'DELETE' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.id, formId);

  assert.ok(!fs.existsSync(formFile), '单据文件应已删除');
  assert.ok(!fs.existsSync(attDir), '附件目录应已删除');

  const after = await api('/admin/forms?adminKey=' + encodeURIComponent(ADMIN_KEY));
  assert.strictEqual(after.body.forms.length, 0, '列表应为空');

  const logFile = path.join(DATA_DIR, 'admin-audit.log');
  assert.ok(fs.existsSync(logFile), '应写入审计日志');
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
  const rec = JSON.parse(lines[lines.length - 1]);
  assert.strictEqual(rec.action, 'delete');
  assert.strictEqual(rec.id, formId);
  assert.strictEqual(rec.studentName, '测试学生甲');
  assert.ok(rec.at && rec.ip, '审计记录应含时间与来源 IP');
});

test('删除后该单据的签字链接失效', async () => {
  const sign = await api('/sign?id=' + encodeURIComponent(formId) + '&token=whatever&role=supervisor');
  assert.strictEqual(sign.status, 404, '已删除单据不应可签字');
});
