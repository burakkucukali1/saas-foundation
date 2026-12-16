import { describe, expect, it } from 'vitest';
import { logsArgs } from '../src/infra/logs-args.ts';

describe('infra:logs arguments', () => {
  it('prints the last 200 lines of every container by default', () => {
    expect(logsArgs([])).toEqual(['logs', '--no-color', '--timestamps', '--tail', '200']);
  });

  it('prints every line of the named containers with --full', () => {
    expect(logsArgs(['--full', 'loki', 'otel-collector'])).toEqual([
      'logs',
      '--no-color',
      '--timestamps',
      'loki',
      'otel-collector',
    ]);
  });

  it('keeps the tail for named containers without --full, in any order of the arguments', () => {
    expect(logsArgs(['loki'])).toEqual([
      'logs',
      '--no-color',
      '--timestamps',
      '--tail',
      '200',
      'loki',
    ]);
    expect(logsArgs(['loki', '--full'])).toEqual(logsArgs(['--full', 'loki']));
    expect(logsArgs(['--full'])).toEqual(['logs', '--no-color', '--timestamps']);
  });

  it('refuses anything that is not a service name, so no option reaches Compose', () => {
    expect(() => logsArgs(['--since=1h'])).toThrow('Not a service name: --since=1h');
    for (const arg of ['loki;rm', '-f', '--follow', '', 'Loki', 'a'.repeat(64)]) {
      expect(() => logsArgs([arg]), arg).toThrow('Not a service name');
    }
  });
});
