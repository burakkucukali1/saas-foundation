// Static checks of infra/compose.yaml: these hold without Docker, so they run in `pnpm verify`.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  assertLocalDockerHost,
  composeArgs,
  composeEnv,
  isReady,
  parseComposePs,
} from '../src/infra/compose.ts';
import { infraPorts, HOST_PROCESS_PORTS, PORT_OFFSETS } from '../src/infra/ports.ts';
import { listFiles } from '../src/project/names.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const COMPOSE_TEXT = readFileSync(path.join(ROOT, 'infra', 'compose.yaml'), 'utf8');

interface Service {
  image?: string;
  ports?: string[];
  security_opt?: string[];
  cap_drop?: string[];
  cap_add?: string[];
  pids_limit?: number;
  env_file?: unknown;
}
const services = Object.entries(
  (parse(COMPOSE_TEXT, { merge: true }) as { services: Record<string, Service> }).services,
);

describe('infra/compose.yaml', () => {
  it.each(services)('%s pins its image by digest', (_name, service) => {
    expect(service.image).toMatch(/^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
  });

  it.each(services)('%s binds host ports to 127.0.0.1 only', (_name, service) => {
    for (const port of service.ports ?? []) expect(port).toMatch(/^127\.0\.0\.1:\$\{\w+:\?\}:\d+$/);
  });

  it.each(services)(
    '%s drops all capabilities, sets no-new-privileges and a pids limit, and passes no whole env file',
    (_name, service) => {
      expect(service.security_opt).toContain('no-new-privileges:true');
      expect(service.cap_drop).toEqual(['ALL']);
      expect(service.pids_limit).toBeGreaterThan(0);
      expect(service.env_file).toBeUndefined();
      for (const capability of service.cap_add ?? []) {
        expect(['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID']).toContain(capability);
      }
    },
  );

  // Reads every config file of the repository: more than the default 5 s on a busy machine.
  it(
    'keeps Keycloak dev mode and the local realm out of every config outside infra/',
    { timeout: 30_000 },
    () => {
      const offenders = listFiles(ROOT).filter(
        (file) =>
          !file.startsWith('infra/') &&
          /(\.ya?ml|\.json|Dockerfile[^/]*)$/.test(file) &&
          /start-dev|keycloak\/realms/.test(readFileSync(path.join(ROOT, file), 'utf8')),
      );
      expect(offenders).toEqual([]);
    },
  );

  it('publishes a port for every container port that ports.ts defines, and no other', () => {
    const used = [...COMPOSE_TEXT.matchAll(/127\.0\.0\.1:\$\{(\w+):\?\}/g)].map((m) => m[1]);
    // The web app and the services it calls run outside Compose; Keycloak only refers to WEB_PORT.
    const containerPorts = Object.keys(PORT_OFFSETS).filter(
      (name) => !(HOST_PROCESS_PORTS as readonly string[]).includes(name),
    );
    expect(new Set(used)).toEqual(new Set(containerPorts));
  });

  it('declares every required secret in .env.example', () => {
    const example = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    const portNames = new Set<string>(Object.keys(PORT_OFFSETS));
    const required = [...COMPOSE_TEXT.matchAll(/\$\{(\w+):\?\}/g)]
      .map((m) => m[1] ?? '')
      .filter((name) => !portNames.has(name));
    for (const name of new Set(required)) expect(example).toMatch(new RegExp(`^${name}=`, 'm'));
  });

  it('provisions the same services in PostgreSQL and RabbitMQ, with a password for each', () => {
    // The service list is written out in both provisioning scripts and in compose (docs/adr/0012).
    const servicesOf = (relative: string): string[] => {
      const text = readFileSync(path.join(ROOT, 'infra', ...relative.split('/')), 'utf8');
      const list = /^SERVICES=\(([^)]*)\)$/m.exec(text)?.[1];
      if (list === undefined) throw new Error(`No SERVICES list in ${relative}`);
      return list.trim().split(/\s+/);
    };
    const base = servicesOf('postgres/init/10-service-databases.sh');
    expect(base.length).toBeGreaterThan(0);
    expect(servicesOf('rabbitmq/provision.sh')).toEqual(base);
    // EXTRA_SERVICES (the sample's block) adds the same services to both containers.
    const extras = [...COMPOSE_TEXT.matchAll(/^\s+EXTRA_SERVICES: (.+)$/gm)].map((m) =>
      (m[1] ?? '').trim().split(/\s+/),
    );
    expect(extras.length === 0 || extras.length === 2).toBe(true);
    expect(extras[0]).toEqual(extras[1]);
    const postgres = [...base, ...(extras[0] ?? [])];
    const passwords = (pattern: RegExp): string[] =>
      [...COMPOSE_TEXT.matchAll(pattern)].map((m) => (m[1] ?? '').toLowerCase());
    expect(passwords(/^\s+RABBITMQ_(\w+)_PASSWORD: /gm)).toEqual(postgres);
    expect(passwords(/^\s+(\w+)_APP_PASSWORD: /gm)).toEqual(postgres);
    expect(passwords(/^\s+(\w+)_MIGRATOR_PASSWORD: /gm)).toEqual(postgres);
  });
});

describe('compose helpers', () => {
  const context = {
    root: ROOT,
    config: { name: 'demo-product', scope: '@demo', displayName: 'Demo Product', portBase: 20000 },
    ports: infraPorts(20000),
  };

  it('passes the project name and the ports from the config', () => {
    expect(composeArgs(context, ['ps'])).toContain('demo-product');
    const env = composeEnv(context);
    expect(env['COMPOSE_PROJECT_NAME']).toBe('demo-product');
    expect(env['POSTGRES_PORT']).toBe('20432');
  });

  it('parses line-delimited and array output of docker compose ps', () => {
    const line =
      '{"Service":"postgres","State":"running","Health":"healthy","Publishers":[{"URL":"127.0.0.1","PublishedPort":15432}]}';
    expect(parseComposePs(line)).toEqual(parseComposePs(`[${line}]`));
    expect(parseComposePs(line)[0]?.publishers).toEqual([
      { url: '127.0.0.1', publishedPort: 15432 },
    ]);
  });

  it.each([undefined, '', 'unix:///var/run/docker.sock', 'npipe:////./pipe/docker_engine'])(
    'accepts the local Docker host %j',
    (host) => {
      expect(() => {
        assertLocalDockerHost(host);
      }).not.toThrow();
    },
  );

  it.each(['tcp://build-server.example.test:2376', 'ssh://user@remote.example.test'])(
    'refuses the remote Docker host %s',
    (host) => {
      expect(() => {
        assertLocalDockerHost(host);
      }).toThrow('not a local socket');
    },
  );

  it.each([
    [{ state: 'running', health: 'healthy' }, true],
    [{ state: 'running', health: '' }, true],
    [{ state: 'running', health: 'starting' }, false],
    [{ state: 'exited', health: '' }, false],
  ])('isReady(%j) is %s', (partial, expected) => {
    expect(isReady({ service: 'x', publishers: [], ...partial })).toBe(expected);
  });
});
