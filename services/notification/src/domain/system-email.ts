// Domain: the emails the platform sends to one person because of something they did (docs/adr/0048),
// unlike a tenant's notifications, which members subscribe to. Each kind keeps only the facts its
// text needs, and none holds a secret: these emails wait in a queue. Texts are code in every
// language, as the type below requires.
import { emailContent, oneLine, type EmailContent, type EmailText } from './email.ts';
import type { Locale } from './notification.ts';

type NoParams = Readonly<Record<string, never>>;

export interface SystemEmailParams {
  /** To the owner of a tenant they made for themselves (docs/adr/0039). */
  readonly welcome: { readonly tenantName: string };
  /** Security notices about the reader's own account. */
  readonly 'two-factor-enabled': NoParams;
  readonly 'two-factor-disabled': NoParams;
  readonly 'recovery-codes-regenerated': NoParams;
}

export type SystemEmailKind = keyof SystemEmailParams;

export const SYSTEM_EMAIL_KINDS: readonly SystemEmailKind[] = [
  'welcome',
  'two-factor-enabled',
  'two-factor-disabled',
  'recovery-codes-regenerated',
];

/** One system email's facts, as each kind carries its own params. */
export type SystemEmail = {
  readonly [K in SystemEmailKind]: { readonly kind: K; readonly params: SystemEmailParams[K] };
}[SystemEmailKind];

type Templates = {
  readonly [K in SystemEmailKind]: Readonly<
    Record<Locale, (params: SystemEmailParams[K]) => EmailText>
  >;
};

const SECURITY_FOOTER: Readonly<Record<Locale, string>> = {
  en: 'You get this email because the security settings of your account changed.',
  de: 'Sie erhalten diese E-Mail, weil die Sicherheitseinstellungen Ihres Kontos geändert wurden.',
  tr: 'Bu e-postayı, hesabınızın güvenlik ayarları değiştiği için aldınız.',
};

/** What to do when it was not the reader: said in every security notice. */
const NOT_YOU: Readonly<Record<Locale, string>> = {
  en: 'If this was not you, sign in, reset your password on the security page, and check your two-factor settings.',
  de: 'Wenn Sie das nicht waren, melden Sie sich an, setzen Sie auf der Sicherheitsseite Ihr Passwort zurück und prüfen Sie Ihre Zwei-Faktor-Einstellungen.',
  tr: 'Bunu siz yapmadıysanız oturum açın, güvenlik sayfasından şifrenizi sıfırlayın ve iki faktörlü kimlik doğrulama ayarlarınızı kontrol edin.',
};

