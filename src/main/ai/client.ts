import Anthropic, { toFile } from '@anthropic-ai/sdk';
import { CONFIG } from '../../shared/config';
import type { ErrorCode, Language, MeetingType, SessionSummary } from '../../shared/types';
import { log } from '../logger';
import { type Block, type Turn, withPrefix } from './fileBlocks';
import {
  contextBlock,
  DETECT_SYSTEM,
  DIGEST_SYSTEM,
  ENDED_SYSTEM,
  finalSystem,
  LANG,
  SUMMARY_SYSTEM,
  systemPrompt,
} from './prompts';

export class AiError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

function toAiError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  let code: ErrorCode = 'unknown';
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    code = 'invalid_key';
  else if (e instanceof Anthropic.RateLimitError) code = 'rate_limit';
  else if (e instanceof Anthropic.APIConnectionError) code = 'network';
  else if (e instanceof Anthropic.APIError && e.status === 529) code = 'overloaded';
  else if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message))
    code = 'billing';
  else if (
    (e instanceof Anthropic.BadRequestError || e instanceof Anthropic.NotFoundError) &&
    /\b(image|document|pdf|file)/i.test(e.message)
  )
    code = 'bad_file';
  else if (e instanceof Anthropic.APIError && (e.status ?? 0) >= 500) code = 'overloaded';
  // Error messages may echo the request, so only the type and status are logged.
  log('ai_error', { code, status: e instanceof Anthropic.APIError ? e.status : undefined });
  return new AiError(code);
}

export interface PromptBase {
  meetingType: MeetingType;
  language: Language;
  context: string;
}

