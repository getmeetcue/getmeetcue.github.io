import { answerText, parseCard } from '../../shared/card';
import { askedBy, speakerIds, speakerName } from '../../shared/speakers';
import type { SessionFull } from '../../shared/types';

const L = {
  en: {
    me: 'Me',
    them: 'Them',
    speaker: 'Speaker',
    summary: 'Summary',
    actions: 'Action items',
    context: 'Context',
    transcript: 'Transcript',
    files: 'Files',
    chat: 'AI chat',
    hint: 'Hint',
    q: 'Question',
    a: 'Answer',
    explain: 'Explanation',
    reply: 'Reply',
    clarify: 'Clarify',
    parts: {
      start: 'Start with',
      example: 'Example',
      close: 'Close with',
      practice: 'In practice',
    },
  },
  ru: {
    me: 'Я',
    them: 'Собеседник',
    speaker: 'Спикер',
    summary: 'Резюме',
    actions: 'Договорённости',
    context: 'Контекст',
    transcript: 'Транскрипт',
    files: 'Файлы',
    chat: 'AI-чат',
    hint: 'Подсказка',
    q: 'Вопрос',
    a: 'Ответ',
    explain: 'Пояснение',
    reply: 'Вариант ответа',
    clarify: 'Уточнить',
    parts: { start: 'Начни с', example: 'Пример', close: 'Добей', practice: 'На практике' },
  },
} as const;

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return `${h ? h + ':' : ''}${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

export function toMarkdown(s: SessionFull): string {
  const l = L[s.language];
  const multi = speakerIds(s.utterances).length > 1;
  const date = new Date(s.startedAt).toLocaleString(s.language);
  const out: string[] = [`# ${s.title || date}`, '', `${date} · ${clock(s.durationMs)}`, ''];
  if (s.summary) {
    out.push(`## ${l.summary}`, '', ...s.summary.bullets.map((b) => `- ${b}`), '');
    if (s.summary.actionItems.length)
      out.push(`## ${l.actions}`, '', ...s.summary.actionItems.map((b) => `- [ ] ${b}`), '');
  }
  if (s.context.trim()) out.push(`## ${l.context}`, '', s.context.trim(), '');
  if (s.attachments.length)
    out.push(`## ${l.files}`, '', ...s.attachments.map((a) => `- ${a.name}`), '');
  out.push(`## ${l.transcript}`, '');
  for (const u of s.utterances) {
    const who = speakerName(u, s.speakers, multi, l);
    out.push(`**${who}** [${clock(u.tMs)}]: ${u.text}`, '');
  }
  if (s.chat.length) out.push(`## ${l.chat}`, '');
  for (const c of s.chat) {
    const card = c.kind === 'suggestion' || c.kind === 'reply' ? parseCard(c.text) : null;
    const label = {
      suggestion: l.hint,
      question: l.q,
      answer: l.a,
      explain: l.explain,
      reply: l.reply,
    };
    const asker = c.kind === 'suggestion' && askedBy(c, s.utterances);
    const by = asker ? `, ${speakerName(asker, s.speakers, multi, l)}` : '';
    const head = `${label[c.kind]} [${clock(c.tMs)}${by}]`;
    out.push(card ? `### ${head}: ${card.title}` : `**${head}**`, '');
    if (c.quote && c.kind !== 'suggestion') out.push(c.quote.replace(/^/gm, '> '), '');
    if (card?.variants.length)
      out.push(...card.variants.map((v) => `- ${v.text.replace(/\n+/g, ' ')}`), '');
    else if (card) {
      if (card.clarify.length)
        out.push(`${l.clarify}:`, '', ...card.clarify.map((q) => `- ${q}`), '');
      if (card.answer.length) out.push(`${l.a}:`, '', answerText(card.answer, l.parts), '');
    } else if (c.text) out.push(c.text, '');
  }
  return out.join('\n');
}