export const SYSTEM_TEMPLATES: Templates = {
  welcome: {
    // No link: the owner signs in where they made the tenant.
    en: ({ tenantName }) => ({
      subject: `Welcome to ${tenantName}`,
      heading: `Welcome to ${tenantName}`,
      paragraphs: [
        `${tenantName} is ready, and you are its owner.`,
        'Sign in to invite your team and choose a plan.',
      ],
      closing: ['If you did not create this workspace, ignore this email.'],
      footer: `You get this email because you created ${tenantName}.`,
    }),
    de: ({ tenantName }) => ({
      subject: `Willkommen bei ${tenantName}`,
      heading: `Willkommen bei ${tenantName}`,
      paragraphs: [
        `${tenantName} ist bereit, und Sie sind der Eigentümer.`,
        'Melden Sie sich an, um Ihr Team einzuladen und einen Tarif zu wählen.',
      ],
      closing: [
        'Wenn Sie diesen Arbeitsbereich nicht angelegt haben, ignorieren Sie diese E-Mail.',
      ],
      footer: `Sie erhalten diese E-Mail, weil Sie ${tenantName} angelegt haben.`,
    }),
    tr: ({ tenantName }) => ({
      subject: `Hoş geldiniz: ${tenantName}`,
      heading: `Hoş geldiniz: ${tenantName}`,
      paragraphs: [
        `${tenantName} hazır ve sahibi sizsiniz.`,
        'Ekibinizi davet etmek ve bir plan seçmek için oturum açın.',
      ],
      closing: ['Bu çalışma alanını siz oluşturmadıysanız bu e-postayı dikkate almayın.'],
      footer: `Bu e-postayı, ${tenantName} çalışma alanını oluşturduğunuz için aldınız.`,
    }),
  },
  'two-factor-enabled': {
    en: () => ({
      subject: 'Two-factor authentication is on',
      heading: 'Two-factor authentication is on',
      paragraphs: [
        'Signing in to your account now also needs a code from your authenticator app.',
        'Keep your recovery codes in a safe place: they let you in without the app.',
      ],
      closing: [NOT_YOU.en],
      footer: SECURITY_FOOTER.en,
    }),
    de: () => ({
      subject: 'Zwei-Faktor-Authentifizierung ist aktiv',
      heading: 'Zwei-Faktor-Authentifizierung ist aktiv',
      paragraphs: [
        'Für die Anmeldung an Ihrem Konto brauchen Sie jetzt auch einen Code aus Ihrer Authenticator-App.',
        'Bewahren Sie Ihre Wiederherstellungscodes sicher auf: Mit ihnen kommen Sie ohne die App hinein.',
      ],
      closing: [NOT_YOU.de],
      footer: SECURITY_FOOTER.de,
    }),
    tr: () => ({
      subject: 'İki faktörlü kimlik doğrulama açıldı',
      heading: 'İki faktörlü kimlik doğrulama açıldı',
      paragraphs: [
        'Hesabınızda oturum açmak için artık kimlik doğrulama uygulamanızın gösterdiği kod da gerekiyor.',
        'Kurtarma kodlarınızı güvenli bir yerde saklayın: uygulama olmadan oturum açmanızı sağlarlar.',
      ],
      closing: [NOT_YOU.tr],
      footer: SECURITY_FOOTER.tr,
    }),
  },
  'two-factor-disabled': {
    en: () => ({
      subject: 'Two-factor authentication is off',
      heading: 'Two-factor authentication is off',
      paragraphs: ['Your password alone is now enough to sign in to your account.'],
      closing: [NOT_YOU.en],
      footer: SECURITY_FOOTER.en,
    }),
    de: () => ({
      subject: 'Zwei-Faktor-Authentifizierung ist ausgeschaltet',
      heading: 'Zwei-Faktor-Authentifizierung ist ausgeschaltet',
      paragraphs: ['Für die Anmeldung an Ihrem Konto genügt jetzt Ihr Passwort.'],
      closing: [NOT_YOU.de],
      footer: SECURITY_FOOTER.de,
    }),
    tr: () => ({
      subject: 'İki faktörlü kimlik doğrulama kapatıldı',
      heading: 'İki faktörlü kimlik doğrulama kapatıldı',
      paragraphs: ['Hesabınızda oturum açmak için artık yalnızca şifreniz yeterli.'],
      closing: [NOT_YOU.tr],
      footer: SECURITY_FOOTER.tr,
    }),
  },
  'recovery-codes-regenerated': {
    en: () => ({
      subject: 'You have new recovery codes',
      heading: 'You have new recovery codes',
      paragraphs: [
        'New recovery codes were made for your account. The earlier ones no longer work.',
      ],
      closing: [NOT_YOU.en],
      footer: SECURITY_FOOTER.en,
    }),
    de: () => ({
      subject: 'Sie haben neue Wiederherstellungscodes',
      heading: 'Sie haben neue Wiederherstellungscodes',
      paragraphs: [
        'Für Ihr Konto wurden neue Wiederherstellungscodes erstellt. Die früheren gelten nicht mehr.',
      ],
      closing: [NOT_YOU.de],
      footer: SECURITY_FOOTER.de,
    }),
    tr: () => ({
      subject: 'Yeni kurtarma kodlarınız var',
      heading: 'Yeni kurtarma kodlarınız var',
      paragraphs: [
        'Hesabınız için yeni kurtarma kodları oluşturuldu. Öncekiler artık geçerli değil.',
      ],
      closing: [NOT_YOU.tr],
      footer: SECURITY_FOOTER.tr,
    }),
  },
};

/** A system email in a language. */
export function renderSystemEmail(email: SystemEmail, locale: Locale): EmailContent {
  if (email.kind === 'welcome') {
    const tenantName = oneLine(email.params.tenantName);
    return emailContent(locale, SYSTEM_TEMPLATES.welcome[locale]({ tenantName }));
  }
  return emailContent(locale, SYSTEM_TEMPLATES[email.kind][locale]({}));
}
