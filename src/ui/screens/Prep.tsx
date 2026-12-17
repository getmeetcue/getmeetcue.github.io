import { useEffect, useRef, useState } from 'react';
import type { Language, MeetingType, SettingsView } from '../../shared/types';
import {
  Chip,
  DropZone,
  pasteInto,
  pickFiles,
  Problems,
  SlowFiles,
  useAttachments,
  useIntake,
} from '../components/attachments';
import { ThemeMenu } from '../components/ThemeMenu';
import { Button, Icon, IconButton, Segmented } from '../components/ui';
import { locale, t } from '../i18n';

const ISSUES = 'https://github.com/getmeetcue/getmeetcue.github.io/issues';

export interface PrepValues {
  language: Language;
  meetingType: MeetingType;
  context: string;
  file: File | null;
  devSilenceSec?: number;
}

export function Prep(p: {
  settings: SettingsView;
  starting: boolean;
  onStart: (v: PrepValues) => void;
  onHistory: () => void;
  onSettings: () => void;
  onSoundHelp: () => void;
}) {
  const [language, setLanguage] = useState(p.settings.language);
  const [meetingType, setMeetingType] = useState<MeetingType>('call');
  const [silence, setSilence] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  // Uncontrolled: React does not touch the text on each keystroke, however long it is.
  const context = useRef<HTMLTextAreaElement>(null);
  const timer = useRef(0);
  const files = useAttachments(null);
  const intake = useIntake(null, true);

  const saveContext = () => {
    clearTimeout(timer.current);
    if (context.current) void window.api.saveSettings({ context: context.current.value });
  };
  useEffect(() => {
    const area = context.current;
    return () => {
      clearTimeout(timer.current);
      if (area) void window.api.saveSettings({ context: area.value });
    };
  }, []);

  return (
    <main className="mx-auto flex h-full max-w-3xl flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label={t('language')}
          value={language}
          options={[
            { value: 'ru', label: 'RU' },
            { value: 'en', label: 'EN' },
          ]}
          onChange={(v) => {
            setLanguage(v);
            void window.api.saveSettings({ language: v });
          }}
        />
        <Segmented
          label={t('meetingType')}
          value={meetingType}
          options={[
            { value: 'interview', label: t('interview') },
            { value: 'call', label: t('call') },
          ]}
          onChange={setMeetingType}
        />
        <div className="ml-auto flex">
          <ThemeMenu />
          <IconButton label={t('history')} onClick={p.onHistory}>
            <Icon name="history" />
          </IconButton>
          <IconButton label={t('settings')} onClick={p.onSettings}>
            <Icon name="settings" />
          </IconButton>
        </div>
      </div>
      <DropZone intake={intake} className="flex min-h-0 flex-1 flex-col gap-2">
        <label className="flex min-h-0 flex-1 flex-col gap-1.5">
          <span className="text-sm font-medium">{t('context')}</span>
          <textarea
            ref={context}
            rows={10}
            spellCheck={false}
            defaultValue={p.settings.context}
            placeholder={t('contextPlaceholder')}
            onPaste={pasteInto(intake)}
            onChange={() => {
              clearTimeout(timer.current);
              timer.current = window.setTimeout(saveContext, 600);
            }}
            className="min-h-60 flex-1 resize-none rounded-xl border border-line bg-panel p-4"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="flex items-center gap-1.5"
            disabled={intake.busy}
            onClick={() => pickFiles(intake)}
          >
            <Icon name="clip" size={16} />
            {t(intake.busy ? 'preparingFile' : 'attach')}
          </Button>
          {files.map((a) => (
            <Chip key={a.id} a={a} onRemove={() => void window.api.removeAttachment(a.id)} />
          ))}
        </div>
        <Problems intake={intake} />
        <SlowFiles items={files} />
      </DropZone>
      {p.settings.devMode && (
        <div className="text-xs text-muted">
          <label>
            {t('devFile')}{' '}
            <input
              type="file"
              accept="audio/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <label className="ml-6">
            {t('devSilence')}{' '}
            <input
              type="number"
              min={0}
              value={silence}
              onChange={(e) => setSilence(Number(e.target.value))}
              className="w-14 rounded border border-line bg-panel px-1"
            />
          </label>
        </div>
      )}
      <div className="flex flex-col items-center gap-2 pb-2">
        <button
          type="button"
          aria-label={t('start')}
          disabled={p.starting || intake.busy}
          onClick={() =>
            p.onStart({
              language,
              meetingType,
              context: context.current?.value ?? '',
              file,
              devSilenceSec: silence || undefined,
            })
          }
          className="flex size-20 items-center justify-center rounded-full bg-accent text-on-accent transition-transform hover:scale-105 disabled:opacity-60 motion-reduce:transition-none"
        >
          <Icon name="mic" size={34} />
        </button>
        <span className="text-sm text-muted">{t(p.starting ? 'starting' : 'start')}</span>
        <p className="flex flex-wrap justify-center gap-x-4 gap-y-1 pt-1 text-xs text-muted">
          <span className="font-semibold">MeetCue Beta</span>
          <button type="button" className="underline" onClick={p.onSoundHelp}>
            {t('soundHelp')}
          </button>
          <a href={locale === 'ru' ? '../ru/' : '../'} className="underline">
            {t('about')}
          </a>
          <a href={ISSUES} target="_blank" rel="noreferrer" className="underline">
            {t('report')}
          </a>
        </p>
      </div>
    </main>
  );
}
