import type { QuestionType } from '../../../src/shared/card';
import type { Language, MeetingType } from '../../../src/shared/types';

/** A made-up CV: some questions find a story in it, others should get a placeholder. */
export const CV = `Senior Business Analyst, 8 years.
- 2021-2025, a retail bank: lead BA on moving 1,200 branch staff from a legacy CRM to Salesforce. Ran discovery with 14 stakeholder groups, wrote the BRD and about 300 user stories, kept the release on time by cutting scope with the sponsor twice. Introduced Given/When/Then acceptance criteria; defects found in UAT fell by about a third.
- 2018-2021, an e-commerce company: BA for the checkout and returns team. Process mapping in BPMN, SQL for analysis, A/B tests with product managers. Redesigned the returns process: refunds went from 9 days to 3.
- 2016-2018, junior analyst at an outsourcing company.
Tools: Jira, Confluence, Miro, BPMN, SQL, Figma (reading), Postman.
Looking for: a senior BA role in a product company.`;

export interface StyleCase {
  q: string;
  language: Language;
  type: QuestionType;
  /** 'reply': through "Reply" on selected text rather than a hint. */
  via?: 'reply';
  meeting?: MeetingType;
}

const ru = (type: QuestionType, q: string): StyleCase => ({ q, type, language: 'ru' });
const en = (type: QuestionType, q: string): StyleCase => ({ q, type, language: 'en' });

export const CASES: StyleCase[] = [
  ru('theory', 'Чем BRD отличается от FRD?'),
  ru('theory', 'Что такое acceptance criteria и как вы их пишете?'),
  ru('theory', 'Какие техники выявления требований вы знаете?'),
  en('theory', 'What is the difference between a user story and a use case?'),
  en('theory', 'What is MoSCoW prioritisation?'),

  ru('open', 'Расскажите немного о себе.'),
  ru('open', 'Как вы обычно работаете со стейкхолдерами?'),
  ru('open', 'Почему вы хотите уйти с текущего места?'),
  en('open', 'What makes a good business analyst, in your view?'),
  en('open', 'How do you usually work with developers?'),

  ru('scenario', 'Что вы будете делать, если заказчик меняет требования за неделю до релиза?'),
  ru('scenario', 'Два стейкхолдера хотят противоположного. Ваши действия?'),
  en('scenario', 'What would you do if the product owner keeps skipping refinement sessions?'),
  en('scenario', 'Imagine you join a project with no documentation at all. Where do you start?'),

  ru('behavioral', 'Расскажите о случае, когда вы ошиблись в требованиях.'),
  ru('behavioral', 'Расскажите о ситуации, когда вам пришлось сказать стейкхолдеру «нет».'),
  en('behavioral', 'Tell me about a time you had to deal with a difficult stakeholder.'),
  en('behavioral', 'Tell me about a time you improved a process.'),

  ru('opinion', 'Как вы относитесь к Agile, если честно? Аналитику там удобно?'),
  ru('opinion', 'Должен ли аналитик уметь писать SQL?'),
  en('opinion', "What's your take on AI tools in business analysis?"),
  en('opinion', 'What would you change in how requirements are gathered in most teams?'),

  // "Reply" on a selected line, and a work call.
  { ...ru('scenario', 'А если бизнес попросит всё и сразу к концу квартала?'), via: 'reply' },
  {
    ...en('behavioral', 'Walk me through a project where you had to push back on scope.'),
    via: 'reply',
  },
  { ...ru('scenario', 'Сможете дать оценку по интеграции с CRM до пятницы?'), meeting: 'call' },
  { ...en('theory', 'Sorry, what exactly do you mean by a BRD here?'), meeting: 'call' },
];

/** Russian text that is not a hint: a question typed in the chat, and "Explain" on a line. */
export interface FreeCase {
  via: 'chat' | 'explain';
  /** The line of the call. */
  line: string;
  /** What the user typed, or what they asked to explain. */
  q: string;
}

export const FREE: FreeCase[] = [
  {
    via: 'chat',
    line: '[0:42] THEM: Как у вас устроен процесс от идеи до релиза?',
    q: 'Как коротко описать мой процесс работы с требованиями?',
  },
  {
    via: 'chat',
    line: '[0:42] THEM: Мы хотим запустить пилот через месяц.',
    q: 'Чем MVP отличается от PoC? Объясни в двух словах.',
  },
  {
    via: 'explain',
    line: '[0:42] THEM: Нужно, чтобы вы заранее заэстимейтили интеграцию и прошли security review до релиза.',
    q: 'Пояснить: заэстимейтили интеграцию и прошли security review',
  },
  {
    via: 'explain',
    line: '[0:42] THEM: Давайте сначала зафиксируем DoR, а потом поговорим про capacity команды на спринт.',
    q: 'Пояснить: DoR и capacity команды на спринт',
  },
];
