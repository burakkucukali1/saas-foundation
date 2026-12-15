import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initEnvFile, readEnvFile, stopOnlyPlaceholders } from '../src/infra/env-file.ts';

let dir: string;
let example: string;
let target: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'env-file-test-'));
  example = path.join(dir, 'example.env');
  target = path.join(dir, 'local.env');
  writeFileSync(
    example,
    '# comment\nA_PASSWORD=__GENERATE__\nB_PASSWORD=__GENERATE__\nUSER=admin\n',
  );
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('initEnvFile', () => {
  it('creates the file with a distinct generated value per placeholder and keeps literals', () => {
    const result = initEnvFile(example, target);
    const values = parseEnv(readFileSync(target, 'utf8'));
    expect(result.created).toBe(true);
    expect(values['USER']).toBe('admin');
    expect(values['A_PASSWORD']).toMatch(/^[\w-]{32}$/);
    expect(values['A_PASSWORD']).not.toBe(values['B_PASSWORD']);
    expect(readFileSync(target, 'utf8')).not.toContain('__GENERATE__');
  });

  it('keeps existing values and only appends new keys on re-run', () => {
    initEnvFile(example, target);
    const before = parseEnv(readFileSync(target, 'utf8'));
    writeFileSync(example, `${readFileSync(example, 'utf8')}C_TOKEN=__GENERATE__\n`);

    const result = initEnvFile(example, target);
    const after = parseEnv(readFileSync(target, 'utf8'));
    expect(result).toEqual({ created: false, addedKeys: ['C_TOKEN'] });
    expect(after['A_PASSWORD']).toBe(before['A_PASSWORD']);
    expect(after['C_TOKEN']).toMatch(/^[\w-]{32}$/);
  });

  it('changes nothing when the file is complete', () => {
    initEnvFile(example, target);
    const content = readFileSync(target, 'utf8');
    expect(initEnvFile(example, target).addedKeys).toEqual([]);
    expect(readFileSync(target, 'utf8')).toBe(content);
  });
});

describe('file permissions', () => {
  it.skipIf(process.platform === 'win32')(
    'restricts the file to its owner, also after an update',
    () => {
      initEnvFile(example, target);
      expect(statSync(target).mode & 0o777).toBe(0o600);
      chmodSync(target, 0o644);
      initEnvFile(example, target);
      expect(statSync(target).mode & 0o777).toBe(0o600);
    },
  );
});

describe('readEnvFile', () => {
  it('explains how to create a missing file', () => {
    expect(() => readEnvFile(path.join(dir, 'missing.env'))).toThrow('pnpm env:init');
  });
});

describe('stopOnlyPlaceholders', () => {
  it('covers only the keys the local file lacks, with a value that is never a secret', () => {
    writeFileSync(target, 'A_PASSWORD=kept\nUSER=admin\n');
    expect(stopOnlyPlaceholders(example, target)).toEqual({ B_PASSWORD: 'unused-when-stopping' });
  });

  it('covers every key when there is no local file yet', () => {
    expect(Object.keys(stopOnlyPlaceholders(example, target))).toEqual([
      'A_PASSWORD',
      'B_PASSWORD',
      'USER',
    ]);
  });
});
