// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InviteCodeInput } from './InviteCodeInput';

/**
 * F10b (spec F10 §3.2, §3.5). Behavior contracts:
 *  - a 4x4 Crockford field, paste-friendly (spaces, dashes, lower case, look-alikes normalised);
 *  - the platform hints that make it easy on a phone (one-time-code autofill, characters keyboard);
 *  - its format is described to assistive tech with aria-describedby;
 *  - Enter submits (the surrounding form decides what that means).
 */
function Harness({ onSubmit }: { onSubmit?: () => void }) {
  const [value, setValue] = React.useState('');
  return <InviteCodeInput value={value} onChange={setValue} onSubmit={onSubmit} />;
}

describe('InviteCodeInput', () => {
  it('is a labelled text field with the one-time-code and characters hints', () => {
    render(<Harness />);
    const input = screen.getByLabelText(/invitation code/i);
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(input).toHaveAttribute('autocapitalize', 'characters');
    expect(input).toHaveAttribute('inputmode', 'text');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).toHaveAttribute('autocorrect', 'off');
    expect(input).toHaveAttribute('placeholder', 'XXXX-XXXX-XXXX-XXXX');
  });

  it('describes the format through aria-describedby', () => {
    render(<Harness />);
    expect(screen.getByLabelText(/invitation code/i)).toHaveAccessibleDescription(
      /16 characters.*four groups of four/i,
    );
  });

  it('formats while typing: upper case, groups of four, look-alikes mapped', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText(/invitation code/i);
    await user.type(input, 'k7qm2xra');
    expect(input).toHaveValue('K7QM-2XRA');
    await user.type(input, '9fjdtw4p');
    expect(input).toHaveValue('K7QM-2XRA-9FJD-TW4P');
    await user.type(input, 'zzzz');
    expect(input).toHaveValue('K7QM-2XRA-9FJD-TW4P');
  });

  it('a pasted code in any shape lands normalised', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText(/invitation code/i);
    await user.click(input);
    await user.paste(' k7qm 2xra-9fjd tw4p ');
    expect(input).toHaveValue('K7QM-2XRA-9FJD-TW4P');
    await user.clear(input);
    await user.paste('OIL0-1l1o-aaaa-bbbb');
    expect(input).toHaveValue('0110-1110-AAAA-BBBB');
  });

  it('deleting back through a dash works', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText(/invitation code/i);
    await user.type(input, 'k7qm2');
    await user.keyboard('{Backspace}{Backspace}');
    expect(input).toHaveValue('K7Q');
  });

  it('Enter calls onSubmit', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<Harness onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/invitation code/i), 'k7qm{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('marks itself invalid and appends the error to its description', () => {
    render(
      <InviteCodeInput
        value="K7QM"
        onChange={() => {}}
        invalid
        errorId="code-error"
        describedBy="code-error"
      />,
    );
    const input = screen.getByLabelText(/invitation code/i);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toContain('code-error');
  });

  it('reports a change event once per edit', () => {
    const onChange = vi.fn();
    render(<InviteCodeInput value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/invitation code/i), { target: { value: 'abcd' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('ABCD');
  });
});
