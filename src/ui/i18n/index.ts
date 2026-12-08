import { en, type Strings } from './en';
import { ru } from './ru';

export const locale = navigator.language.startsWith('ru') ? 'ru' : 'en';
const strings: Strings = locale === 'ru' ? ru : en;
document.documentElement.lang = locale;

export const t = (key: keyof Strings): string => strings[key];
