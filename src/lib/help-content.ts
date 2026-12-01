import { isGoogleSignInEnabled } from '@/lib/auth-providers';
import { SITE } from '@/lib/site-meta';

/**
 * The FAQ content, single-sourced (B21j): /help and /landing render it, the
 * FAQPage JSON-LD is built from it and /llms-full.txt prints it, so the four can
 * not drift. Answers name only controls that exist in the app: the account
 * settings have "Change password" and "Sign out", nothing else.
 */
export interface Faq {
  question: string;
  answer: string;
}
export interface HelpCategory {
  id: string;
  name: string;
  faqs: Faq[];
}

export function helpCategories(): HelpCategory[] {
  return [
    {
      id: 'getting-started',
      name: 'Getting Started',
      faqs: [
        {
          question: 'How do I create an account?',
          answer: `Sign up from the ${SITE.name} sign-up page: register with your email address${isGoogleSignInEnabled() ? ' or Google' : ''}.`,
        },
        {
          question: `Is ${SITE.name} free to use?`,
          answer: `Yes. ${SITE.name} is free to use, and there is no paid plan.`,
        },
        {
          question: 'How do I add friends?',
          answer:
            "Go to Friends and add people by their email address. If they don't have an account yet, you can send them an invitation link to sign up.",
        },
      ],
    },
    {
      id: 'managing-expenses',
      name: 'Managing Expenses',
      faqs: [
        {
          question: 'How do I add an expense?',
          answer:
            'Use "Add expense" on the dashboard or the Expenses page, then enter the amount, description, date, who paid, and how to split it.',
        },
        {
          question: 'Can I split expenses unequally?',
          answer: 'Yes. You can split equally, by percentage or by exact amounts.',
        },
        {
          question: 'How do I edit or delete an expense?',
          answer:
            'Open the expense from your list and use Edit or Delete. Deleting is available to whoever created or paid for the expense, and balances recalculate for everyone involved.',
        },
      ],
    },
    {
      id: 'groups-friends',
      name: 'Groups & Friends',
      faqs: [
        {
          question: 'How do I create a group?',
          answer: 'Go to the Groups section, create a group, add a name and invite members.',
        },
        {
          question: `Can I add someone who doesn't use ${SITE.name}?`,
          answer: `Everyone in an expense needs a ${SITE.name} account, so the amounts and balances stay accurate for each person. Invite them from Friends. Once they sign up, you can add them.`,
        },
        {
          question: 'How do I remove someone from a group?',
          answer: "A group admin can remove members from the group's member list.",
        },
      ],
    },
    {
      id: 'settlements',
      name: 'Settlements',
      faqs: [
        {
          question: 'How do I settle up with someone?',
          answer:
            "Open Settlements, choose the person, and record the payment once it's made in real life.",
        },
        {
          question: `Can ${SITE.name} process payments directly?`,
          answer: `No. ${SITE.name} tracks balances; record settlements manually after paying outside the app.`,
        },
        {
          question: `How does ${SITE.name} simplify who pays whom?`,
          answer:
            'It calculates the minimum number of transactions needed to settle every debt in a group.',
        },
      ],
    },
    {
      id: 'sharing',
      name: 'Sharing a summary',
      faqs: [
        {
          question: 'How do I share a summary or send a reminder?',
          answer: `Open Settlements and use Share summary, or Remind next to a person who owes you. ${SITE.name} shows the message first and you can edit it. Then your own messaging app sends it, to whoever you pick there. If you owe someone, Share what I owe writes them a short note.`,
        },
        {
          question: `Does ${SITE.name} send reminders for me?`,
          answer: `No. Nothing is sent by ${SITE.name}. The message has no link and no tracking, so ${SITE.name} never learns whether you sent it or whether anyone read it.`,
        },
        {
          question: 'What does "You reminded Beto on 26 Nov" mean?',
          answer:
            'It is a note kept only on this device, as a date, for 7 days after you share a reminder. It is not synced to your other devices and nobody else sees it. It never stops you from reminding again. Signing out or resetting local data removes it.',
        },
        {
          question: 'Who can read what I share?',
          answer:
            'Anyone you send a summary to can read the names and amounts in it. Check the preview before you send, and edit anything you would rather leave out.',
        },
        {
          question: 'Can I print or save a summary as a PDF?',
          answer: 'Yes. Use Print / Save as PDF in the share dialog; only the summary is printed.',
        },
      ],
    },
    {
      id: 'account',
      name: 'Account & Privacy',
      faqs: [
        {
          question: 'How do I change my password?',
          answer:
            'Open your Profile and use Change password in the account settings. You cannot change your email address yet.',
        },
        {
          question: 'Is my financial information secure?',
          answer:
            'Row-level security in the database is the authorization boundary: the app never receives data your account cannot access. The Privacy page lists what is stored and who processes it.',
        },
        {
          question: 'How do I delete my account and data?',
          answer:
            'There is no delete button yet. Use "Report an issue" (or the GitHub issues link on this page), say you want your account deleted and give only the email address you signed up with. Settle outstanding balances first, because other people still see the expenses they share with you.',
        },
      ],
    },
  ];
}

/** The landing page's short FAQ. */
export function landingFaqs(): Faq[] {
  return [
    {
      question: `Is ${SITE.name} free to use?`,
      answer: `Yes. ${SITE.name} is free to use, and there is no paid plan.`,
    },
    {
      question: 'Can I split expenses unequally?',
      answer:
        'Absolutely: split equally, by percentage or by exact amounts, and you can exclude people from a specific expense.',
    },
    {
      question: `Does ${SITE.name} support multiple currencies?`,
      answer: `Yes. Add expenses in any currency and ${SITE.name} converts them to your preferred currency using up-to-date exchange rates.`,
    },
    {
      question: 'How does settlement work?',
      answer: `${SITE.name} calculates the optimal way for people to settle debts with the fewest transactions, then you mark them settled after the real-world payment happens.`,
    },
    {
      question: 'Can I export my expense data?',
      answer: 'Yes. Export to CSV for use in a spreadsheet or another financial tool.',
    },
  ];
}

/** schema.org FAQPage block for a list of questions. */
export function faqJsonLd(faqs: Faq[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  };
}
