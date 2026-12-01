export type EngineFailure = {
  code: string;
  source: "relay" | "connector" | "engine" | "provider";
  retryable: boolean;
  opId?: string;
  upstreamStatus?: number;
};

const labels: Record<string, string> = {
  authorization_changed: "电脑授权已更改，请重新选择设备。",
  engine_target_changed: "电脑上的工具实例已改变，请重新选择工具。",
  engine_unavailable: "这台电脑上的工具暂不可用。",
  engine_setup_required: "请在电脑上检查工具版本和登录配置。",
  engine_draining: "电脑正在准备更新，当前任务结束后可再发送。",
  connector_update_waiting: "电脑正在更新，请稍后重试。",
  session_readonly: "此会话仅可查看，可以从这里新建一个会话。",
  permission_settled: "这项审批已经处理。",
  revision_conflict: "会话状态已更新，请查看后再操作。",
  turn_changed: "当前运行已结束或改变。",
  engine_busy: "当前任务仍在执行。",
  operation_expired: "操作记录已过期，请查看电脑上的会话记录。",
  cursor_expired: "历史记录已经变化，请重新读取。",
  project_directory_required: "请填写电脑上已有项目的完整目录。",
  image_expired: "这张图片已不可用，请重新选择。",
  image_changed: "电脑上的原图已经变化，请重新打开。",
  image_needs_chunked_read: "请刷新网页，用新版图片查看器打开原图。",
  engine_request_failed: "电脑上的工具未能完成操作。",
};
export function engineFailure(error: unknown, opId?: string): EngineFailure {
  const text = error instanceof Error ? error.message : String(error);
  const code = /^[a-z_]+$/.test(text) ? text : "engine_request_failed";
  const upstreamStatus = /\b(?:HTTP(?:\/\d(?:\.\d)?)?|status)\s*[:=]?\s*([45]\d\d)\b/i.exec(text);
  if (upstreamStatus) {
    const status = Number(upstreamStatus[1]);
    return { code: "upstream_http_error", source: "provider", retryable: status === 429 || status >= 500, upstreamStatus: status, opId };
  }
  const connector = ["authorization_changed", "engine_target_changed", "engine_unavailable", "engine_draining",
    "connector_update_waiting", "revision_conflict", "cursor_expired", "operation_expired"].includes(code);
  return { code, source: connector ? "connector" : "engine",
    retryable: ["engine_unavailable", "engine_busy", "connector_update_waiting", "cursor_expired"].includes(code), opId };
}
export function engineFailureText(failure: Pick<EngineFailure, "code" | "upstreamStatus">) {
  if (failure.code === "upstream_http_error" && failure.upstreamStatus)
    return "电脑请求模型服务时收到 HTTP " + failure.upstreamStatus + "，请检查这台电脑的网络和模型服务账号。";
  return labels[failure.code] || labels.engine_request_failed;
}
