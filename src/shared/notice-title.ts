// Never use attachment scaffolding or an unfiltered prompt as a lock-screen fallback.
export function noticeTitle(value: unknown) {
  if (typeof value !== 'string') return '';
  let s = value.slice(0, 512).normalize('NFC');
  const marker = /#{1,3}\s*My request\s*[:：]/i.exec(s);
  if (marker) s = s.slice(marker.index + marker[0].length);
  if (
    /files mentioned|file[s]? attached|codex-clipboard|image attachment|treat attachment|distinguish instructions|<\/?[a-z]|token\s*[:=]|password|secret|密码|密钥|验证码|sk-[a-z0-9]|@|[a-f\d]{8}-[a-f\d]{4}-/i.test(
      s,
    )
  )
    return '';
  s = s
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|~?\/)[^\s]+/gi, ' ')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:请|麻烦)?帮我\s*/, '');
  if (!s || /[\\/<>{}#]|\.([a-z\d]{2,6})\b/i.test(s)) return '';
  const chars =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter().segment(s), (i) => i.segment)
      : Array.from(s);
  const title = chars.length > 16 ? chars.slice(0, 15).join('').trimEnd() + '…' : s;
  return title.length <= 80 ? title : '';
}
