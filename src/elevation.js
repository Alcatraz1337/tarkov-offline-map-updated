'use strict';

/**
 * 游戏以管理员身份运行、而本程序不是时，Windows（UIPI）会**悄悄丢掉**我们发给它的按键：
 * keybd_event 不报错，看起来"按了"，游戏却什么都没收到。雷蛇这类键盘宏走驱动，不受影响。
 *
 * 判断办法不碰游戏进程：管理员程序建的文件，所有者是 Administrators 组而不是当前用户，
 * 所以看游戏自己建的日志会话目录归谁就知道了（目录先建、日志文件晚几百毫秒，看文件会扑空）。
 */
const { execFile } = require('child_process');

// 路径走环境变量传，免得中文/空格/引号在命令行里出问题
const PROBE_PS = [
  '$ErrorActionPreference = "Stop"',
  '$id = [Security.Principal.WindowsIdentity]::GetCurrent()',
  '$me = (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  // 不用 Get-Acl：从 PowerShell 7 里启动本程序时它会加载失败
  '$sid = [IO.Directory]::GetAccessControl($env:TK_DIR).GetOwner([Security.Principal.SecurityIdentifier]).Value',
  '"$me,$sid"',
].join('\n');

const RELAUNCH_PS = [
  '$ErrorActionPreference = "Stop"',
  'if ($env:TK_ARG) { Start-Process -FilePath $env:TK_EXE -ArgumentList $env:TK_ARG -Verb RunAs }',
  'else { Start-Process -FilePath $env:TK_EXE -Verb RunAs }',
].join('\n');

const ADMINS_SID = 'S-1-5-32-544';

function runPs(script, env, timeout, exec) {
  return new Promise((resolve) => {
    exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ...env }, timeout, windowsHide: true,
    }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

/** 本程序需要管理员权限才能给游戏按键吗？判断不出来一律当"不需要"，不拦着用户 */
async function needsAdmin(sessionDir, exec = execFile) {
  if (process.platform !== 'win32' || !sessionDir) return false;
  const out = await runPs(PROBE_PS, { TK_DIR: sessionDir }, 10_000, exec);
  return out === `False,${ADMINS_SID}`;
}

/** 弹系统的 UAC 确认框，以管理员身份再起一个本程序；用户点了"否"返回 false */
async function relaunchAsAdmin(exe, arg = '', exec = execFile) {
  return (await runPs(RELAUNCH_PS, { TK_EXE: exe, TK_ARG: arg }, 120_000, exec)) !== null;
}

module.exports = { needsAdmin, relaunchAsAdmin };
