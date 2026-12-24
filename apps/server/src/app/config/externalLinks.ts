import type { ExternalLinks } from '@maintainerr/contracts';

/**
 * The address people open a service at can differ from the one this server
 * reads it by: a container name means nothing to a browser. These two are only
 * ever handed to the UI for its links, never requested from here.
 */
export const externalLinks = (
  env: NodeJS.ProcessEnv = process.env,
): ExternalLinks => ({
  plexUrl: browserUrl(env.PLEX_BROWSER_URL),
  tautulliUrl: browserUrl(env.TAUTULLI_BROWSER_URL),
});

/** An http(s) address without its trailing slashes, or nothing. */
const browserUrl = (value: string | undefined): string | undefined => {
  const parsed = URL.parse(value?.trim() ?? '');
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return undefined;
  }

  // Origin and path only: a link is appended to it, and anything else (a query,
  // a sign-in name) would end up in every link.
  let url = `${parsed.origin}${parsed.pathname}`;
  while (url.endsWith('/')) {
    url = url.slice(0, -1);
  }
  return url;
};
