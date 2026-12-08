import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { classifySuggestion, parseCard } from '../../shared/card';
import { CONFIG } from '../../shared/config';
import { speakerIds } from '../../shared/speakers';
import type {
  AppEvent,
  AutoEndReason,
  EndReason,
  SelectionAction,
  SelectionFragment,
  SessionMeta,
  Source,
  Speaker,
  StartConfig,
  Utterance,
} from '../../shared/types';
import { AiClient, AiError, type PromptBase } from '../ai/client';
import type { Turn } from '../ai/fileBlocks';
import {
  buildTranscript,
  EMPTY_SUMMARY,
  formatLines,
  speakerTag,
  toSummarize,
} from '../ai/context';
import { quickVerdict } from '../ai/detector';
import { answerTask, suggestTask } from '../ai/prompts';
import { LatestQueue } from '../ai/queue';
import { log } from '../logger';
import type { SessionStore } from '../storage/sessions';
import { WavWriter } from '../storage/wav';
import { Diarizer } from '../speakers/diarizer';
import type { VoiceEmbedder } from '../speakers/embedder';
import type {
  SttSegment,
  SttWord,
  TranscriptionProvider,
  TranscriptionProviderFactory,
} from '../stt/provider';
import { UtteranceAssembler } from './assembler';
import { AutoEnd, type AutoEndOptions } from './autoEnd';
import { SessionChat } from './chat';
import { EchoFilter, SoundLog } from './echo';
import { SessionFiles } from './files';

export interface ControllerDeps {
  store: SessionStore;
  ai: AiClient;
  sttKey: string;
  createProvider: TranscriptionProviderFactory;
  emit: (e: AppEvent) => void;
  /** Where to save audio, or null not to. */
  audioDir: string | null;
  /** Tells voices apart. Null: rely on speech recognition. 'off': everyone is "them". */
  voices: VoiceEmbedder | null | 'off';
  autoEnd: AutoEndOptions;
  /** The call seems to be over, and nobody has objected. */
  onAutoEnd: (reason: AutoEndReason) => void;
}

interface Stream {
  provider: TranscriptionProvider;
  assembler: UtteranceAssembler;
  wav: WavWriter | null;
}

const textOf = (said: Utterance[]) => said.map((u) => u.text).join(' ');

/** One live call: audio in, transcript and hints out. */
export class SessionController {
  readonly meta: SessionMeta;
  private startedAt = Date.now();
  /** Time in the session when the current run of recording began. */
  private baseMs = 0;
  /** End of the last recognized word. */
  private lastWordMs = 0;
  private autoEnd: AutoEnd | null = null;
  private readonly connected = new Set<Source>();
  private readonly streams = new Map<Source, Stream>();
  private readonly base: PromptBase;
  private readonly utterances: Utterance[] = [];
  readonly files: SessionFiles;
  private readonly chat: SessionChat;
  private echo: EchoFilter | null = null;
  private theirSound = new SoundLog();
  private summary = EMPTY_SUMMARY;
  private readonly queue = new LatestQueue<Utterance[]>((t) => this.suggest(t));
  private readonly diarizer: Diarizer | null;
  private speakers: Speaker[] = [];
  private abort = new AbortController();
  private timers: NodeJS.Timeout[] = [];
  /** Finished phrases by the other side that have not been checked yet. */
  private unchecked: Utterance[] = [];
  private debounce: NodeJS.Timeout | null = null;
  private summarizing = false;

  constructor(
    private config: StartConfig,
    private readonly d: ControllerDeps,
  ) {
    this.base = {
      meetingType: config.meetingType,
      language: config.language,
      context: config.context,
    };
    this.meta = d.store.create(config);
    this.files = new SessionFiles(
      { ...d, upload: true, onProblem: () => this.reportAi(new AiError('bad_file')) },
      this.meta.id,
      config.language,
    );
    this.chat = new SessionChat(d, this.meta.id, this.base, this.files);
    this.diarizer = d.voices === 'off' ? null : this.createDiarizer(d.voices);
    if (d.audioDir) mkdirSync(d.audioDir, { recursive: true });
  }

