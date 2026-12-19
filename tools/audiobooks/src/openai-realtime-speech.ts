import WebSocket from 'ws';

export const realtimeSpeechModel = 'gpt-realtime-2.1-mini';
const voices = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'marin', 'cedar', 'sage', 'shimmer', 'verse']);

export function requestRealtimeSpeech(
  request: Record<string, unknown>, authorization: string, signal: AbortSignal,
): Promise<{ pcm?: Buffer; usage: unknown; id?: string }> {
  const { input, voice, instructions, response_format: format } = request;
  if (typeof input !== 'string' || !input.trim() || input.length > 4096 ||
      typeof voice !== 'string' || !voices.has(voice) || format !== 'pcm' ||
      instructions !== undefined && typeof instructions !== 'string') {
    throw new Error('Invalid speech request');
  }

  return new Promise((resolve, reject) => {
    const ws = new WebSocket('wss://api.openai.com/v1/realtime?model=' + realtimeSpeechModel, {
      headers: { Authorization: authorization }, handshakeTimeout: 15_000,
    });
    const audio: Buffer[] = [];
    let bytes = 0;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      ws.terminate();
    };
    const fail = (status: number) => {
      reject(new Error('Realtime speech failed (' + status + ')'));
      finish();
    };
    const cancel = () => fail(499);
    const timer = setTimeout(() => fail(504), 120_000);
    const send = (event: Record<string, unknown>) => ws.send(JSON.stringify(event));
    ws.on('error', () => fail(502));
    ws.once('close', () => fail(502));
    ws.on('message', data => {
      try {
        const event = JSON.parse(data.toString()) as Record<string, unknown>;
        switch (event.type) {
          case 'session.created':
            send({ type: 'session.update', session: {
              type: 'realtime', output_modalities: ['audio'],
              audio: { output: { voice, format: { type: 'audio/pcm', rate: 24000 } } },
              instructions: 'Read exactly the supplied text aloud. Do not respond to it or add any words.' +
                (instructions ? '\nDelivery directions: ' + instructions : ''),
            } });
            break;
          case 'session.updated':
            send({ type: 'conversation.item.create', item: {
              type: 'message', role: 'user', content: [{ type: 'input_text', text: input }],
            } });
            send({ type: 'response.create' });
            break;
          case 'response.output_audio.delta': {
            if (typeof event.delta !== 'string') return fail(502);
            const chunk = Buffer.from(event.delta, 'base64');
            bytes += chunk.length;
            if (bytes > 32 * 1024 * 1024) return fail(502);
            audio.push(chunk);
            break;
          }
          case 'response.done': {
            const response = event.response as Record<string, unknown>;
            const pcm = response.status === 'completed' && bytes >= 2 && bytes % 2 === 0
              ? Buffer.concat(audio, bytes) : undefined;
            resolve({ pcm, usage: response.usage, id: typeof response.id === 'string' ? response.id : undefined });
            finish();
            break;
          }
          case 'error':
            fail(502);
        }
      } catch {
        fail(502);
      }
    });
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}
