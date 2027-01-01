// The words of a service's permissions in the web app's messages (docs/adr/0060): the app never shows a
// code, and its test fails for a permission without a label. `pnpm service:new` writes them next to the
// catalog's block (catalog.ts), `pnpm project:remove-sample` removes the sample's. Node built-ins only.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MESSAGES_DIR = 'apps/web/messages';

interface Words {
  readonly label: string;
  readonly description: string;
}

/** The template's notes slice in each language of the app. */
const NOTES: Readonly<Record<string, { readonly read: Words; readonly write: Words }>> = {
  en: {
    read: { label: 'Read notes', description: 'Read the notes of the workspace.' },
    write: { label: 'Write notes', description: 'Create notes in the workspace.' },
  },
  de: {
    read: { label: 'Notizen lesen', description: 'Die Notizen des Arbeitsbereichs lesen.' },
    write: { label: 'Notizen schreiben', description: 'Notizen im Arbeitsbereich anlegen.' },
  },
  tr: {
    read: { label: 'Notları okuma', description: 'Çalışma alanının notlarını okur.' },
    write: { label: 'Not yazma', description: 'Çalışma alanında not oluşturur.' },
  },
};

interface PermissionMessages {
  areas: Record<string, unknown>;
  codes: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Applies `change` to the permission words of every language; returns the files it changed. */
function update(
  root: string,
  change: (permissions: PermissionMessages, locale: string) => void,
): string[] {
  const directory = path.join(root, MESSAGES_DIR);
  if (!existsSync(directory)) return [];
  const changed: string[] = [];
  for (const name of readdirSync(directory).filter((each) => each.endsWith('.json'))) {
    const file = path.join(directory, name);
    const source = readFileSync(file, 'utf8');
    const messages: unknown = JSON.parse(source);
    const permissions = isRecord(messages) ? messages['permissions'] : undefined;
    if (!isRecord(permissions)) throw new Error(`${MESSAGES_DIR}/${name} has no "permissions"`);
    const { areas, codes } = permissions;
    if (!isRecord(areas) || !isRecord(codes)) {
      throw new Error(`${MESSAGES_DIR}/${name}: "permissions" needs "areas" and "codes"`);
    }
    const before = JSON.stringify(messages);
    change({ areas, codes }, path.basename(name, '.json'));
    if (JSON.stringify(messages) === before) continue;
    writeFileSync(file, `${JSON.stringify(messages, null, 2)}\n`);
    changed.push(`${MESSAGES_DIR}/${name}`);
  }
  return changed;
}

/** Gives the permissions of a generated service their words; a service that has some keeps them. */
export function addPermissionMessages(root: string, service: string): string[] {
  return update(root, ({ areas, codes }, locale) => {
    const notes = NOTES[locale];
    if (notes === undefined) {
      throw new Error(`No words for the notes permissions in "${locale}": add them to NOTES.`);
    }
    areas[service] ??= `${service.charAt(0).toUpperCase()}${service.slice(1)}`;
    codes[service] ??= { notes };
  });
}

/** Removes the words of a service's permissions. */
export function removePermissionMessages(root: string, service: string): string[] {
  return update(root, ({ areas, codes }) => {
    Reflect.deleteProperty(areas, service);
    Reflect.deleteProperty(codes, service);
  });
}