  start(): void {
    this.autoEnd = new AutoEnd(this.d.autoEnd, {
      isOver: () => this.isOver(),
      onCountdown: (reason, endsAt) =>
        this.d.emit({
          type: 'auto-end',
          reason,
          endsAt,
          silenceSec: Math.round((this.d.autoEnd.silenceMs ?? 0) / 1000),
        }),
      onCancel: () => this.d.emit({ type: 'auto-end-cancelled' }),
      onEnd: (reason) => this.d.onAutoEnd(reason),
    });
    for (const source of this.config.sources) this.streams.set(source, this.openStream(source));
    for (const s of this.streams.values()) s.provider.start();
    this.timers.push(
      setInterval(() => this.d.store.touch(this.meta.id, this.now()), 3000),
      setInterval(() => void this.refreshSummary(), CONFIG.context.summarizeEveryMs),
    );
    void this.filesChanged();
    log('session_start', { sources: this.config.sources.join(), language: this.config.language });
  }

  /** Prepares the files in the context, and the cache with them, for the next hint. */
  async filesChanged(): Promise<void> {
    const warm = async () => {
      const files = await this.files.context(CONFIG.attachments.questionWaitMs);
      if (!this.abort.signal.aborted) await this.d.ai.warmUp(this.base, files);
    };
    try {
      await warm();
      if (await this.files.makeDigests()) await warm();
    } catch (e) {
      this.reportAi(e);
    }
  }

  audio(source: Source, pcm: Buffer): void {
    const s = this.streams.get(source);
    if (source === 'them') {
      this.theirSound.add(pcm);
      this.diarizer?.audio(pcm);
    }
    s?.wav?.write(pcm);
    s?.provider.sendAudio(pcm);
  }

  async ask(
    question: string,
    quote: string | null,
    files: { id: string; inContext: boolean }[],
  ): Promise<void> {
    const history = this.history();
    const tMs = this.now();
    const ids = files.map((f) => f.id);
    const item = this.chat.create({
      kind: 'question',
      tMs,
      text: question,
      quote,
      status: 'done',
      attachments: ids.length ? ids : null,
    });
    for (const f of files)
      this.d.store.updateAttachment(f.id, { inContext: f.inContext, chatId: item.id });
    this.chat.put(item);
    if (ids.length) this.d.emit({ type: 'attachments', sessionId: this.meta.id });
    if (files.some((f) => f.inContext)) void this.filesChanged();
    // Files for the context, and nothing to ask.
    if (!question) return;

    const answer = this.chat.create({ kind: 'answer', tMs });
    this.chat.put(answer);
    const task = answerTask(this.transcript(), question, quote);
    const extra = await this.files.forQuestion(ids);
    const content = extra.length ? [...extra, { type: 'text' as const, text: task }] : task;
    await this.chat.stream(answer, [...history, { role: 'user', content }]);
  }

  select(action: SelectionAction, fragments: SelectionFragment[]): Promise<void> {
    return this.chat.select(action, fragments, this.utterances, this.now(), this.speakers);
  }

  renameSpeaker(s: Speaker): void {
    this.diarizer?.name(s.id);
    this.d.store.nameSpeaker(this.meta.id, s);
    this.speakers = this.d.store.speakers(this.meta.id);
    this.d.emit({ type: 'speakers', sessionId: this.meta.id, speakers: this.speakers });
  }

  setSpeaker(utteranceId: string, to: number | 'new'): void {
    const u = this.utterances.find((x) => x.id === utteranceId);
    if (!u || u.source !== 'them') return;
    const speaker = this.diarizer
      ? this.diarizer.manual(utteranceId, to, u.speaker)
      : to === 'new'
        ? Math.max(-1, ...speakerIds(this.utterances)) + 1
        : to;
    this.relabel(new Map([[utteranceId, speaker]]));
  }

  keepGoing(): void {
    this.autoEnd?.keepGoing();
  }

  endNow(): void {
    this.autoEnd?.endNow();
  }

  /** Goes on after `stop`, as one and the same session. Returns its length so far. */
  resume(sources: Source[], voices: ControllerDeps['voices']): number {
    const { id } = this.meta;
    const { store } = this.d;
    const saved = store.get(id)!;
    store.reopen(id);
    // It may have been edited in the history meanwhile.
    this.utterances.splice(0, this.utterances.length, ...saved.utterances);
    this.speakers = saved.speakers;
    this.config = { ...this.config, sources };
    this.baseMs = saved.durationMs;
    this.startedAt = Date.now() - this.baseMs;
    this.abort = new AbortController();
    this.unchecked = [];
    this.echo = null;
    this.theirSound = new SoundLog(this.baseMs);
    if (voices !== 'off') this.diarizer?.reopen(voices, this.baseMs);
    this.start();
    return this.baseMs;
  }

