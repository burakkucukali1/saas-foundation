import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_MESSAGE_BYTES } from '../src/envelope.ts';

describe('the broker settings', () => {
  it('limit messages to the size that the relay and the consumers allow', () => {
    const file = path.join(
      import.meta.dirname,
      ...['..', '..', '..', 'infra', 'rabbitmq', 'rabbitmq.conf'],
    );
    const limit = /^max_message_size = (\d+)$/m.exec(readFileSync(file, 'utf8'))?.[1];
    expect(Number(limit)).toBe(MAX_MESSAGE_BYTES);
  });
});
