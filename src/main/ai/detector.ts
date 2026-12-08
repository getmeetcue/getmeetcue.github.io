/**
 * Does a phrase need a reply from the user? Cheapest check first, because a hint is worth little
 * after ~3 seconds:
 *
 *  - 'no':     fillers ("ok", "угу") cost nothing.
 *  - 'likely': an explicit question or request goes straight to the suggestion model, which may
 *              still answer SKIP. This saves a whole round trip in the case that matters most.
 *  - 'unsure': everything else is judged by the fast model first.
 */
export type Verdict = 'no' | 'likely' | 'unsure';

const FILLERS = new Set(
  (
    'ok okay yeah yes no yep right sure thanks thank you hi hello hey bye mhm hmm uh um great good cool fine got it exactly i see alright ' +
    'да нет ага угу ок окей хорошо ладно понятно ясно спасибо привет здравствуйте пока так вот ну эм отлично супер класс именно точно добрый день'
  ).split(' '),
);

// JavaScript's \b only knows ASCII letters, so Cyrillic needs explicit boundaries.
const wordStart = (alternatives: string) => new RegExp(`(^|[^\\p{L}])(${alternatives})`, 'iu');

const EN = wordStart(
  "tell (me|us)|describe|explain|walk (me|us)|could you|can you|would you|will you|do you|did you|have you|are you able|what('s| is| are| would| do| did)|how (do|did|would|much|many|long|soon|about)|why|when (can|will|would|do)|which|any questions|your (thoughts|opinion|take)|what about",
);
const RU = wordStart(
  'расскаж|опиш|объясн|поясн|поделит|скажи|подскаж|можете|можешь|могли бы|сможете|сможешь|почему|зачем|сколько|какой|какая|какие|каков|когда (вы|ты|сможе|будет|планир)|как (вы|ты|бы|давно|долго|думае|считае)|что (вы|ты|думае|скаже|насч)|ваше мнение|есть ли|давайте вы|нужно от (вас|тебя)',
);

export function quickVerdict(text: string): Verdict {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  if (!words.length || words.every((w) => FILLERS.has(w))) return 'no';
  if (words.length >= 2 && (/[?？]/.test(text) || EN.test(text) || RU.test(text))) return 'likely';
  return words.length < 3 && !text.includes('?') ? 'no' : 'unsure';
}
