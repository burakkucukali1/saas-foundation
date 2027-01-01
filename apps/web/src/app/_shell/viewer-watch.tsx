'use client';

import { useEffect, useRef } from 'react';

const CHANNEL = 'viewer';

/**
 * Loads the page again when someone else signs in in another tab (docs/adr/0064). The tabs share the
 * session's cookie, so this one's next request would be the new user's, while its sidebar, its header
 * and the query client still hold the first one's answers. Every tab says who it belongs to when it
 * loads; one that hears of another user starts afresh, with what that user may see. So does a page
 * the browser kept and shows again with its back button, and one whose own refresh brings another
 * user: they may have missed the news.
 */
export function ViewerWatch({ viewer }: { readonly viewer: string }): null {
  const loadedFor = useRef(viewer);
  useEffect(() => {
    if (loadedFor.current !== viewer) {
      window.location.reload();
      return undefined;
    }
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data !== viewer) window.location.reload();
    };
    channel.postMessage(viewer);
    const onShow = ({ persisted }: PageTransitionEvent): void => {
      if (persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('pageshow', onShow);
      channel.close();
    };
  }, [viewer]);
  return null;
}
