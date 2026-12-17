import type { AnswerBody, DismissBody, InputBody, TranscribeReply, ViewCallBody } from '@ajit/protocol';

// What the page sends back. The server refuses a POST without its content
// type: that, with the Origin check, is what keeps other pages out.

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export async function sendInput(body: InputBody): Promise<void> {
	await fetch('/input', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
}

/** Whether the answer settled the prompt: false if it was gone or refuses a spoken answer. */
export async function sendAnswer(body: AnswerBody): Promise<boolean> {
	const reply = await fetch('/answer', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
	return reply.status !== 409;
}

export async function sendDismiss(body: DismissBody): Promise<void> {
	await fetch('/dismiss', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
}

/** A view's call, or its closing of one, forwarded for its frame. */
export async function sendViewCall(body: ViewCallBody): Promise<void> {
	await fetch('/view-call', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
}

export async function transcribe(wav: Blob): Promise<TranscribeReply> {
	const reply = await fetch('/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
	return (await reply.json()) as TranscribeReply;
}
