// Connector errors can include executable paths, database text and user input.
// Only present fixed guidance, never the raw error or a guessed login failure.
export function sessionReadError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/\bENOSPC\b|SQLITE_FULL|database or disk is full/i.test(message))
    return '电脑上的 Codex 存储空间不足，请检查磁盘后重试。';
  if (/SQLITE_BUSY|database is locked/i.test(message))
    return '电脑上的 Codex 数据库正忙，请稍后重试。';
  if (/^spawn .* (?:ENOENT|EACCES|EPERM)\b/i.test(message))
    return '连接器无法启动 Codex 服务，请确认电脑上的 Codex 已安装且能正常启动。';
  if (/^Codex RPC timeout:|^request_timeout$/i.test(message))
    return '电脑未及时返回会话列表，请稍后重试。';
  if (/^codex_app_server_offline$|^codex app-server exited/i.test(message))
    return '电脑上的 Codex 服务已停止，请重新打开 Codex 后重试。';
  if (/^invalid params|unknown variant|unknown field|method not found/i.test(message))
    return 'Codex 未识别会话请求，请检查电脑上的 Codex 版本。';
  return '电脑已连接，暂时无法读取 Codex 会话列表。';
}
