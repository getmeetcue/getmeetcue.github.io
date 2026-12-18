import type { Language, SelectionAction } from '../../shared/types';
import { LANG } from './prompts';

/**
 * Templates for actions on selected transcript text. They travel in the user message, so that the
 * cached system prompt stays the same as for hints and typed questions.
 */
const TEMPLATES: Record<SelectionAction, string> = {
  explain: `TASK: EXPLAIN
Help the user understand the selected words, given how the conversation is going.
- First, what the speaker most likely means, in plain words, 1-3 sentences.
- Then, only if the selection contains any: terms, abbreviations, jargon, technologies, companies, methods or processes, one short bullet each.
- Only if the meaning is genuinely ambiguous: the two likely readings, and one clarifying question the user could ask.
In Russian, explain the terms in the words Russian-speaking IT teams use for them. Explain an English term in plain spoken words ("эстимейт: сколько это займёт по времени и людям"), never with its literary translation ("оценка трудозатрат", "объём работ", "владелец продукта"). Explain the meaning. Do not suggest what to answer, and do not use the TYPE / TITLE / CLARIFY / ANSWER format.`,
  reply: `TASK: REPLY
Suggest what the user could say in response to exactly the selected words, not to the rest of the conversation. If ME said them, suggest how to continue.
Use the TASK: SUGGEST format: TYPE, TITLE, CLARIFY with 2 questions, then ANSWER in the shape its TYPE calls for, in the spoken style. The user asked for this, so never reply SKIP. Do not explain what the selection means.`,
};

export function selectionTask(
  action: SelectionAction,
  language: Language,
  surroundings: string,
  selection: string,
): string {
  return `<transcript>
${surroundings}
</transcript>

<selection>
${selection}
</selection>

${TEMPLATES[action]}
Reply in ${LANG[language]}, whatever language the selection is in.`;
}
