import type { TimelineItem } from './history-utils';
import { t } from './i18n';

// Look for intent only. Copying fragments loses constraints, lists and negations.
export function followUpDraft(items: TimelineItem[]) {
  let index = items.length - 1;
  while (index >= 0 && items[index].kind !== 'assistant' && items[index].kind !== 'user') index--;
  const last = items[index];
  if (last?.kind !== 'assistant' || last.questions?.length) return null;
  const text = last.text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '')
    .replace(/^ *>.*$/gm, '').replace(/`[^`\n]*`/g, '')
    .replace(/[*#_]/g, '').trim();
  const suggestion = /下一步(?:建议|可以|是)|接下来(?:建议|可以)|我建议|如果你愿意[，, ]*我可以|(?:^|\n)[ \t]*(?:建议|下一步)[：:]|\b(?:next steps?|I recommend|I suggest)\b/i;
  const match = suggestion.exec(text);
  if (!match || !/[^\s：:，,。！？?!]/.test(text.slice(match.index + match[0].length))) return null;
  const options = /方案\s*[一二三甲乙AB12]|二选一|任选|或者|选哪|你希望|(?:选|用|采用).{1,24}还是|\b(?:or|option [a-b1-2]|which)\b/i.test(text);
  const needsDecision = options || /[?？]|等你确认|待你确认|先不实施/.test(text);
  return {
    options,
    implement: needsDecision ? null : t('请按照上一条回复中提出的完整建议实施，保留其中的范围、限制条件和验证要求。',
      'Please implement the full recommendation in your previous reply, respecting its scope, constraints and verification requirements.'),
    analyze: options ? t('请比较上一条回复中各方案的可行性、风险和改进空间，等我选择后再实施。',
      'Compare the options in your previous reply, including feasibility, risks and improvements. Wait for my choice before implementing.')
      : t('请进一步分析上述方案的可行性、风险和改进空间。', 'Please analyze the feasibility, risks and potential improvements of the proposed approach.'),
  };
}
