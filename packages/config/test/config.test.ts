import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { booleanFlag, ConfigError, loadConfig, loadConfigOrExit, port } from '../src/index.ts';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'start-service.ts');

function startService(env: Record<string, string>) {
  // Only the variables under test plus PATH, so the developer's environment cannot leak in.
  return spawnSync(process.execPath, [FIXTURE], {
    env: { PATH: process.env['PATH'] ?? '', ...env },
    encoding: 'utf8',
    timeout: 10_000,
  });
}

describe('loadConfig', () => {
  const schema = z.object({
    HTTP_PORT: port(),
    FEATURE_ENABLED: booleanFlag(),
    LOG_LEVEL: z.enum(['info', 'debug']).default('info'),
  });

  it('parses and converts valid variables and applies defaults', () => {
    expect(loadConfig(schema, { HTTP_PORT: '3000', FEATURE_ENABLED: 'false' })).toEqual({
      HTTP_PORT: 3000,
      FEATURE_ENABLED: false,
      LOG_LEVEL: 'info',
    });
  });

  it('reports every invalid or missing variable by name', () => {
    expect.assertions(2);
    try {
      loadConfig(schema, { HTTP_PORT: '70000', LOG_LEVEL: 'loud' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).problems.map((problem) => problem.split(':')[0])).toEqual([
        'HTTP_PORT',
        'FEATURE_ENABLED',
        'LOG_LEVEL',
      ]);
    }
  });

  it('never includes the received values in the error', () => {
    expect.assertions(3);
    const secretLooking = 'not-a-port-but-a-fictional-secret';
    expect(() => loadConfig(schema, { HTTP_PORT: secretLooking, FEATURE_ENABLED: 'yes' })).toThrow(
      ConfigError,
    );
    try {
      loadConfig(schema, { HTTP_PORT: secretLooking, FEATURE_ENABLED: 'yes' });
    } catch (error) {
      expect(String(error)).not.toContain(secretLooking);
      expect(String(error)).not.toContain('"yes"');
    }
  });

  it.each(['1', 'TRUE', 'yes', ''])('rejects %j as a boolean flag', (value) => {
    expect(() => loadConfig(z.object({ FLAG: booleanFlag() }), { FLAG: value })).toThrow(
      ConfigError,
    );
  });

  it.each(['0', '65536', '3000.5', 'http'])('rejects %j as a port', (value) => {
    expect(() => loadConfig(z.object({ P: port() }), { P: value })).toThrow(ConfigError);
  });
});

describe('loadConfigOrExit', () => {
  it('rethrows errors that are not configuration problems instead of exiting', () => {
    const schema = z.object({
      VALUE: z.string().transform(() => {
        throw new Error('bug in a transform');
      }),
    });
    expect(() => loadConfigOrExit(schema, { VALUE: 'x' })).toThrow('bug in a transform');
  });

  it('stops the process with exit code 1 and a clear message, without printing values', () => {
    const result = startService({
      HTTP_PORT: 'not-a-port',
      DATABASE_PASSWORD: 'short-fictional-secret',
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Invalid configuration:');
    expect(result.stderr).toContain('  - HTTP_PORT: ');
    expect(result.stderr).toContain('  - DATABASE_PASSWORD: ');
    expect(result.stderr).not.toContain('not-a-port');
    expect(result.stderr).not.toContain('short-fictional-secret');
  });

  it('lets the process continue with valid configuration', () => {
    const result = startService({
      HTTP_PORT: '3000',
      DATABASE_PASSWORD: 'a-fictional-password-of-enough-length',
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('started on 3000\n');
  });
});
