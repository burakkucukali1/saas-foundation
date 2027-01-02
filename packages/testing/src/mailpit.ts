import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';
import { z } from 'zod';
import { readComposeService } from './compose-service.ts';
import { findRepositoryRoot, pinRyukImage } from './postgres.ts';

// A throwaway Mailpit for integration tests: the mail catcher of the local infrastructure, same
// image digest (infra/compose.yaml). It accepts every message over SMTP without a login and shows
// them through its HTTP API.

const SMTP_PORT = 1025;
const API_PORT = 8025;
/** Host name of Mailpit for other containers on the network given to startTestMailpit. */
export const MAILPIT_NETWORK_ALIAS = 'mailpit';

export interface TestMailpitOptions {
  /** Docker network to join, so other test containers can reach Mailpit as MAILPIT_NETWORK_ALIAS. */
  readonly network?: StartedNetwork;
}

/** A message Mailpit caught. */
export interface CaughtMail {
  readonly from: string;
  /** The sender's display name; empty without one. */
  readonly fromName: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  /** The HTML part; empty without one. */
  readonly html: string;
  /** The headers of a mail client's own "unsubscribe" (RFC 8058); empty without them. */
  readonly listUnsubscribe: { readonly header: string; readonly post: string };
}

export interface TestMailpit {
  /** `smtp://<host>:<port>`, without a login. */
  readonly smtpUrl: string;
  /** The same, for containers on the network given in the options. */
  networkSmtpUrl(): string;
  /** The HTTP API's base URL. */
  readonly apiUrl: string;
  /** Every message caught so far, oldest first. */
  messages(): Promise<CaughtMail[]>;
  /** Deletes every message. */
  clear(): Promise<void>;
  stop(): Promise<void>;
}

const listSchema = z.object({
  messages: z.array(
    z.object({
      ID: z.string(),
      To: z.array(z.object({ Address: z.string() })),
      Subject: z.string(),
    }),
  ),
});

/** A caught message as Mailpit lists it: without its text. */
export interface ListedMail {
  readonly id: string;
  readonly to: readonly string[];
  readonly subject: string;
}

/** The messages Mailpit holds, oldest first, without their text: one request, for polling. */
export async function listMailpit(apiUrl: string): Promise<ListedMail[]> {
  const list = listSchema.parse(await (await fetch(`${apiUrl}/api/v1/messages?limit=1000`)).json());
  // The API lists the newest first.
  return list.messages.toReversed().map((message) => ({
    id: message.ID,
    to: message.To.map((to) => to.Address),
    subject: message.Subject,
  }));
}
const messageSchema = z.object({
  From: z.object({ Name: z.string(), Address: z.string() }),
  To: z.array(z.object({ Address: z.string() })),
  Subject: z.string(),
  Text: z.string(),
  HTML: z.string(),
  ListUnsubscribe: z.object({ Header: z.string(), HeaderPost: z.string() }),
});

/** Reads every message Mailpit holds, oldest first, through the API at `apiUrl`. */
export async function readMailpit(apiUrl: string): Promise<CaughtMail[]> {
  const messages: CaughtMail[] = [];
  for (const { id } of await listMailpit(apiUrl)) {
    const message = messageSchema.parse(
      await (await fetch(`${apiUrl}/api/v1/message/${encodeURIComponent(id)}`)).json(),
    );
    messages.push({
      from: message.From.Address,
      fromName: message.From.Name,
      to: message.To.map((to) => to.Address),
      subject: message.Subject,
      text: message.Text,
      html: message.HTML,
      listUnsubscribe: {
        header: message.ListUnsubscribe.Header,
        post: message.ListUnsubscribe.HeaderPost,
      },
    });
  }
  return messages;
}

/** Starts Mailpit in a container. Docker must be running. Call stop() in afterAll. */
export async function startTestMailpit(options: TestMailpitOptions = {}): Promise<TestMailpit> {
  pinRyukImage();
  const service = readComposeService(findRepositoryRoot(), 'mailpit');
  let builder = new GenericContainer(service.image)
    .withExposedPorts(SMTP_PORT, API_PORT)
    .withWaitStrategy(Wait.forHttp('/readyz', API_PORT).forStatusCode(200));
  if (options.network !== undefined) {
    builder = builder.withNetwork(options.network).withNetworkAliases(MAILPIT_NETWORK_ALIAS);
  }
  const container = await builder.start();
  const host = container.getHost();
  const apiUrl = `http://${host}:${String(container.getMappedPort(API_PORT))}`;
  return {
    smtpUrl: `smtp://${host}:${String(container.getMappedPort(SMTP_PORT))}`,
    networkSmtpUrl() {
      if (options.network === undefined) throw new Error('startTestMailpit got no network');
      return `smtp://${MAILPIT_NETWORK_ALIAS}:${String(SMTP_PORT)}`;
    },
    apiUrl,
    messages: () => readMailpit(apiUrl),
    async clear() {
      const response = await fetch(`${apiUrl}/api/v1/messages`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Mailpit refused to clear (${String(response.status)})`);
    },
    async stop() {
      await container.stop();
    },
  };
}
