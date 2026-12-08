# MeetCue

A live AI assistant for calls. It turns a call into text as people speak and suggests what to answer, using your notes and files. **Beta.**

**[Open MeetCue](https://getmeetcue.github.io/)** · [По-русски](https://getmeetcue.github.io/ru/)

It runs in Chrome or Edge, with no server and nothing to install. You bring your own API keys for [Anthropic](https://platform.claude.com/settings/keys) (suggestions) and [Deepgram](https://console.deepgram.com/signup) (speech recognition).

![MeetCue during a call](site/images/call-en.png)

## Run it locally

You need Node 22.12 or newer, and Chrome or Edge.

```bash
npm install
npm run dev
```

Open http://localhost:5199/app/ and follow the steps on the screen.

| Command               | What it does                                                        |
| --------------------- | ------------------------------------------------------------------- |
| `npm run build`       | Builds the site into `dist`                                         |
| `npm test`            | Unit tests                                                          |
| `npm run test:e2e`    | Tests in real Chrome, with stand-ins for the paid services          |
| `npm run eval:claude` | Checks against the real Claude; needs `ANTHROPIC_API_KEY` in `.env` |

## Privacy

- The sound of the call goes from your browser straight to Deepgram; the text and your files, to Anthropic.
- The history and the keys stay in your browser. There are no trackers.
- Tell the other participants that the call is being transcribed. Some countries require it by law.

## Limitations

- Chrome or Edge 142+ on a computer only: other browsers and phones cannot pass the sound of a call to a page.
- For calls in an app, such as Zoom, you share the entire screen with sound; on a Mac this needs macOS 14.2+. All the sounds of the computer are heard.
- The history is in one browser: clearing the site's data deletes it. Save it to a file in the settings.
- Voices are told apart by Deepgram and sometimes mixed up; you can correct them.
- Anthropic is [not available everywhere](https://www.anthropic.com/supported-countries).

The earlier desktop version is in the `electron-legacy` branch.

## License

[MIT](LICENSE)
