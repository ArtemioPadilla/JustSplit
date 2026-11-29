// "How to pay me" (F4): the fixed provider table, validators and pay links.
//
// Security: the table and the URL templates are code-reviewed and frozen. A user
// supplies only a validated handle, never a URL, so a "pay me" link can never be
// turned into a phishing link. "other" is free text and is never linkified.

import { decimalsFor, MAX_AMOUNT } from './currency';

export type PaymentKind =
  'paypal' | 'revolut' | 'wise' | 'venmo' | 'monzo' | 'iban' | 'clabe' | 'pix' | 'upi' | 'other';

export type PaymentValidation = { ok: true; normalized: string } | { ok: false; reason: string };

/** Link inputs are already normalized and validated by the time a builder runs. */
type LinkInput = {
  readonly value: string;
  /** Amount in the currency's own decimals (ADR 0020), e.g. "112.50" or "1500" for JPY. */
  readonly amount: string;
  /** Upper-case ISO 4217 code. */
  readonly currency: string;
};

export type PaymentKindEntry = {
  readonly label: string;
  readonly fieldLabel: string;
  readonly validate: (value: string) => PaymentValidation;
  readonly buildLink?: (input: LinkInput) => string | null;
};

const MAX_VALUE = 120;

const good = (normalized: string): PaymentValidation => ({ ok: true, normalized });
const bad = (reason: string): PaymentValidation => ({ ok: false, reason });

function handleValidator(pattern: RegExp, what: string, emptyHint: string) {
  return (value: string): PaymentValidation => {
    const v = value.trim();
    if (v === '') return bad(emptyHint);
    return pattern.test(v) ? good(v) : bad(`That is not a valid ${what}. Check it for typos.`);
  };
}

// ISO 13616 total lengths for the common IBAN countries (EU/EEA, UK, CH and a few more).
const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  GI: 23,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
};

function ibanMod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    // Letters map to 10..35; process digit by digit to stay within safe integers.
    const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder;
}

function validateIban(value: string): PaymentValidation {
  const v = value.replace(/\s+/g, '').toUpperCase();
  if (v === '') return bad('Enter the IBAN.');
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(v)) {
    return bad('An IBAN starts with two letters and two digits, then letters and digits.');
  }
  const expected = IBAN_LENGTHS[v.slice(0, 2)];
  if (expected === undefined) return bad('This IBAN country is not supported. Use Other instead.');
  if (v.length !== expected) {
    return bad(`An IBAN from ${v.slice(0, 2)} has ${expected} characters. Check the length.`);
  }
  if (ibanMod97(v) !== 1) return bad("This IBAN's check digits don't match. Check for a typo.");
  return good(v);
}

