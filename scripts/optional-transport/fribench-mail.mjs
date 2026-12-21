// Run only in an isolated Fribench auth-side worker with its own socket mount.
// The bridge never receives the account store, a mailbox or SES credentials.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
const require = createRequire('/app/package.json');
const env = process.env;
const ses = new (require('tencentcloud-sdk-nodejs-ses').ses.v20201002.Client)({
  credential: { secretId: env.TENCENTCLOUD_SECRET_ID, secretKey: env.TENCENTCLOUD_SECRET_KEY },
  region: env.TENCENT_SES_REGION,
  profile: { httpProfile: { reqTimeout: 5 } },
});
const name = 'FribenchCodexTaskV1';
const template =
  'Fribench 任务通知\n\n你在 {{computer}} 上的 Codex 任务{{status}}。\n{{title}}\n\n请登录 https://codex.fribench.cn/ 查看详情。\n你已主动开启本次或全部任务提醒。如需关闭，请打开 Codex Anywhere 的任务提醒设置。';
const content = Buffer.from(template).toString('base64');
async function run() {
  if (process.argv[2] === 'submit') {
    const result = await ses.CreateEmailTemplate({ TemplateName: name, TemplateContent: { Text: content } });
    console.log('Submitted task notification template', result.TemplateID);
    return;
  }
  const templateId = Number(env.CODEX_SES_TEMPLATE_ID);
  if (!(Number.isSafeInteger(templateId) && templateId > 0) || templateId === Number(env.TENCENT_SES_TEMPLATE_ID))
    throw Error();
  const info = await ses.GetEmailTemplate({ TemplateID: templateId });
  if (info.TemplateStatus !== 0 || info.TemplateName !== name || info.TemplateContent?.Text !== content)
    throw Error();
  if (process.argv[2] === 'check') {
    console.log('Approved');
    return;
  }
  if (process.argv[2] !== 'listen') throw Error();
  const { decryptEmail } = await import('/app/dist/accounts.js');
  const cfg = (await import('/app/dist/config.js')).loadConfig();
  const pool = new (require('pg').Pool)({
    connectionString: cfg.databaseUrl,
    max: 2,
    statement_timeout: 3000,
    application_name: 'codex-notification',
  });
  const quotas = new Map();
  const safe = (s) => typeof s === 'string' && s.length <= 64 && !/[\u0000-\u001f<>]/.test(s);
  const socket = '/notify/codex-mail.sock';
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/codex/task') throw Error();
      let raw = '';
      req.setEncoding('utf8');
      for await (const data of req) {
        raw += data;
        if (raw.length > 2048) throw Error();
      }
      const { sub, computer, title, status, check } = JSON.parse(raw);
      if (!/^[\da-f-]{36}$/i.test(sub)) throw Error();
      const { rows } = await pool.query(
        "SELECT c.email_ciphertext FROM auth_account_credentials c JOIN auth_users u ON u.id=c.user_id WHERE u.id=$1 AND u.status='active' AND EXISTS (SELECT 1 FROM auth_external_identities i WHERE i.user_id=u.id AND i.provider='email')",
        [sub],
      );
      if (!rows[0]?.email_ciphertext) throw Error();
      if (check !== true) {
        if (!safe(computer) || !safe(title) || !['已完成', '执行失败', '已停止'].includes(status)) throw Error();
        const now = Date.now(),
          recent = (quotas.get(sub) || []).filter((at) => now - at < 86400000);
        if (recent.length >= 50 || recent.filter((at) => now - at < 60000).length >= 4) throw Error();
        quotas.set(sub, [...recent, now]);
        const address = decryptEmail(
          cfg.accountDataSecret ?? cfg.identityHmacSecret,
          sub,
          rows[0].email_ciphertext,
        );
        await ses.SendEmail({
          FromEmailAddress: cfg.emailFrom,
          Destination: [address],
          Subject: 'Fribench 任务通知',
          Template: { TemplateID: templateId, TemplateData: JSON.stringify({ computer, title, status }) },
          TriggerType: 1,
        });
      }
      res.writeHead(204).end();
    } catch {
      res.writeHead(403).end();
    }
  });
  if (existsSync(socket) && lstatSync(socket).isSocket()) unlinkSync(socket);
  process.umask(0o077);
  server.listen(socket, () => chmodSync(socket, 0o600));
}
run().catch((e) => {
  console.error('Mail adapter unavailable', String(e.code || 'template_not_ready').slice(0, 80));
  process.exitCode = 1;
});