export class AiClient {
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey,
      baseURL: process.env.MEETCUE_ANTHROPIC_URL ?? 'https://api.anthropic.com',
      maxRetries: 1,
      timeout: 30_000,
    });
  }

  async verify(): Promise<void> {
    try {
      await this.client.models.retrieve(CONFIG.models.assistant);
    } catch (e) {
      throw toAiError(e);
    }
  }

  /** The cached prefix. It must be byte-identical for every call in a session. */
  private system(base: PromptBase): Anthropic.Beta.BetaTextBlockParam[] {
    return [
      { type: 'text', text: systemPrompt(base.meetingType, base.language) },
      {
        type: 'text',
        text: contextBlock(base.context),
        // Hints can be more than 5 minutes apart, so the default TTL would keep missing.
        cache_control: { type: 'ephemeral', ttl: '1h' },
      },
    ];
  }

  /** Fills the prompt cache so that the first hint is fast. Also reveals a bad key early. */
  async warmUp(base: PromptBase, files: Block[] = []): Promise<void> {
    try {
      await this.client.beta.messages.create({
        model: CONFIG.models.assistant,
        max_tokens: 0,
        thinking: { type: 'between_tools' },
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: this.system(base),
        messages: withPrefix(files, [{ role: 'user', content: '.' }]),
      });
    } catch (e) {
      throw toAiError(e);
    }
  }

  /** Streams a reply. Thinking is off: time to the first word is what matters. */
  async stream(
    base: PromptBase,
    turns: Turn[],
    onText: (full: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const started = Date.now();
    let text = '';
    let firstMs = 0;
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: CONFIG.models.assistant,
          max_tokens: 2000,
          thinking: { type: 'between_tools' },
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: this.system(base),
          messages: turns,
        },
        { signal },
      );
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
          firstMs ||= Date.now() - started;
          text += ev.delta.text;
          onText(text);
        }
      }
      const msg = await stream.finalMessage();
      log('ai_stream', {
        firstMs,
        totalMs: Date.now() - started,
        cacheRead: msg.usage.cache_read_input_tokens,
        input: msg.usage.input_tokens,
        output: msg.usage.output_tokens,
        stop: msg.stop_reason,
      });
      if (msg.stop_reason === 'refusal') throw new AiError('refusal');
      return text;
    } catch (e) {
      throw toAiError(e);
    }
  }

  /** Returns the id to refer to the file by. */
  async uploadFile(name: string, mime: string, data: Buffer): Promise<string> {
    const r = await this.client.files.upload(
      {
        file: await toFile(data, name, { type: mime }),
        expires_in_seconds: CONFIG.attachments.uploadExpirySec,
      },
      { timeout: 120_000 },
    );
    return r.id;
  }

  async deleteFile(id: string): Promise<void> {
    await this.client.files.delete(id);
  }

  /** A summary of a file, for hints. */
  async digest(file: Block[], language: Language): Promise<string> {
    try {
      const r = await this.client.beta.messages.create(
        {
          model: CONFIG.models.assistant,
          max_tokens: 4000,
          thinking: { type: 'between_tools' },
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: DIGEST_SYSTEM,
          messages: [
            {
              role: 'user',
              content: [
                ...file,
                { type: 'text', text: `Condense this file in ${LANG[language]}.` },
              ],
            },
          ],
        },
        { timeout: 120_000 },
      );
      const text = r.content
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('')
        .trim();
      if (r.stop_reason !== 'end_turn' || !text) throw new AiError('unknown');
      return text;
    } catch (e) {
      throw toAiError(e);
    }
  }

  async needsResponse(transcript: string, phrase: string): Promise<boolean> {
    const out = await this.json<{ needs_response: boolean }>(
      CONFIG.models.fast,
      400,
      DETECT_SYSTEM,
      `${transcript}\n\nLast phrase by THEM: <phrase>${phrase}</phrase>`,
      {
        needs_response: { type: 'boolean' },
        question_summary: { type: 'string' },
      },
    );
    return out.needs_response;
  }

  async meetingEnded(transcript: string): Promise<{ ended: boolean; confidence: number }> {
    const r = await this.json<{ meeting_ended: boolean; confidence: number }>(
      CONFIG.models.fast,
      400,
      ENDED_SYSTEM,
      `<transcript>\n${transcript}\n</transcript>`,
      { meeting_ended: { type: 'boolean' }, confidence: { type: 'number' } },
    );
    return { ended: r.meeting_ended, confidence: r.confidence };
  }

  async updateSummary(previous: string, addition: string): Promise<string> {
    try {
      const r = await this.client.messages.create({
        model: CONFIG.models.fast,
        max_tokens: 2000,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low' },
        system: SUMMARY_SYSTEM,
        messages: [
          {
            role: 'user',
            content: `<summary>\n${previous || '(empty)'}\n</summary>\n\n<new_part>\n${addition}\n</new_part>`,
          },
        ],
      });
      const text = r.content
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('')
        .trim();
      if (r.stop_reason !== 'end_turn' || !text) throw new AiError('unknown');
      return text;
    } catch (e) {
      throw toAiError(e);
    }
  }

  async finalSummary(
    language: Language,
    context: string,
    transcript: string,
  ): Promise<{ title: string; summary: SessionSummary }> {
    const list = { type: 'array', items: { type: 'string' } };
    const r = await this.json<{ title: string; bullets: string[]; action_items: string[] }>(
      CONFIG.models.assistant,
      8000,
      finalSystem(language),
      `${contextBlock(context)}\n\n${transcript}`,
      { title: { type: 'string' }, bullets: list, action_items: list },
    );
    return { title: r.title, summary: { bullets: r.bullets, actionItems: r.action_items } };
  }

  private async json<T>(
    model: string,
    maxTokens: number,
    system: string,
    content: string,
    properties: Record<string, unknown>,
  ): Promise<T> {
    try {
      const r = await this.client.messages.create(
        {
          model,
          max_tokens: maxTokens,
          ...(model === CONFIG.models.fast ? { thinking: { type: 'disabled' as const } } : {}),
          output_config: {
            effort: 'low',
            format: {
              type: 'json_schema',
              schema: {
                type: 'object',
                properties,
                required: Object.keys(properties),
                additionalProperties: false,
              },
            },
          },
          system,
          messages: [{ role: 'user', content }],
        },
        // A live decision is worthless after a few seconds; a write-up can take a while.
        model === CONFIG.models.fast ? { timeout: 5000, maxRetries: 0 } : { timeout: 120_000 },
      );
      if (r.stop_reason === 'refusal') throw new AiError('refusal');
      const text = r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      return JSON.parse(text) as T;
    } catch (e) {
      throw toAiError(e);
    }
  }
}
