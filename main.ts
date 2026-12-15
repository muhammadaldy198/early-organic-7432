// Entrypoint for the Dec 15 six-hour paper sprint bot.
// The harness speaks newline-delimited JSON on stdin: a hello line first,
// then batch lines, then done. Each batch gets exactly one reply line on
// stdout carrying that batch's seq and the orders the strategy chose.
// A strategy error on one batch answers with no orders, never a crash:
// the reply for that slot still has to reach the harness.
import { createInterface } from 'node:readline';
import { Strategy } from './strategy.ts';

let bot: Strategy | null = null;

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

lines.on('line', (raw: string) => {
  const text = raw.trim();
  if (!text) return;
  let msg: any;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.type === 'hello') {
    bot = new Strategy(msg);
    return;
  }
  if (msg.type === 'done') {
    lines.close();
    return;
  }
  if (msg.type === 'batch') {
    let orders: unknown[] = [];
    try {
      orders = bot ? (bot.onBatch(msg) ?? []) : [];
    } catch {
      orders = [];
    }
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
  }
});
