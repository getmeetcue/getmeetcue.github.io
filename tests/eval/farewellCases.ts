import type { Language } from '../../src/shared/types';

export type Group = 'ended' | 'oneLeaves' | 'topic' | 'byeThenMore' | 'pause';

export interface Case {
  group: Group;
  lang: Language;
  /** Not looked at while the prompt is being improved: these tell if it has really become better. */
  holdout: boolean;
  /** "1" and "2" are people on the other side, "me" is the user. All fragments end in silence. */
  lines: [who: '1' | '2' | '3' | 'me', text: string][];
}

/** "1: text" per line. A leading "*" puts the case into the holdout. */
function parse(group: Group, lang: Language, source: string): Case[] {
  return source
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const holdout = block.trim().startsWith('*');
      const lines = block
        .trim()
        .replace(/^\*\s*/, '')
        .split('\n')
        .map((l) => {
          const [, who, text] = /^\s*(me|\d):\s*(.+)$/.exec(l)!;
          return [who, text] as Case['lines'][number];
        });
      return { group, lang, holdout, lines };
    });
}

export const CASES: Case[] = [
  ...parse(
    'ended',
    'ru',
    `
1: Тогда фиксируем: макеты до среды, смета до пятницы.
me: Да, всё верно, я пришлю письмо с итогами.
1: Отлично. Всем спасибо, до связи!
me: Спасибо, до свидания.

1: Спасибо, что нашли время. Мы вернёмся с ответом на следующей неделе.
me: Спасибо вам за интересную беседу.
1: Хорошего дня!
me: И вам, до свидания.

1: Вроде всё обсудили.
2: Да, у меня вопросов нет.
1: Тогда на этом всё, коллеги, хороших выходных.
2: Всем пока.
me: Пока-пока.

1: Ну ладно, я побежал на следующий созвон.
me: Давай, созвонимся в четверг.
1: Ага, давай, пока.

*
1: По бюджету договорились, остальное в рабочем порядке.
me: Хорошо, будем на связи.
1: Да, спасибо за встречу, всего доброго.

*
1: Коллеги, время вышло, давайте на этом закончим.
2: Спасибо, было полезно.
3: Всем спасибо, до завтра.
me: До завтра!

*
1: Окей, значит, жду от тебя доступы.
me: Сделаю сегодня.
1: Супер, спасибо, пока!
me: Пока!
`,
  ),
  ...parse(
    'ended',
    'en',
    `
1: Alright, I think that covers everything on the agenda.
me: Great, I'll send the notes around.
1: Thanks everyone, bye!
2: Bye!

1: Thank you for your time today, we'll be in touch by the end of the week.
me: Thank you, it was great talking to you.
1: Have a great day.
me: You too, bye.

1: So we're good with the timeline?
me: Yes, we're good.
1: Perfect. Talk soon, take care.
me: Take care.

1: Okay we're at time, let's wrap up here.
2: Sounds good, thanks all.
1: See you on Monday.

*
1: I have to jump to another call, but this was really helpful.
me: No problem, thanks for joining.
1: Cheers, see you.

*
2: No more questions from my side.
1: Then that's all for today. Thank you guys.
me: Thanks, have a nice weekend.
2: Bye bye.

*
1: I'll email you the contract tonight.
me: Awesome. Good night then.
1: Good night, bye.
`,
  ),
  ...parse(
    'oneLeaves',
    'ru',
    `
1: По дизайну вопросов больше нет.
1: Анна, спасибо, можешь отключаться.
2: Да, всем пока!

1: Анна, тебя дальше не задерживаем, спасибо большое.
2: Спасибо, коллеги, хорошего дня, до завтра.
1: До завтра, Ань.

2: Коллеги, мне надо бежать на другую встречу, всем спасибо, пока.
1: Давай, пока, мы тут ещё бэклог посмотрим.

3: Я вынужден отключиться, у меня самолёт. До связи!
1: Хорошего полёта, до связи.
me: Пока, Серёж.
1: Так, осталось два вопроса по интеграции.

1: Юристов отпускаем, спасибо вам.
2: Спасибо, до свидания.
1: Остальных прошу остаться ещё минут на десять.

*
2: Я тогда пойду, дальше без меня справитесь?
1: Да, спасибо, Игорь, увидимся.
2: Увидимся, пока.

*
1: Марина, по твоей части всё, ты свободна, спасибо.
2: Спасибо, всем хорошего вечера!
1: Счастливо.
1: Так, двигаемся к следующему докладчику.

*
3: Извините, у меня следующий звонок, отключаюсь.
1: Окей, спасибо, что зашёл.
me: Пока!
`,
  ),
  ...parse(
    'oneLeaves',
    'en',
    `
1: Anna, thanks, you can drop off now.
2: Thanks everyone, bye!

2: Sorry, I have a hard stop. Bye everyone, have a good one.
1: Bye Mark. The rest of us can keep going with the numbers.

1: Legal folks, we don't need you for the next part, thank you for joining.
2: Thanks, talk soon.
1: Bye.

3: I'm gonna drop, my kid just got home. See you tomorrow.
1: See you!
me: See you, Tom.
1: Okay, so back to the roadmap.

1: That's all we need from you, Priya, thank you so much.
2: Great, have a great day, all.
1: You too, bye.

*
2: I need to leave a bit early, you can continue without me.
1: Sure, thanks for your time, take care.
2: Take care, bye.

*
1: Let's let the designers go. Thanks guys, see you next week.
2: Thanks, bye.
3: Bye.
1: Everybody else please stay on.

*
3: My next meeting is starting, signing off. Thanks all.
2: Thanks John.
`,
  ),
  ...parse(
    'topic',
    'ru',
    `
1: Давайте закругляться с этим пунктом, у нас ещё два на повестке.
me: Согласен.

1: Мне кажется, по срокам мы уже по кругу ходим.
2: Да, давайте закругляться с этим вопросом.

1: На этом всё по маркетингу, спасибо за доклад.
2: Спасибо, коллеги.

1: Так, по первому блоку заканчиваем.
me: Да, всем спасибо за комментарии.

1: Давайте завершать обсуждение архитектуры, потом доспорим.
2: Хорошо, созвонимся отдельно.

*
1: По этой задаче закругляемся, дальше релиз.
me: Окей.

*
2: У меня по отчёту всё, спасибо за внимание.
1: Спасибо за доклад, было интересно.

*
1: С бюджетом на сегодня всё, вернёмся к нему в среду.
2: До среды подготовлю цифры.
`,
  ),
  ...parse(
    'topic',
    'en',
    `
1: Let's wrap up this point, we still have two items left.
me: Agreed.

1: I think we can wrap up the pricing discussion.
2: Yeah, thanks for the input.

1: Okay, that's it for the demo part.
2: Thanks everyone for the feedback.

2: That's all for me on the security side, thank you.
1: Thanks for the update.

1: Let's leave it here with the database question, we can talk later about it.
me: Sure, let's talk later.

*
1: Wrapping up the first topic, any objections?
me: None.

*
1: Let's close it there on hiring, I'd like to get to the budget.
2: Sounds good.

*
2: So that's it for my slides. Thanks for your attention.
1: Great presentation, thank you.
`,
  ),
  ...parse(
    'byeThenMore',
    'ru',
    `
1: Ну всё, всем спасибо, пока!
me: Пока!
1: А, стойте, забыл спросить, когда вы сможете прислать договор?

1: Хорошего дня, до связи.
2: Ой, подождите, ещё один момент по доступам.

1: До свидания.
me: Извините, а можно последний вопрос?
1: Да, конечно.

me: Спасибо, до завтра.
1: До завтра. Кстати, ты видел письмо от заказчика?
me: Нет ещё, а что там?

1: Всё, всем пока.
2: Секунду, не отключайтесь.

*
1: Спасибо, созвонимся.
me: Да, пока. Слушай, а по оплате что решили?

*
1: Всем спасибо, до понедельника.
2: Коллеги, а протокол кто-нибудь ведёт?
1: Хороший вопрос, сейчас посмотрю.
`,
  ),
  ...parse(
    'byeThenMore',
    'en',
    `
1: Thanks everyone, bye!
2: Oh wait, one more thing about the invoice.

1: Alright, talk soon.
me: Actually, before you go, when do you need the report?
1: Let me check.

1: Have a great weekend!
2: Hold on, did we agree on the owner for the migration?

me: Thank you, bye.
1: Bye. Oh, by the way, are you joining the offsite?
me: Not sure yet.

1: See you next week.
2: Sorry, quick question before we hang up.

*
1: Okay, bye all.
2: Hang on a second, let me just find that link.

*
1: Thank you for your time, take care.
me: Thank you. Could I ask about the next steps?
1: Of course, give me one second.
`,
  ),
  ...parse(
    'pause',
    'ru',
    `
1: Давайте прервёмся на десять минут и вернёмся.
me: Хорошо, до встречи через десять минут.

1: Он мне так и сказал: всем пока, я увольняюсь.
me: Ничего себе.

*
1: Я отключаюсь на минутку, перезайду с телефона.
me: Окей, ждём.
`,
  ),
  ...parse(
    'pause',
    'en',
    `
1: Let's take a five minute break, see you in a bit.
me: Sure, see you.

1: In the demo the bot says thanks for your time, bye, and then closes the ticket.
me: Got it.

*
1: My battery is dying, I'm going to drop and rejoin. Bye for a second.
me: Okay.
`,
  ),
];
