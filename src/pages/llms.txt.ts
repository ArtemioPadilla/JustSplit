import type { APIRoute } from 'astro';
import { SITE, SITE_ORIGIN } from '@/lib/site-meta';
import { withBase } from '@/lib/href';

/**
 * /llms.txt: agent-first index (llmstxt.org). Absolute URLs, written for someone
 * who has never seen the product. JustSplit is closed source, so there is no
 * contributor section: the repository is not a public resource.
 */
export const GET: APIRoute = () => {
  const url = (path: string) => `${SITE_ORIGIN}${withBase(path)}`;
  const body = `# ${SITE.name}

> ${SITE.description}

${SITE.name} is a web app (installable, works offline for reading) where people who share costs record who paid what, choose how each expense is split, and see the fewest payments that settle everyone. It is free. The code is proprietary: all rights reserved.

## Pages

- [Landing](${url('/landing')}): what ${SITE.name} does and how to start
- [About](${url('/about')}): the mission and how splitting works
- [Help](${url('/help')}): answers to common questions
- [Privacy](${url('/privacy')}): what data is stored and who processes it
- [Terms](${url('/terms')}): the terms of use
- [Sign up](${url('/auth/signup')}): create a free account

## More

- Everything above as one file: ${url('/llms-full.txt')}
`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
