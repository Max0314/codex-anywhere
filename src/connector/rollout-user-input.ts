import { parseInjectedUserMessage } from '../shared/message-content.js';

// Desktop records forwarded input in either or both of these rollout formats.
export function toolOutputUserMessage(row: Record<string, any>) {
  const payload = row?.payload || {};
  const item = row?.type === 'response_item'
    && /^(?:function_call_output|custom_tool_call_output)$/i.test(String(payload.type || ''))
    ? payload
    : row?.type === 'event_msg'
      && String(payload.type || '') === 'item_completed'
      && /^(?:FunctionCallOutput|CustomToolCallOutput)$/i.test(String(payload.item?.type || ''))
      ? payload.item
      : null;
  return parseInjectedUserMessage(item);
}