function validateClabe(value: string): PaymentValidation {
  const v = value.replace(/[\s-]+/g, '');
  if (v === '') return bad('Enter the CLABE.');
  if (!/^\d{18}$/.test(v)) return bad('A CLABE has exactly 18 digits.');
  const weights = [3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (Number(v[i]) * weights[i % 3]!) % 10;
  const check = (10 - (sum % 10)) % 10;
  if (check !== Number(v[17]))
    return bad("This CLABE's check digit doesn't match. Check for a typo.");
  return good(v);
}

const PIX_EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const PIX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validatePix(value: string): PaymentValidation {
  const v = value.trim().toLowerCase();
  if (v === '') return bad('Enter the Pix key.');
  if (v.length <= MAX_VALUE && PIX_EMAIL.test(v)) return good(v);
  if (PIX_UUID.test(v)) return good(v);
  const phone = v.replace(/[\s()-]/g, '');
  if (/^\+55\d{10,11}$/.test(phone)) return good(phone);
  const digits = v.replace(/[.\-/\s]/g, '');
  if (/^\d{11}$/.test(digits) || /^\d{14}$/.test(digits)) return good(digits);
  return bad('Use an email, a Brazilian phone number (+55), a CPF or CNPJ, or a random key.');
}

function validateUpi(value: string): PaymentValidation {
  const v = value.trim().toLowerCase();
  if (v === '') return bad('Enter the UPI ID.');
  if (v.length <= MAX_VALUE && /^[a-z0-9._-]{2,64}@[a-z]{2,32}$/.test(v)) return good(v);
  return bad('A UPI ID looks like name@bank.');
}

function validateOther(value: string): PaymentValidation {
  const v = value.trim();
  if (v === '') return bad('Enter the payment details.');
  if (v.length > MAX_VALUE) return bad(`Keep it to ${MAX_VALUE} characters or fewer.`);
  return good(v);
}

const fixed = (entry: PaymentKindEntry): PaymentKindEntry => Object.freeze(entry);

export const PAYMENT_KINDS: Readonly<Record<PaymentKind, PaymentKindEntry>> = Object.freeze({
  paypal: fixed({
    label: 'PayPal',
    fieldLabel: 'PayPal.me handle',
    validate: handleValidator(
      /^[A-Za-z0-9]{1,20}$/,
      'PayPal.me handle',
      'Enter the PayPal.me handle.',
    ),
    buildLink: ({ value, amount, currency }) =>
      `https://paypal.me/${encodeURIComponent(value)}/${amount}${currency}`,
  }),
  revolut: fixed({
    label: 'Revolut',
    fieldLabel: 'Revtag',
    validate: handleValidator(/^[a-z0-9._]{3,32}$/, 'Revtag', 'Enter the Revolut revtag.'),
    // Revolut links do not support an amount, so the sheet shows it to copy.
    buildLink: ({ value }) => `https://revolut.me/${encodeURIComponent(value)}`,
  }),
  wise: fixed({
    label: 'Wise',
    fieldLabel: 'Wise handle',
    validate: handleValidator(/^[a-z0-9]{3,32}$/, 'Wise handle', 'Enter the Wise handle.'),
    buildLink: ({ value }) => `https://wise.com/pay/me/${encodeURIComponent(value)}`,
  }),
  venmo: fixed({
    label: 'Venmo',
    fieldLabel: 'Venmo username',
    validate: handleValidator(
      /^[A-Za-z0-9_-]{5,30}$/,
      'Venmo username',
      'Enter the Venmo username.',
    ),
    buildLink: ({ value }) => `https://venmo.com/u/${encodeURIComponent(value)}`,
  }),
  monzo: fixed({
    label: 'Monzo',
    fieldLabel: 'Monzo username',
    validate: handleValidator(/^[a-z0-9]{3,30}$/, 'Monzo username', 'Enter the Monzo username.'),
    buildLink: ({ value, amount }) => `https://monzo.me/${encodeURIComponent(value)}/${amount}`,
  }),
  iban: fixed({ label: 'IBAN', fieldLabel: 'IBAN', validate: validateIban }),
  clabe: fixed({ label: 'CLABE (Mexico)', fieldLabel: 'CLABE', validate: validateClabe }),
  pix: fixed({ label: 'Pix (Brazil)', fieldLabel: 'Pix key', validate: validatePix }),
  upi: fixed({
    label: 'UPI (India)',
    fieldLabel: 'UPI ID',
    validate: validateUpi,
    // UPI deep links only make sense in rupees.
    buildLink: ({ value, amount, currency }) =>
      currency === 'INR' ? `upi://pay?pa=${encodeURIComponent(value)}&am=${amount}&cu=INR` : null,
  }),
  other: fixed({ label: 'Other', fieldLabel: 'Payment details', validate: validateOther }),
});

export function validatePaymentValue(kind: PaymentKind, value: string): PaymentValidation {
  return PAYMENT_KINDS[kind].validate(value);
}

/** Pay link built from the fixed templates only, or null when none is safe to give. */
export function payLink(
  kind: PaymentKind,
  value: string,
  amount: number,
  currency: string,
): string | null {
  const entry = PAYMENT_KINDS[kind];
  if (!entry.buildLink) return null;
  const checked = entry.validate(value);
  if (!checked.ok) return null;
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return null;
  const cur = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) return null;
  // The currency's smallest unit (B21c): whole yen and won, cents elsewhere. Below one unit there is nothing to pay.
  const text = amount.toFixed(decimalsFor(cur));
  if (Number(text) <= 0) return null;
  return entry.buildLink({ value: checked.normalized, amount: text, currency: cur });
}

export function formatForDisplay(kind: PaymentKind, value: string): string {
  const checked = validatePaymentValue(kind, value);
  if (!checked.ok) return value.trim();
  return kind === 'iban'
    ? (checked.normalized.match(/.{1,4}/g) ?? []).join(' ')
    : checked.normalized;
}

const SPOKEN: Readonly<Record<string, string>> = {
  '@': ' at ',
  '.': ' dot ',
  _: ' underscore ',
  '-': ' dash ',
  '/': ' slash ',
};

/** Screen-reader text: iban/clabe are read one character at a time, handles speak symbols. */
export function accessibleLabel(kind: PaymentKind, value: string): string {
  const checked = validatePaymentValue(kind, value);
  const text = checked.ok ? checked.normalized : value.replace(/\s+/g, ' ').trim();
  if (kind === 'iban' || kind === 'clabe') {
    return [...text.replace(/\s+/g, '')].join(' ');
  }
  return text
    .replace(/[@._/-]/g, (c) => SPOKEN[c] ?? c)
    .replace(/\s+/g, ' ')
    .trim();
}
