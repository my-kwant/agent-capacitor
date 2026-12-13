import OpenAI from 'openai';
import type { CallOptions, Message, Model, Reply, ToolCall } from './agent.ts';

type OpenAIMessage = OpenAI.Chat.ChatCompletionMessageParam;
type OpenAIToolCall = OpenAI.Chat.ChatCompletionMessageToolCall;

/** a-jit's messages in the OpenAI shape, which strict endpoints (Claude's among them) require. */
function toOpenAI(messages: Message[]): OpenAIMessage[] {
  return messages.map((message): OpenAIMessage => {
    if (message.role !== 'assistant') {
      return message;
    }
    const toolCalls = message.tool_calls ?? [];
    if (toolCalls.length === 0) {
      return { role: 'assistant', content: message.content ?? '' };
    }
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: toolCalls.map((call) => toOpenAIToolCall(call)),
    };
  });
}

/** The provider's own tool call if we kept it, so fields a-jit doesn't know survive; otherwise one rebuilt. */
function toOpenAIToolCall(call: ToolCall): OpenAIToolCall {
  const original = call.raw as OpenAIToolCall | undefined;
  if (original) {
    return original;
  }
  return { id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } };
}

/** Any OpenAI-compatible endpoint: Strata, LM Studio, OpenRouter, Claude's API. */
export function openaiModel(baseURL: string, apiKey: string, model: string, { timeoutMs = 180_000 } = {}): Model {
  // The client's own default waits 10 minutes and retries twice, so a request
  // the server drops hung a turn for half an hour. A reply of max_tokens takes
  // well under 3 minutes at any speed a-jit is used at.
  const client = new OpenAI({ baseURL, apiKey, timeout: timeoutMs, maxRetries: 1 });
  return {
    async complete(_agent, messages, specs, options: CallOptions = {}) {
      const tools = specs.map((spec) => ({ type: 'function' as const, function: spec }));
      const body: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
        model,
        messages: toOpenAI(messages),
        tools,
        max_tokens: options.maxTokens ?? 4096,
      };
      if (options.reasoning) {
        body.reasoning_effort = options.reasoning as any;
      }
      if (options.temperature !== undefined) {
        body.temperature = options.temperature;
      }
      const response = await client.chat.completions.create(body);

      const message = response.choices[0]?.message;
      if (!message) {
        throw new Error('The model sent no reply.');
      }

      const toolCalls: ToolCall[] = [];
      for (const call of message.tool_calls ?? []) {
        if (call.type === 'function') {
          toolCalls.push({ id: call.id, name: call.function.name, arguments: call.function.arguments, raw: call });
        }
      }

      const reply: Reply = { content: message.content ?? null };
      if (toolCalls.length > 0) {
        reply.tool_calls = toolCalls;
      }
      if (response.usage) {
        reply.usage = { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens };
      }
      return reply;
    },
  };
}
