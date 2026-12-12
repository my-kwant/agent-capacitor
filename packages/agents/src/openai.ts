import OpenAI from 'openai';
import type { CallOptions, Message, Model } from './agent.ts';

/** a-jit's messages in the OpenAI shape, which strict endpoints (Claude's among them) require. */
function toOpenAI(messages: Message[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  return messages.map((m) =>
    m.role === 'assistant' && m.tool_calls?.length
      ? {
          role: 'assistant',
          content: m.content,
          tool_calls: m.tool_calls.map(
            (c) => (c.raw as OpenAI.Chat.ChatCompletionMessageToolCall | undefined) ?? { id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments || '{}' } },
          ),
        }
      : m.role === 'assistant'
        ? { role: 'assistant', content: m.content ?? '' }
        : m,
  );
}

/** Any OpenAI-compatible endpoint: Strata, LM Studio, OpenRouter, Claude's API. */
export function openaiModel(baseURL: string, apiKey: string, model: string, { timeoutMs = 180_000 } = {}): Model {
  // The client's own default waits 10 minutes and retries twice, so a request
  // the server drops hung a turn for half an hour. A reply of max_tokens takes
  // well under 3 minutes at any speed a-jit is used at.
  const client = new OpenAI({ baseURL, apiKey, timeout: timeoutMs, maxRetries: 1 });
  return {
    async complete(_agent, messages, specs, options: CallOptions = {}) {
      const tools = specs.map((t) => ({ type: 'function' as const, function: t }));
      const response = await client.chat.completions.create({
        model,
        messages: toOpenAI(messages),
        tools,
        max_tokens: options.maxTokens ?? 4096,
        ...(options.reasoning ? { reasoning_effort: options.reasoning as any } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      });
      const reply = response.choices[0]?.message;
      if (!reply) throw new Error('The model sent no reply.');
      const calls = (reply.tool_calls ?? []).flatMap((c) => (c.type === 'function' ? [{ id: c.id, name: c.function.name, arguments: c.function.arguments, raw: c }] : []));
      const usage = response.usage ? { usage: { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens } } : {};
      return { content: reply.content ?? null, ...(calls.length ? { tool_calls: calls } : {}), ...usage };
    },
  };
}
