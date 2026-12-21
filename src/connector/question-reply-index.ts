import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { parseUserMessage } from '../shared/message-content.js';
import { toolOutputUserMessage } from './rollout-user-input.js';
import type { QuestionReply } from '../shared/async-questions.js';

const CHUNK_BYTES = 256 * 1024;
const MAX_ROW_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 12;
type Index = {
  signature: string; identity: string; size: number; offset: number; tail: Buffer;
  replies: Map<string, QuestionReply>;
  overflow: boolean;
};
const cache = new Map<string, Index>();
const pending = new Map<string, Promise<Index>>();

// Conversation and live reads often ask for overlapping sets. Share one
// append-aware index per file, then project only the caller's requested IDs.
export async function readRolloutQuestionReplies(filePath: string, ids?: ReadonlySet<string>): Promise<QuestionReply[]> {
  const wanted = ids ? new Set(ids) : undefined;
  let read = pending.get(filePath);
  if (!read) {
    read = scan(filePath).finally(() => pending.delete(filePath));
    pending.set(filePath, read);
  }
  let index = await read;
  if (index.overflow && wanted && [...wanted].some(id=>!index.replies.has(id)))
    index = await scan(filePath, wanted);
  return [...index.replies.values()].filter(r => !wanted || wanted.has(r.questionItemId));
}

async function tail(handle: FileHandle, size: number) {
  const bytes = Buffer.alloc(Math.min(size, 1024));
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, size - bytes.length);
  return bytes.subarray(0, bytesRead);
}

async function scan(filePath: string, wanted?: ReadonlySet<string>): Promise<Index> {
  const key = filePath;
  const handle = await open(filePath, 'r');
  try {
    const info = await handle.stat();
    const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
    const signature = `${identity}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    const previous = wanted ? undefined : cache.get(key);
    if (previous?.signature === signature) {
      cache.delete(key); cache.set(key, previous);
      return previous;
    }
    const append = previous && previous.identity === identity && info.size > previous.size
      && previous.tail.equals(await tail(handle, previous.size));
    const replies = new Map(append ? previous.replies : []);
    let overflow = append ? previous.overflow : false;
    const weight = (r: QuestionReply) => r.questionItemId.length+r.question.length+r.answer.length;
    let retained = [...replies.values()].reduce((n,r)=>n+weight(r),0);
    let position = append ? previous.offset : 0;
    let offset = position;
    let parts: Buffer[] = [];
    let length = 0;
    let skipped = false;
    while (position < info.size) {
      const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, info.size - position));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (!bytesRead) break;
      let start = 0;
      while (start < bytesRead) {
        const newline = chunk.indexOf(10, start);
        const end = newline >= 0 && newline < bytesRead ? newline : bytesRead;
        length += end - start;
        if (length > MAX_ROW_BYTES) { skipped = true; parts = []; }
        if (!skipped) parts.push(chunk.subarray(start, end));
        if (end === bytesRead) break;
        if (!skipped && length) {
          const line = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
          // Do not decode normal tool results and images into JS strings.
          if (line.includes('send_user_message_question_reply')) {
            for(const reply of collect(line.toString('utf8'))) {
              if(wanted && !wanted.has(reply.questionItemId))continue;
              const old = replies.get(reply.questionItemId);
              if(old){retained-=weight(old);replies.delete(reply.questionItemId);}
              replies.set(reply.questionItemId,reply);
              retained+=weight(reply);
              while (!wanted && (retained>1024*1024 || replies.size>1024)){
                overflow=true;
                const first = replies.values().next().value!;
                replies.delete(first.questionItemId);
                retained-=weight(first);
              }
            }
          }
        }
        offset = position + end + 1;
        parts = []; length = 0; skipped = false;
        start = end + 1;
      }
      position += bytesRead;
    }
    const index = {signature, identity,size:info.size,offset,replies,overflow,tail:await tail(handle,info.size)};
    if (!wanted) {
      cache.delete(key);
      cache.set(key,index);
      if (cache.size>MAX_CACHE_ENTRIES)cache.delete(cache.keys().next().value!);
    }
    return index;
  } finally { await handle.close(); }
}

function collect(line: string): QuestionReply[] {
  try {
    const row = JSON.parse(line);
    const payload = row.payload || {};
    const input = row.type === 'response_item' && payload.type === 'message' && payload.role === 'user'
      ? (Array.isArray(payload.content) ? payload.content.map((part: { text?: string }) => part.text || '').join('\n') : '')
      : row.type === 'event_msg' && payload.type === 'user_message' ? String(payload.message || payload.text || '') : '';
    const message = input ? parseUserMessage(input) : toolOutputUserMessage(row);
    if(message?.questionReplies)return message.questionReplies;
    // Explicit Desktop skips are read-only markers. Never accept empty answers in outbound requests.
    const envelope=/^\s*<send_user_message_question_reply>([\s\S]{1,256000})<\/send_user_message_question_reply>\s*$/.exec(input);
    if(!envelope)return [];
    const parsed=JSON.parse(envelope[1]);
    const rows=Array.isArray(parsed)?parsed:[parsed];
    if(rows.length>32)return [];
    return rows.flatMap(row=>{
      if(row?.skipped!==true && row?.status!=='skipped')return [];
      const id=row.questionItemId;
      if(typeof id!=='string'||id.length>1024||!id)return [];
      return [{questionItemId:id,question:'',answer:''}];
    });
  } catch { return []; }
}
