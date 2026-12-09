import * as React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatInviteCode, sanitizeInviteInput } from '@/domain/inviteCode';
import { cn } from '@/lib/utils';

export interface InviteCodeInputProps {
  /** The formatted value (`XXXX-XXXX-…`), owned by the parent. */
  value: string;
  /** Called with the formatted value on every edit, paste included. */
  onChange: (formatted: string) => void;
  /** Enter in the field (the surrounding form decides what it does). */
  onSubmit?: () => void;
  invalid?: boolean;
  disabled?: boolean;
  /** Extra ids to append to `aria-describedby` (an error message, for example). */
  describedBy?: string;
  id?: string;
  label?: string;
  className?: string;
  /** The field's ref, for focusing it after an error. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

/** Where the caret belongs in the formatted value after `significant` code characters. */
const caretAfter = (significant: number): number =>
  significant + Math.max(0, Math.floor((significant - 1) / 4));

/**
 * The 4x4 invitation code field (F10b, spec F10 §3.2, §3.5). A plain text input that formats as you type
 * and paste: upper case, groups of four, look-alikes mapped (O to 0, I and L to 1; the alphabet is Crockford
 * base32), stray characters dropped. `autocomplete="one-time-code"` lets a phone offer a code from a message,
 * `autocapitalize="characters"` opens the keyboard in capitals, and the format is described through
 * `aria-describedby` rather than a placeholder alone.
 */
export function InviteCodeInput({
  value,
  onChange,
  onSubmit,
  invalid,
  disabled,
  describedBy,
  id,
  label = 'Invitation code',
  className,
  inputRef,
}: InviteCodeInputProps) {
  const autoId = React.useId();
  const inputId = id ?? `invite-code-${autoId}`;
  const hintId = `${inputId}-hint`;
  const localRef = React.useRef<HTMLInputElement | null>(null);
  const innerRef = inputRef ?? localRef;
  const caret = React.useRef<number | null>(null);

  // Put the caret back where the person was typing: formatting inserts dashes the browser does not know about.
  React.useLayoutEffect(() => {
    const input = innerRef.current;
    if (input && caret.current !== null && document.activeElement === input) {
      const position = caretAfter(caret.current);
      input.setSelectionRange(position, position);
    }
    caret.current = null;
  }, [value, innerRef]);

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const raw = event.target.value;
    const at = event.target.selectionStart ?? raw.length;
    caret.current = sanitizeInviteInput(raw.slice(0, at)).length;
    onChange(formatInviteCode(raw));
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        ref={innerRef}
        id={inputId}
        type="text"
        value={value}
        onChange={handleChange}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
        disabled={disabled}
        inputMode="text"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        placeholder="XXXX-XXXX-XXXX-XXXX"
        aria-invalid={invalid ? true : undefined}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(' ')}
        // Monospace and wide tracking: groups of four read as groups, and 0/O, 1/l stay distinct.
        className="h-11 font-mono text-base uppercase tracking-widest"
      />
      <p id={hintId} className="text-xs text-muted-foreground">
        16 characters, in four groups of four. Letters and numbers only. Spaces, dashes and lower
        case are fine, so you can paste it as it came.
      </p>
    </div>
  );
}
