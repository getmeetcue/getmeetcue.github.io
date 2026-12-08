import { contextBridge, ipcRenderer } from 'electron';
import type { Api, AppEvent } from '../shared/types';

const call = <K extends keyof Api>(channel: string) =>
  ((...args: unknown[]) => ipcRenderer.invoke(channel, ...args)) as unknown as Api[K];

const api: Api = {
  getSettings: call<'getSettings'>('settings:get'),
  saveSettings: call<'saveSettings'>('settings:save'),
  setSecret: call<'setSecret'>('secret:set'),
  verifySecret: call<'verifySecret'>('secret:verify'),
  requestMic: call<'requestMic'>('mic:request'),
  prepareSystemAudio: call<'prepareSystemAudio'>('system-audio:prepare'),
  openPrivacySettings: call<'openPrivacySettings'>('privacy:open'),
  startSession: call<'startSession'>('session:start'),
  stopSession: call<'stopSession'>('session:stop'),
  resumeSession: call<'resumeSession'>('session:resume'),
  keepRecording: call<'keepRecording'>('auto-end:keep'),
  endNow: call<'endNow'>('auto-end:now'),
  sendAudio: (source, pcm) => ipcRenderer.send('audio', source, pcm),
  ask: call<'ask'>('chat:ask'),
  selectionAction: call<'selectionAction'>('chat:selection'),
  renameSpeaker: call<'renameSpeaker'>('speaker:rename'),
  setSpeaker: call<'setSpeaker'>('speaker:set'),
  addAttachment: call<'addAttachment'>('attachment:add'),
  listAttachments: call<'listAttachments'>('attachment:list'),
  updateAttachment: call<'updateAttachment'>('attachment:update'),
  removeAttachment: call<'removeAttachment'>('attachment:remove'),
  previewAttachment: call<'previewAttachment'>('attachment:preview'),
  openAttachment: call<'openAttachment'>('attachment:open'),
  listSessions: call<'listSessions'>('history:list'),
  getSession: call<'getSession'>('history:get'),
  deleteSession: call<'deleteSession'>('history:delete'),
  exportSession: call<'exportSession'>('history:export'),
  summarizeSession: call<'summarizeSession'>('history:summarize'),
  saveAudioTest: call<'saveAudioTest'>('audio-test:save'),
  onEvent: (cb) => {
    const listener = (_e: unknown, event: AppEvent) => cb(event);
    ipcRenderer.on('event', listener);
    return () => ipcRenderer.removeListener('event', listener);
  },
};

contextBridge.exposeInMainWorld('api', api);
