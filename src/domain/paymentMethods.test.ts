import { describe, expect, it } from 'vitest';
import {
  PAYMENT_KINDS,
  accessibleLabel,
  formatForDisplay,
  payLink,
  validatePaymentValue,
  type PaymentKind,
} from './paymentMethods';

const KINDS: PaymentKind[] = [
  'paypal',
  'revolut',
  'wise',
  'venmo',
  'monzo',
  'iban',
  'clabe',
  'pix',
  'upi',
  'other',
];

function ok(kind: PaymentKind, value: string) {
  const r = validatePaymentValue(kind, value);
  expect(r.ok, `${kind} ${value}`).toBe(true);
  return r.ok ? r.normalized : '';
}

function reason(kind: PaymentKind, value: string) {
  const r = validatePaymentValue(kind, value);
  expect(r.ok, `${kind} ${value}`).toBe(false);
  return r.ok ? '' : r.reason;
}

describe('PAYMENT_KINDS table', () => {
  it('has every kind with labels and is deeply frozen', () => {
    expect(Object.keys(PAYMENT_KINDS).sort()).toEqual([...KINDS].sort());
    expect(Object.isFrozen(PAYMENT_KINDS)).toBe(true);
    for (const k of KINDS) {
      const e = PAYMENT_KINDS[k];
      expect(Object.isFrozen(e)).toBe(true);
      expect(e.label.length).toBeGreaterThan(0);
      expect(e.fieldLabel.length).toBeGreaterThan(0);
      expect(typeof e.validate).toBe('function');
    }
  });

  it('only the providers with a template have a link builder', () => {
    const withLink = KINDS.filter((k) => PAYMENT_KINDS[k].buildLink !== undefined).sort();
    expect(withLink).toEqual(['monzo', 'paypal', 'revolut', 'upi', 'venmo', 'wise']);
  });
});

describe('validatePaymentValue: handles', () => {
  it('paypal', () => {
    expect(ok('paypal', ' anaruiz ')).toBe('anaruiz');
    reason('paypal', 'ana.ruiz');
    reason('paypal', '');
    reason('paypal', 'a'.repeat(21));
  });
  it('revolut', () => {
    expect(ok('revolut', 'ana.ruiz_1')).toBe('ana.ruiz_1');
    reason('revolut', 'ab');
    reason('revolut', 'Ana');
    reason('revolut', 'ana ruiz');
  });
  it('wise', () => {
    expect(ok('wise', 'anaruiz1')).toBe('anaruiz1');
    reason('wise', 'ana_ruiz');
    reason('wise', 'ab');
  });
  it('venmo', () => {
    expect(ok('venmo', 'Ana-Ruiz_1')).toBe('Ana-Ruiz_1');
    reason('venmo', 'ana');
    reason('venmo', 'ana.ruiz');
  });
  it('monzo', () => {
    expect(ok('monzo', 'anaruiz')).toBe('anaruiz');
    reason('monzo', 'Ana');
    reason('monzo', 'ab');
  });
});

