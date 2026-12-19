import { summarizeMessages } from '../src/lib/messageSummary';
import { missingSent, type SentLedger } from '../src/lib/sentLedger';
import { TranscriptCache } from '../src/lib/transcriptCache';
import { reconcileTranscriptAppend, reconcileTranscriptTail } from '../src/lib/transcriptReconciliation';
import type { ChatMessage } from '../src/types';

// Run with `bun scripts/benchmark-transcript.ts`. CPU only: no network, React, or provider.
const message = (index: number): ChatMessage => {
  const text = `Synthetic message ${index}`;
  return {
    id: `e${index}`, role: index % 2 ? 'assistant' : 'user', text, completed: true,
    parts: [{ id: `${index}-text`, type: 'text', text }],
  };
};
const history = Array.from({ length: 10_000 }, (_, i) => message(i));
const pending = new Set<string>();
const ledger: SentLedger = new Map([['chat', [{ id: 'sent', text: history.at(-2)!.text, at: 1000 }]]]);
const cache = new TranscriptCache(() => pending);
cache.set('chat', history);
const run = (label: string, operation: () => number) => {
  const samples = [];
  let checksum = 0;
  for (let round = 0; round < 8; round++) {
    const start = performance.now();
    let count = 0;
    do {
      for (let i = 0; i < 16; i++) checksum += operation();
      count += 16;
    } while (performance.now() - start < 100);
    if (round) samples.push((performance.now() - start) * 1000 / count);
  }
  if (!checksum) throw new Error(`Missing result for ${label}`);
  console.log(`${label}: ${samples.sort((a, b) => a - b)[3].toFixed(3)} us/op (median)`);
};

run('Idle delta + cache + preview + delivery check', () => {
  const { messages } = reconcileTranscriptAppend(history, [], pending);
  cache.set('chat', messages);
  const summary = summarizeMessages(messages, { complete: false });
  return summary.preview.length + missingSent(ledger, 'chat', messages, pending, 20000).length;
});
run('Fresh 40-message tail with unchanged content', () =>
  reconcileTranscriptTail(history, Array.from({ length: 40 }, (_, i) => message(9960 + i)), pending).messages.length);
run('Append a new reply', () =>
  reconcileTranscriptAppend(history, [message(10000), message(10001)], pending).messages.length);
