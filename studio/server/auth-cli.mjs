// 账号运维 CLI（本机）：列出账号 / 重置密码 / 创建租户管理员。
// 直接读写 data/auth/db.json —— 必须在 Studio 停止时运行（避免覆盖内存中的会话/账号状态）。
// 用法：
//   node studio/server/auth-cli.mjs list
//   node studio/server/auth-cli.mjs reset --email admin@local --generate
//   node studio/server/auth-cli.mjs reset --email editor@local --password "NewPass-123"
//   node studio/server/auth-cli.mjs set-role --email user@local --role editor
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from './auth.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DB_FILE = path.join(PROJECT, 'data', 'auth', 'db.json');

function fail(message) {
  console.error('✗ ' + message);
  process.exit(1);
}

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (err) {
    fail(`无法读取 ${DB_FILE}：${err.message}。请先启动一次 Studio 完成初始化。`);
    return null;
  }
}

function saveDb(db) {
  const tmp = `${DB_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function randomPassword(length = 16) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

async function studioRunning() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    await fetch('http://127.0.0.1:5190/', { signal: controller.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

const [, , command, ...rest] = process.argv;
const args = argsOf(rest);

if (!command || command === 'help') {
  console.log(`用法：
  node studio/server/auth-cli.mjs list
  node studio/server/auth-cli.mjs reset --email <账号> (--password <新密码> | --generate)
  node studio/server/auth-cli.mjs set-role --email <账号> --role <viewer|editor|admin|superadmin>
  node studio/server/auth-cli.mjs set-tenant --email <账号> --tenant <租户id>
注意：请先停止 Studio（Ctrl+C），否则运行中的 Studio 会覆盖本次修改。`);
  process.exit(0);
}

if (await studioRunning()) {
  fail('检测到 Studio（5190）正在运行。请先停止 Studio 再执行本命令。');
}

const db = loadDb();
if (!Array.isArray(db.users) || !Array.isArray(db.tenants)) fail('db.json 结构异常');

if (command === 'list') {
  console.log('租户：');
  for (const t of db.tenants) {
    const count = db.users.filter((u) => u.tenantId === t.id).length;
    console.log(`  ${t.id.padEnd(16)} ${t.disabled ? '[停用] ' : ''}${t.name}（${count} 用户）`);
  }
  console.log('账号：');
  for (const u of db.users) {
    console.log(`  ${String(u.email).padEnd(24)} ${String(u.role).padEnd(10)} 租户=${u.tenantId || '-'} ${u.disabled ? '[停用]' : ''}`);
  }
  process.exit(0);
}

if (command === 'reset') {
  const email = String(args.email || '').trim().toLowerCase();
  const user = db.users.find((u) => String(u.email).toLowerCase() === email);
  if (!user) fail(`账号不存在：${email}`);
  const password = args.generate ? randomPassword(16) : String(args.password || '');
  if (!password || password.length < 8) fail('请用 --password 指定至少 8 位的新密码，或用 --generate 自动生成');
  user.passwordHash = hashPassword(password);
  user.updatedAt = new Date().toISOString();
  db.sessions = (db.sessions || []).filter((s) => s.userId !== user.id);
  saveDb(db);
  console.log(`✓ 已重置 ${email} 的密码${args.generate ? '：' + password : ''}（该账号其它会话已注销）`);
  process.exit(0);
}

if (command === 'set-role') {
  const email = String(args.email || '').trim().toLowerCase();
  const role = String(args.role || '');
  if (!['viewer', 'editor', 'admin', 'superadmin'].includes(role)) fail('角色只能是 viewer / editor / admin / superadmin');
  const user = db.users.find((u) => String(u.email).toLowerCase() === email);
  if (!user) fail(`账号不存在：${email}`);
  user.role = role;
  if (role === 'superadmin') user.tenantId = null;
  user.updatedAt = new Date().toISOString();
  db.sessions = (db.sessions || []).filter((s) => s.userId !== user.id);
  saveDb(db);
  console.log(`✓ ${email} 角色已设为 ${role}`);
  process.exit(0);
}

if (command === 'set-tenant') {
  const email = String(args.email || '').trim().toLowerCase();
  const tenant = String(args.tenant || '');
  const user = db.users.find((u) => String(u.email).toLowerCase() === email);
  if (!user) fail(`账号不存在：${email}`);
  if (!db.tenants.some((t) => t.id === tenant)) fail(`租户不存在：${tenant}`);
  user.tenantId = tenant;
  user.updatedAt = new Date().toISOString();
  db.sessions = (db.sessions || []).filter((s) => s.userId !== user.id);
  saveDb(db);
  console.log(`✓ ${email} 已归属租户 ${tenant}`);
  process.exit(0);
}

fail(`未知命令：${command}（node studio/server/auth-cli.mjs help 查看用法）`);
void verifyPassword;