  async stop(reason: EndReason = 'manual'): Promise<void> {
    this.autoEnd?.stop();
    if (this.debounce) clearTimeout(this.debounce);
    this.timers.forEach(clearInterval);
    this.timers = [];
    await Promise.all([...this.streams.values()].map((s) => s.provider.stop()));
    this.echo?.flush();
    for (const s of this.streams.values()) {
      s.assembler.end(true);
      s.wav?.close();
    }
    if (this.debounce) clearTimeout(this.debounce);
    await this.diarizer?.close();
    this.queue.clear();
    this.abort.abort();
    this.streams.clear();
    this.connected.clear();
    // A session that has ended by itself is as long as what was said in it.
    const length = reason === 'manual' ? this.now() : Math.max(this.baseMs, this.lastWordMs);
    this.d.store.finish(this.meta.id, length, reason);
    log('session_stop', { utterances: this.utterances.length, reason });
  }

  private now(): number {
    return Date.now() - this.startedAt;
  }

  private openStream(source: Source): Stream {
    const speakerOf = (label: number | null) => this.diarizer?.resolve(label) ?? null;
    const assembler = new UtteranceAssembler(
      source,
      {
        onUpdate: (u) => this.d.emit({ type: 'utterance', utterance: u }),
        onRemove: (id) => this.d.emit({ type: 'utterance-removed', id }),
        onCommit: (u) => {
          this.d.store.upsertUtterance(this.meta.id, u);
          const i = this.utterances.findLastIndex((x) => x.id === u.id);
          if (i >= 0) this.utterances[i] = u;
          else this.utterances.push(u);
        },
        onEnd: (u, { words, label }) => {
          if (source !== 'them') return;
          this.unchecked.push(u);
          this.armCheck();
          this.diarizer?.phrase(u.id, words, label);
        },
      },
      speakerOf,
    );
    // With one microphone stream only, there is nothing to compare it with.
    if (source === 'me' && this.config.sources.includes('them'))
      this.echo = new EchoFilter(
        {
          interim: (s) => assembler.interim(s),
          final: (s) => assembler.final(s),
          drop: () => assembler.drop(),
          endpoint: (commit) => assembler.end(commit),
        },
        (from, to) => this.theirSound.heard(from, to),
      );
    const echo = this.echo;
    const provider = this.d.createProvider(
      {
        apiKey: this.d.sttKey,
        language: this.config.language,
        diarize: source === 'them' && !!this.diarizer,
      },
      {
        onInterim: (raw) => {
          const s = this.shifted(raw);
          this.autoEnd?.heard(s.text, false);
          if (source === 'me' && echo) return echo.interim(s);
          this.echo?.theyInterim(s);
          assembler.interim(s);
          // They are still talking: wait for the thought to end.
          if (source === 'them' && this.unchecked.length) this.armCheck();
        },
        onFinal: (raw) => {
          const s = this.shifted(raw);
          this.lastWordMs = Math.max(this.lastWordMs, s.endMs);
          this.autoEnd?.heard(s.text, true);
          if (source === 'me' && echo) return echo.final(s);
          this.echo?.theyFinal(s);
          assembler.final(s);
        },
        onEndpoint: (commit) =>
          source === 'me' && echo ? echo.endpoint(commit) : assembler.end(commit),
        onStatus: (status, error) => {
          if (source === 'them' && status === 'connected') this.diarizer?.connected();
          if (status === 'connected') this.connected.add(source);
          else this.connected.delete(source);
          this.autoEnd?.setOnline(this.connected.size === this.config.sources.length);
          this.d.emit({ type: 'stt', source, status, error });
        },
      },
    );
    const wav = this.d.audioDir
      ? new WavWriter(join(this.d.audioDir, `${this.meta.id}-${source}.wav`), this.baseMs > 0)
      : null;
    return { provider, assembler, wav };
  }

  /** Speech recognition counts from the start of the current run. */
  private shifted(s: SttSegment): SttSegment {
    const by = this.baseMs;
    if (!by) return s;
    const words = s.words.map((w) => ({ ...w, tMs: w.tMs + by, endMs: w.endMs + by }));
    return { ...s, tMs: s.tMs + by, endMs: s.endMs + by, words };
  }

  private isOver(): Promise<{ ended: boolean; confidence: number }> {
    const from = this.now() - CONFIG.autoEnd.transcriptMs;
    const recent = this.utterances.filter((u) => u.tMs >= from);
    return this.d.ai.meetingEnded(
      formatLines(recent.length ? recent : this.utterances.slice(-5), this.speakers),
    );
  }

  private transcript(): string {
    return buildTranscript(this.utterances, this.summary, this.speakers);
  }

