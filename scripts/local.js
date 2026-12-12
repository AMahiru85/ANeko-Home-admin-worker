import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

try {
  const key = randomBytes(32).toString('base64url');
  writeFileSync('.dev.vars', `ADMIN_KEY=${key}\nSITE_ORIGIN=http://127.0.0.1:4321\n`, { flag: 'wx', mode: 0o600 });
  console.log('已生成本地登录密钥，见 .dev.vars 中的 ADMIN_KEY。');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
