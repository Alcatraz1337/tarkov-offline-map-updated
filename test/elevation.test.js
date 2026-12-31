'use strict';

/** 游戏是管理员、本程序不是 -> 按键会被 Windows 丢掉，必须能认出来（用户反馈：自动截图从来没生效过） */
const test = require('node:test');
const assert = require('node:assert');
const { needsAdmin, relaunchAsAdmin } = require('../src/elevation');

const fake = (err, out) => (_cmd, _args, _opts, cb) => cb(err, out);

test('只有"游戏文件归管理员组、本程序不是管理员"才算需要管理员', { skip: process.platform !== 'win32' }, async () => {
  assert.strictEqual(await needsAdmin('D:/x', fake(null, 'False,S-1-5-32-544\r\n')), true);
  assert.strictEqual(await needsAdmin('D:/x', fake(null, 'True,S-1-5-32-544\r\n')), false);
  assert.strictEqual(await needsAdmin('D:/x', fake(null, 'False,S-1-5-21-1-2-3-1001\r\n')), false);
  assert.strictEqual(await needsAdmin('D:/x', fake(new Error('x'), '')), false, '判断不出来不拦着');
  assert.strictEqual(await needsAdmin(null, fake(null, 'False,S-1-5-32-544')), false);
});

test('重启：路径走环境变量；用户在 UAC 点"否"返回 false', async () => {
  let env;
  assert.strictEqual(await relaunchAsAdmin('C:/塔科夫 地图.exe', '', (c, a, o, cb) => { env = o.env; cb(null, ''); }), true);
  assert.strictEqual(env.TK_EXE, 'C:/塔科夫 地图.exe');
  assert.strictEqual(await relaunchAsAdmin('C:/a.exe', '', fake(new Error('canceled'), '')), false);
});
