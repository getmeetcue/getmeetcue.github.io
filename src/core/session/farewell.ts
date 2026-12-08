/**
 * Might this phrase be a goodbye? A cheap first look at every phrase, in both languages whatever the
 * call's. It may be wrong: the fast model has the last word.
 */

// JavaScript's \b only knows ASCII letters.
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
const any = (parts: string[]) => new RegExp(`${START}(?:${parts.join('|')})`, 'iu');

const RU = any([
  `до (свидания|связи|встречи|скорого|завтра|понедельника|вторника|среды|четверга|пятницы|следующ)`,
  `(всего|вс[её]м?) (доброго|хорошего)`,
  `(хорош|добр|отличн|продуктивн)[а-яё]+ (вам |тебе |всем )?(дня|вечера|выходных|недели)`,
  `(всем|вам|тебе) (большое |огромное )?спасибо`,
  `спасибо (большое |огромное )?(вам |тебе )?(всем|за (встречу|время|звонок|участие|созвон|разговор|беседу|внимание))`,
  `созвонимся`,
  `увидимся`,
  `(будем |остаёмся |остаемся )?на связи${END}`,
  `на (этом|сегодня) (тогда )?(вс[её]|закончим|заканчиваем|завершаем|закругляемся)`,
  `закругля`,
  `давайте (заканчивать|завершать|прощаться|на этом)`,
  `(я )?(отключаюсь|отключаемся)`,
  `удачи${END}`,
  `счастливо${END}`,
  `пока[- ]пока`,
  `(всем|ну|давай(те)?|ладно|вс[её])[,.]? пока${END}`,
]);

const EN = any([
  `good ?bye`,
  `bye${END}`,
  `see (you|ya|y'all)`,
  `(talk|speak) (soon|later|to you)`,
  `catch (you|up) (later|soon)`,
  `have a (good|great|nice|lovely|wonderful)`,
  `(thanks|thank you)( so much| very much)?,? (everyone|everybody|all|guys|team|for (your|the|joining|coming|taking))`,
  `wrap(ping)? (up|it up|this up|things up)`,
  `take care${END}(?! of)`,
  `that('s| is) (all|it)( we have)? for (today|now|me)`,
  `(let's|we can) (end|stop|finish|leave it|close) (here|there|it here)`,
  `good ?night`,
  `cheers,? (all|everyone|guys)`,
  `(i'll|going to|gonna) (drop|hang up|sign off)`,
  `signing off`,
]);

export function mayBeFarewell(text: string): boolean {
  if (RU.test(text) || EN.test(text)) return true;
  // On its own "пока" is a goodbye; inside a sentence it means "while" or "so far".
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  return words.length <= 3 && words.at(-1) === 'пока';
}
