import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import {
  Bell,
  Building2,
  Check,
  CreditCard,
  Languages,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { APP_HOME, SIGN_IN_HREF } from '../../lib/navigation.ts';
import { currentUser } from '../../server/session.ts';

// The public landing page (docs/adr/0042): a general SaaS page with placeholder content for a
// product to replace. A signed-in viewer goes straight to the app's home.

const SIGN_IN = SIGN_IN_HREF;

const FEATURES: readonly { readonly key: string; readonly icon: LucideIcon }[] = [
  { key: 'tenants', icon: Building2 },
  { key: 'team', icon: Users },
  { key: 'security', icon: ShieldCheck },
  { key: 'billing', icon: CreditCard },
  { key: 'notifications', icon: Bell },
  { key: 'languages', icon: Languages },
];

/** The pricing section's placeholder tiers, each with three points; the middle one is featured. */
const TIERS = ['starter', 'team', 'business'] as const;
const POINTS = ['one', 'two', 'three'] as const;
/** The placeholder prices in euros; a tier without one says so in words. */
const AMOUNTS: Readonly<Record<(typeof TIERS)[number], number | undefined>> = {
  starter: 0,
  team: 29,
  business: undefined,
};

export default async function LandingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const [user, t, format, { login }] = await Promise.all([
    currentUser(),
    getTranslations('landing'),
    getFormatter(),
    searchParams,
  ]);
  if (user !== undefined) redirect(APP_HOME);
  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-16 px-4 py-12">
      {login === 'failed' && <Alert variant="destructive">{t('loginFailed')}</Alert>}

      <section aria-labelledby="hero-title" className="flex flex-col items-start gap-6">
        <Badge variant="secondary">{t('placeholder')}</Badge>
        <h1 id="hero-title" className="text-xl font-semibold">
          {t('hero.title')}
        </h1>
        <p className="text-lg text-muted-foreground">{t('hero.lead')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild>
            <a href={SIGN_IN}>{t('hero.cta')}</a>
          </Button>
          <Button asChild variant="outline">
            <a href={SIGN_IN}>{t('hero.signIn')}</a>
          </Button>
        </div>
      </section>

      <section id="features" aria-labelledby="features-title" className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h2 id="features-title" className="text-lg font-semibold">
            {t('features.title')}
          </h2>
          <p className="text-muted-foreground">{t('features.lead')}</p>
        </div>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="landing-features">
          {FEATURES.map(({ key, icon: Icon }) => (
            <li key={key}>
              <Card className="h-full">
                <CardHeader>
                  <Icon aria-hidden="true" className="size-5 text-primary" />
                  <CardTitle asChild>
                    <h3>{t(`features.items.${key}.title`)}</h3>
                  </CardTitle>
                  <CardDescription>{t(`features.items.${key}.body`)}</CardDescription>
                </CardHeader>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section id="pricing" aria-labelledby="pricing-title" className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h2 id="pricing-title" className="text-lg font-semibold">
            {t('pricing.title')}
          </h2>
          <p className="text-muted-foreground">{t('pricing.lead')}</p>
        </div>
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-3" data-testid="landing-pricing">
          {TIERS.map((tier) => (
            <li key={tier}>
              <Card className={tier === 'team' ? 'h-full border-primary' : 'h-full'}>
                <CardHeader>
                  <CardTitle asChild>
                    <h3>{t(`pricing.tiers.${tier}.name`)}</h3>
                  </CardTitle>
                  <CardDescription>{t(`pricing.tiers.${tier}.description`)}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  <p>
                    <span className="text-xl font-semibold">
                      {AMOUNTS[tier] === undefined
                        ? t('pricing.onRequest')
                        : format.number(AMOUNTS[tier], {
                            style: 'currency',
                            currency: 'EUR',
                            maximumFractionDigits: 0,
                          })}
                    </span>{' '}
                    <span className="text-sm text-muted-foreground">
                      {t(`pricing.tiers.${tier}.period`)}
                    </span>
                  </p>
                  <ul className="flex flex-col gap-2 text-sm">
                    {POINTS.map((point) => (
                      <li key={point} className="flex items-center gap-2">
                        <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />
                        {t(`pricing.tiers.${tier}.points.${point}`)}
                      </li>
                    ))}
                  </ul>
                </CardContent>
                <CardFooter>
                  <Button asChild variant={tier === 'team' ? 'default' : 'outline'}>
                    <a href={SIGN_IN}>{t('pricing.choose')}</a>
                  </Button>
                </CardFooter>
              </Card>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{t('pricing.note')}</p>
      </section>
    </main>
  );
}
