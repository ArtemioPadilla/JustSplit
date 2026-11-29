import type { APIRoute } from 'astro';
import { SITE, SITE_ORIGIN } from '@/lib/site-meta';
import { withBase } from '@/lib/href';
import { helpCategories } from '@/lib/help-content';

/**
 * /llms-full.txt: the product documentation as one file, generated from the
 * same arrays /help renders (src/lib/help-content.ts), so it cannot drift.
 */
export const GET: APIRoute = () => {
  const url = (path: string) => `${SITE_ORIGIN}${withBase(path)}`;
  const faq = helpCategories()
    .map(
      (c) => `### ${c.name}\n\n${c.faqs.map((f) => `**${f.question}**\n${f.answer}`).join('\n\n')}`,
    )
    .join('\n\n');
  const body = `# ${SITE.name}: full documentation

> ${SITE.description}

## What it does

- Record shared expenses in any currency; split equally, by percentage or by exact amounts.
- Organise them in groups (roommates, households) and events (trips, one-off dinners).
- See who owes whom, simplified to the fewest payments, and record settlements made outside the app (${SITE.name} does not move money).
- Export expenses to CSV. Works as an installable app and shows your data offline; changes need a connection.
- Free, with no paid plan. Closed source: all rights reserved.

## Frequently asked questions

${faq}

## Policies

- [Privacy](${url('/privacy')})
- [Terms](${url('/terms')})
`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
