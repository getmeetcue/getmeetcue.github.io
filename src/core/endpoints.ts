/** The only places this app talks to. The site's Content-Security-Policy allows no others. */
export const endpoints = {
  anthropic: 'https://api.anthropic.com',
  deepgram: 'wss://api.deepgram.com',
};

// Tests put stand-ins here. Never in what is published.
if (import.meta.env?.DEV && typeof sessionStorage !== 'undefined')
  Object.assign(endpoints, JSON.parse(sessionStorage.getItem('meetcue.test') ?? '{}'));
