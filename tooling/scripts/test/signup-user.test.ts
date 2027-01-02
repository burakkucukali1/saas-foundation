import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposeContext } from '../src/infra/compose.ts';
import { runKcadm } from '../src/infra/keycloak-realm.ts';
import { infraPorts } from '../src/infra/ports.ts';
import { CREATE_USER_SCRIPT, createSignupUser } from '../src/web/e2e-fixtures.ts';

// The user `pnpm web:e2e` makes for a run (docs/adr/0039), without a Keycloak: what is asked of it.

vi.mock(import('../src/infra/keycloak-realm.ts'), async (original) => ({
  ...(await original()),
  runKcadm: vi.fn(),
}));

const PASSWORD = 'fictional-password';
const NOW = new Date('2026-12-28T10:00:00.000Z');
const context: ComposeContext = {
  root: '/fictional',
  config: { name: 'example-product', scope: '@x', displayName: 'Example Product', portBase: 15000 },
  ports: infraPorts(15000),
};
const answer = (status: number): ReturnType<typeof runKcadm> => ({
  pid: 1,
  output: [],
  stdout: '',
  stderr: '',
  status,
  signal: null,
});

beforeEach(() => {
  vi.mocked(runKcadm).mockReset().mockReturnValue(answer(0));
});

describe('createSignupUser', () => {
  it.each(['signup', 'password', 'two-factor'] as const)(
    'makes a user of its own for %s, with the password on stdin only',
    (purpose) => {
      const username = createSignupUser(
        context,
        { LOCAL_TEST_USER_PASSWORD: PASSWORD },
        purpose,
        NOW,
      );
      expect(username).toBe(`e2e-${purpose}-${NOW.getTime().toString(36)}`);
      const [call, ...others] = vi.mocked(runKcadm).mock.calls;
      expect(others).toEqual([]);
      const [, script, realm, options] = call ?? [];
      expect([script, realm]).toEqual([CREATE_USER_SCRIPT, 'example-product']);
      expect(Object.keys(options ?? {})).toEqual(['input']);
      expect(JSON.parse(options?.input ?? '{}')).toMatchObject({
        username,
        emailVerified: true,
        credentials: [{ value: PASSWORD }],
      });
    },
  );

  it('asks nothing without the test password, and says how to get it', () => {
    expect(() => createSignupUser(context, {})).toThrow('pnpm env:init');
    expect(runKcadm).not.toHaveBeenCalled();
  });

  it('fails with the exit code, never the password, when Keycloak refuses', () => {
    vi.mocked(runKcadm).mockReturnValue(answer(7));
    const make = (): string => createSignupUser(context, { LOCAL_TEST_USER_PASSWORD: PASSWORD });
    expect(make).toThrow('Keycloak did not make the e2e user (exit 7).');
    expect(make).not.toThrow(PASSWORD);
  });
});
