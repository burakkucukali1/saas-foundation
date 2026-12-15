import { describe, expect, it } from 'vitest';
import {
  infraPorts,
  isValidPortBase,
  MAX_PORT_BASE,
  MIN_PORT_BASE,
  PORT_OFFSETS,
} from '../src/infra/ports.ts';

describe('infraPorts', () => {
  it('adds each offset to the port base', () => {
    const ports = infraPorts(15000);
    expect(ports.POSTGRES_PORT).toBe(15432);
    expect(ports.KEYCLOAK_PORT).toBe(15080);
    expect(ports.GRAFANA_PORT).toBe(15300);
  });

  it('gives every endpoint a distinct port', () => {
    const ports = Object.values(infraPorts(15000));
    expect(new Set(ports).size).toBe(ports.length);
  });

  it('keeps two copies with port bases 1000 apart free of collisions', () => {
    const first = new Set(Object.values(infraPorts(15000)));
    expect(Object.values(infraPorts(16000)).some((port) => first.has(port))).toBe(false);
  });

  it('keeps the highest port valid at the maximum base', () => {
    const highest = MAX_PORT_BASE + Math.max(...Object.values(PORT_OFFSETS));
    expect(highest).toBe(65535);
  });

  it.each([MIN_PORT_BASE - 1, MAX_PORT_BASE + 1, 15000.5, '15000', Number.NaN])(
    'rejects port base %s',
    (value) => {
      expect(isValidPortBase(value)).toBe(false);
    },
  );
});