describe('validatePaymentValue: IBAN', () => {
  it('accepts known-valid IBANs and normalizes them', () => {
    expect(ok('iban', 'GB82 WEST 1234 5698 7654 32')).toBe('GB82WEST12345698765432');
    expect(ok('iban', 'DE89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
    expect(ok('iban', 'es91 2100 0418 4502 0005 1332')).toBe('ES9121000418450200051332');
    expect(ok('iban', 'FR14 2004 1010 0505 0001 3M02 606')).toBe('FR1420041010050500013M02606');
    expect(ok('iban', 'IT60 X054 2811 1010 0000 0123 456')).toBe('IT60X0542811101000000123456');
    expect(ok('iban', 'NL91 ABNA 0417 1643 00')).toBe('NL91ABNA0417164300');
  });

  it('rejects bad check digits with a typo hint', () => {
    expect(reason('iban', 'GB82 WEST 1234 5698 7654 33')).toMatch(/check digits/i);
  });
  it('rejects wrong length for the country', () => {
    expect(reason('iban', 'DE89 3704 0044 0532 0130 0')).toMatch(/length/i);
  });
  it('rejects unknown country, junk and empty', () => {
    reason('iban', 'XX00 1234');
    reason('iban', 'not an iban');
    reason('iban', '');
    reason('iban', 'MX00 0000 0000 0000 0000');
  });
});

describe('validatePaymentValue: CLABE', () => {
  it('accepts a known-valid CLABE and strips separators', () => {
    expect(ok('clabe', '032180000118359719')).toBe('032180000118359719');
    expect(ok('clabe', '0321 8000 0118 3597 19')).toBe('032180000118359719');
  });
  it('rejects a wrong check digit', () => {
    expect(reason('clabe', '032180000118359718')).toMatch(/check digit/i);
  });
  it('rejects wrong length and non-digits', () => {
    reason('clabe', '03218000011835971');
    reason('clabe', '0321800001183597190');
    reason('clabe', '03218000011835971x');
  });
});

describe('validatePaymentValue: Pix', () => {
  it('accepts email, phone, CPF, CNPJ and random key', () => {
    expect(ok('pix', 'Ana@Example.com')).toBe('ana@example.com');
    expect(ok('pix', '+55 (11) 91234-5678')).toBe('+5511912345678');
    expect(ok('pix', '123.456.789-09')).toBe('12345678909');
    expect(ok('pix', '12.345.678/0001-95')).toBe('12345678000195');
    expect(ok('pix', '123E4567-E89B-12D3-A456-426614174000')).toBe(
      '123e4567-e89b-12d3-a456-426614174000',
    );
  });
  it('rejects anything else', () => {
    reason('pix', 'ana');
    reason('pix', '12345');
    reason('pix', '+1 555 123 4567');
    reason('pix', '123e4567-e89b-12d3-a456');
  });
});

describe('validatePaymentValue: UPI', () => {
  it('accepts name@handle', () => {
    expect(ok('upi', 'Ana.Ruiz@okhdfcbank')).toBe('ana.ruiz@okhdfcbank');
    expect(ok('upi', '9876543210@ybl')).toBe('9876543210@ybl');
  });
  it('rejects malformed VPAs', () => {
    reason('upi', 'anaruiz');
    reason('upi', '@ybl');
    reason('upi', 'ana@');
    reason('upi', 'ana@bank@x');
    reason('upi', 'ana ruiz@ybl');
  });
});

describe('validatePaymentValue: other', () => {
  it('accepts free text up to 120 chars, trimmed', () => {
    expect(ok('other', '  Bizum 600 000 000  ')).toBe('Bizum 600 000 000');
    ok('other', 'x'.repeat(120));
  });
  it('rejects empty and too long', () => {
    reason('other', '   ');
    reason('other', 'x'.repeat(121));
  });
  it('gives plain sentences as reasons', () => {
    for (const k of KINDS) {
      expect(reason(k, '')).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe('payLink', () => {
  it('paypal: paypal.me/<h>/<amount><CUR> with 2 decimals', () => {
    expect(payLink('paypal', 'anaruiz', 112.5, 'EUR')).toBe('https://paypal.me/anaruiz/112.50EUR');
    expect(payLink('paypal', 'anaruiz', 10, 'usd')).toBe('https://paypal.me/anaruiz/10.00USD');
    expect(payLink('paypal', 'anaruiz', 0.1 + 0.2, 'EUR')).toBe(
      'https://paypal.me/anaruiz/0.30EUR',
    );
  });
  it('revolut, wise and venmo ignore the amount', () => {
    expect(payLink('revolut', 'ana.ruiz', 5, 'EUR')).toBe('https://revolut.me/ana.ruiz');
    expect(payLink('wise', 'anaruiz', 5, 'EUR')).toBe('https://wise.com/pay/me/anaruiz');
    expect(payLink('venmo', 'Ana-Ruiz', 5, 'USD')).toBe('https://venmo.com/u/Ana-Ruiz');
  });
  it('monzo: monzo.me/<h>/<amount>', () => {
    expect(payLink('monzo', 'anaruiz', 7, 'GBP')).toBe('https://monzo.me/anaruiz/7.00');
  });
  it('upi only for INR, with the VPA url-encoded', () => {
    expect(payLink('upi', 'ana@ybl', 250, 'INR')).toBe('upi://pay?pa=ana%40ybl&am=250.00&cu=INR');
    expect(payLink('upi', 'ana@ybl', 250, 'inr')).toBe('upi://pay?pa=ana%40ybl&am=250.00&cu=INR');
    expect(payLink('upi', 'ana@ybl', 250, 'EUR')).toBeNull();
  });
  it('returns null for kinds without a template', () => {
    expect(payLink('iban', 'GB82 WEST 1234 5698 7654 32', 5, 'GBP')).toBeNull();
    expect(payLink('clabe', '032180000118359719', 5, 'MXN')).toBeNull();
    expect(payLink('pix', 'ana@example.com', 5, 'BRL')).toBeNull();
    expect(payLink('other', 'anything', 5, 'EUR')).toBeNull();
  });
  it('never linkifies "other", even a phishing-style URL', () => {
    expect(payLink('other', 'https://evil.example', 5, 'EUR')).toBeNull();
    expect(payLink('other', 'paypal.me/ana', 5, 'EUR')).toBeNull();
  });
  it('returns null for invalid values, so nothing injectable is linked', () => {
    expect(payLink('paypal', 'ana/../evil', 5, 'EUR')).toBeNull();
    expect(payLink('paypal', 'https://evil.example', 5, 'EUR')).toBeNull();
    expect(payLink('revolut', 'a?b=c', 5, 'EUR')).toBeNull();
    expect(payLink('upi', 'x@y&pa=evil', 5, 'INR')).toBeNull();
  });
  it('returns null for unusable amounts or currency', () => {
    expect(payLink('paypal', 'anaruiz', Number.NaN, 'EUR')).toBeNull();
    expect(payLink('paypal', 'anaruiz', -1, 'EUR')).toBeNull();
    expect(payLink('paypal', 'anaruiz', 0, 'EUR')).toBeNull();
    expect(payLink('paypal', 'anaruiz', 5, 'EU')).toBeNull();
    expect(payLink('paypal', 'anaruiz', 5, 'EUR?x=1')).toBeNull();
  });
});

describe('formatForDisplay', () => {
  it('groups IBANs in fours', () => {
    expect(formatForDisplay('iban', 'gb82west12345698765432')).toBe('GB82 WEST 1234 5698 7654 32');
  });
  it('normalizes everything else', () => {
    expect(formatForDisplay('upi', ' Ana@YBL ')).toBe('ana@ybl');
    expect(formatForDisplay('paypal', ' anaruiz ')).toBe('anaruiz');
    expect(formatForDisplay('clabe', '0321 8000 0118 3597 19')).toBe('032180000118359719');
  });
  it('falls back to the trimmed text for invalid values', () => {
    expect(formatForDisplay('iban', ' nope ')).toBe('nope');
  });
});

describe('accessibleLabel', () => {
  it('separates iban and clabe characters so they are read one by one', () => {
    expect(accessibleLabel('iban', 'GB82 WEST')).toBe('G B 8 2 W E S T');
    expect(accessibleLabel('clabe', '032180000118359719')).toBe(
      '0 3 2 1 8 0 0 0 0 1 1 8 3 5 9 7 1 9',
    );
  });
  it('speaks symbols for handle-like kinds', () => {
    expect(accessibleLabel('upi', 'ana@ybl')).toBe('ana at ybl');
    expect(accessibleLabel('revolut', 'ana.ruiz')).toBe('ana dot ruiz');
  });
});

describe('payLink: B21c money rules (ADR 0020)', () => {
  it("writes the amount in the currency's own decimals (JPY/KRW have none)", () => {
    expect(payLink('paypal', 'anaruiz', 1500, 'JPY')).toBe('https://paypal.me/anaruiz/1500JPY');
    expect(payLink('paypal', 'anaruiz', 1500, 'krw')).toBe('https://paypal.me/anaruiz/1500KRW');
    expect(payLink('paypal', 'anaruiz', 12.5, 'MXN')).toBe('https://paypal.me/anaruiz/12.50MXN');
  });

  it("gives no link for an amount below the currency's smallest unit", () => {
    expect(payLink('paypal', 'anaruiz', 0.4, 'JPY')).toBeNull();
    expect(payLink('paypal', 'anaruiz', 0.004, 'EUR')).toBeNull();
  });

  it('gives no link above MAX_AMOUNT (numeric(14,2))', () => {
    expect(payLink('paypal', 'anaruiz', 999999999999.99, 'EUR')).toBe(
      'https://paypal.me/anaruiz/999999999999.99EUR',
    );
    expect(payLink('paypal', 'anaruiz', 1e12, 'EUR')).toBeNull();
  });
});
