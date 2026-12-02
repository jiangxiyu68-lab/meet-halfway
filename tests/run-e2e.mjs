import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testsDir, '..');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const children = [];

function start(args) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, AMAP_WEB_SERVICE_KEY: '', AMAP_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.on('exit', code => { if (code && code !== 0) process.stderr.write(stderr); });
  children.push(child);
  return child;
}

async function waitFor(url, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`测试服务未就绪：${url}`);
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: process.env, stdio: 'inherit' });
    child.on('error', error => reject(new Error(`无法启动 ${command}：${error.message}`)));
    child.on('exit', code => resolve(code ?? 1));
  });
}

let exitCode = 1;
try {
  start(['server.mjs']);
  start(['tests/fixture-server.mjs']);
  await Promise.all([
    waitFor('http://127.0.0.1:4173/api/config'),
    waitFor('http://127.0.0.1:4174/api/config')
  ]);
  exitCode = await run(python, ['tests/browser_check.py']);
} catch (error) {
  console.error(error.message);
  if (/ENOENT|无法启动/.test(error.message)) {
    console.error('请先安装 Playwright：python -m pip install playwright');
    console.error('脚本会使用系统已安装的 Chrome，不需要 playwright install 下载浏览器内核。');
  }
} finally {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
}
process.exit(exitCode);