  private createDiarizer(voices: VoiceEmbedder | null): Diarizer {
    return new Diarizer(voices, {
      onChanges: (changes) => this.relabel(changes),
      onSplit: (id, at, words, newId) => this.split(id, at, words, newId),
      onFailure: () => {
        log('voices_failed');
        this.d.emit({ type: 'diarization-degraded' });
      },
    });
  }

  private relabel(changes: Map<string, number>): void {
    const changed: Utterance[] = [];
    this.utterances.forEach((u, i) => {
      const speaker = changes.get(u.id);
      if (speaker === undefined || speaker === u.speaker) return;
      const next = { ...u, speaker };
      this.utterances[i] = next;
      changed.push(next);
    });
    this.correct(changed);
  }

  private split(id: string, at: number, words: SttWord[], newId: string): void {
    const i = this.utterances.findIndex((u) => u.id === id);
    const u = this.utterances[i];
    if (!u) return;
    const text = (ws: SttWord[]) => ws.map((w) => w.text).join(' ');
    const first = { ...u, text: text(words.slice(0, at)) };
    const second = { ...u, id: newId, tMs: words[at]!.tMs, text: text(words.slice(at)) };
    this.utterances.splice(i, 1, first, second);
    this.correct([first, { ...second, splitFrom: id }]);
  }

  private correct(changed: (Utterance & { splitFrom?: string })[]): void {
    if (!changed.length) return;
    for (const u of changed) this.d.store.upsertUtterance(this.meta.id, u);
    this.d.emit({ type: 'utterances', utterances: changed.map((u) => ({ ...u, interim: '' })) });
  }

  private armCheck(): void {
    if (this.abort.signal.aborted) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.check(), CONFIG.suggestions.debounceMs);
  }

  private async check(): Promise<void> {
    const said = this.unchecked;
    this.unchecked = [];
    const phrase = textOf(said);
    const verdict = quickVerdict(phrase);
    if (verdict === 'no') return;
    if (verdict === 'unsure') {
      try {
        const recent = formatLines(this.utterances.slice(-12), this.speakers);
        if (!(await this.d.ai.needsResponse(recent, phrase))) return;
      } catch (e) {
        return this.reportAi(e);
      }
    }
    if (!this.abort.signal.aborted) this.queue.push(said);
  }

  private async suggest(said: Utterance[]): Promise<void> {
    const titles = this.chat.items
      .filter((c) => c.kind === 'suggestion')
      .slice(-3)
      .map((c) => parseCard(c.text).title);
    const trigger = textOf(said);
    // Who it was may have been corrected since.
    const asker = this.utterances.find((u) => u.id === said.at(-1)!.id) ?? said.at(-1)!;
    const task = suggestTask(this.transcript(), speakerTag(asker, this.speakers), trigger, titles);
    const item = this.chat.create({
      kind: 'suggestion',
      tMs: this.now(),
      quote: trigger,
      fragments: said.map((u) => ({ ...u, utteranceId: u.id, start: 0 })),
    });
    const error = await this.chat.stream(item, [{ role: 'user', content: task }], {
      visible: (text) => classifySuggestion(text) === 'card',
      signal: this.abort.signal,
    });
    if (error) this.reportAi(error);
  }

  private async refreshSummary(): Promise<void> {
    const part = toSummarize(this.utterances, this.summary, this.now());
    if (this.summarizing || !part.length) return;
    this.summarizing = true;
    try {
      const text = await this.d.ai.updateSummary(
        this.summary.text,
        formatLines(part, this.speakers),
      );
      this.summary = { text, covered: this.summary.covered + part.length };
    } catch {
      // not covered yet, so it stays verbatim; the next tick retries
    } finally {
      this.summarizing = false;
    }
  }

  /** Earlier typed questions with their answers, as strictly alternating turns. */
  private history(): Turn[] {
    const turns: Turn[] = [];
    // Other cards may sit between a question and its answer.
    const typed = this.chat.items.filter((c) => c.kind === 'question' || c.kind === 'answer');
    typed.forEach((c, i) => {
      const a = typed[i + 1];
      if (c.kind !== 'question' || a?.kind !== 'answer' || a.status !== 'done' || !a.text) return;
      turns.push(
        { role: 'user', content: (c.quote ? `> ${c.quote}\n` : '') + c.text },
        { role: 'assistant', content: a.text },
      );
    });
    return turns.slice(-CONFIG.context.chatTurns);
  }

  private reportAi(e: unknown): void {
    if (this.abort.signal.aborted) return;
    this.d.emit({ type: 'ai-error', error: e instanceof AiError ? e.code : 'unknown' });
  }
}
