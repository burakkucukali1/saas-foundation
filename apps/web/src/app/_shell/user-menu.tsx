'use client';

import {
  Avatar,
  AvatarFallback,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@workspace/ui';
import { ChevronDown, LayoutGrid, LogOut, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { initialsOf } from '../../lib/initials.ts';
import { APP_HOME } from '../../lib/navigation.ts';
import { settingsHref } from '../../lib/settings.ts';

/** Who is signed in, as the header shows them. */
export interface HeaderUser {
  readonly username: string;
  /** The full name and the address from Keycloak; missing when it did not answer (docs/adr/0051). */
  readonly name?: string;
  readonly email?: string;
}

/**
 * The header's menu of the signed-in user (docs/adr/0051): their profile, their workspaces, and
 * signing out, which stays a plain form to the backend-for-frontend (docs/adr/0009). Without
 * JavaScript it cannot open, so only the name shows; the sidebar signs out there.
 */
export function UserMenu({ user }: { readonly user: HeaderUser }): ReactNode {
  const t = useTranslations('layout');
  const logout = useRef<HTMLFormElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  const name = user.name === undefined || user.name === '' ? user.username : user.name;
  const avatar = (
    <Avatar aria-hidden="true">
      <AvatarFallback>{initialsOf(name)}</AvatarFallback>
    </Avatar>
  );
  const text = (
    <span className="flex min-w-0 flex-col text-left">
      <span className="truncate text-sm font-medium">{name}</span>
      <span className="truncate text-xs font-normal text-muted-foreground">
        {user.email ?? user.username}
      </span>
    </span>
  );
  return (
    <>
      <form ref={logout} method="post" action="/auth/logout" hidden />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            data-ready={ready ? 'true' : undefined}
            data-testid="header-user"
            className="group h-10 max-w-56 px-1 has-[>svg]:px-1 noscript:hidden"
          >
            {avatar}
            <span className="sr-only">{t('userMenu')}: </span>
            <span className="min-w-0 max-sm:sr-only">{text}</span>
            <ChevronDown
              aria-hidden="true"
              className="text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex items-center gap-2">
            {avatar}
            {text}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={settingsHref({}, 'profile')}>
              <UserRound aria-hidden="true" />
              {t('profile')}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={APP_HOME}>
              <LayoutGrid aria-hidden="true" />
              {t('workspaces')}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              logout.current?.requestSubmit();
            }}
          >
            <LogOut aria-hidden="true" />
            {t('signOut')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <noscript>
        <span className="block max-w-56">{text}</span>
      </noscript>
    </>
  );
}
