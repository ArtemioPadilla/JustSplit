import * as React from 'react';
import { CheckIcon, PencilIcon, XIcon } from 'lucide-react';
import * as editable from '@zag-js/editable';
import { normalizeProps, useMachine } from '@zag-js/react';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

// Editable — inline click-to-edit text (ROADMAP Epic 21). Base UI ships no
// editable primitive, so per ADR 0009 this depends directly on the
// `@zag-js/editable` state machine (not the full `@ark-ui/react` wrapper),
// wrapped in the same shadcn-style pattern as every other src/components/ui
// file. The machine already owns focus/blur/Enter/Escape handling per the
// WAI-ARIA editable pattern, so this wrapper is pure styling + prop mapping.
export interface EditableProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onValueCommit?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /**
   * Keeps the text readable but starts no edit (plan B19c: an inline edit is a
   * write, blocked while offline). Unlike `disabled`, the Edit button stays
   * focusable and is announced `aria-disabled`, described by `describedBy`.
   */
  readOnly?: boolean;
  /** Id of the element explaining why the edit is unavailable; used only while `readOnly`. */
  describedBy?: string;
  /**
   * What is being edited ("description", "notes"). Names the edit button
   * ("Edit description") and the input, so several Editables on one page are
   * told apart by assistive tech.
   */
  label?: string;
  className?: string;
  /** @default 'click' — clicking the preview text (or the edit button) enters edit mode. */
  activationMode?: 'focus' | 'dblclick' | 'click' | 'none';
}

function Editable({
  value,
  defaultValue,
  onValueChange,
  onValueCommit,
  placeholder = 'Click to edit…',
  disabled,
  readOnly,
  describedBy,
  label,
  className,
  activationMode = 'click',
}: EditableProps) {
  const id = React.useId();
  // Ported behavioral gap (legacy EditableText "does not save when input is
  // empty"): the zag-js machine has no concept of rejecting an empty SUBMIT
  // — it always exits edit mode and fires onValueCommit with whatever value
  // is in the input, even ''. `lastValidValueRef` tracks the last non-empty
  // value; `sendRef` lets the onValueCommit callback (defined once, at
  // machine construction) reach the machine's `send` from `useMachine`'s
  // return value, which does not exist yet at that point in the render —
  // it is populated synchronously right after, before any user interaction
  // can fire the callback.
  const lastValidValueRef = React.useRef(value ?? defaultValue ?? '');
  const sendRef = React.useRef<editable.Service['send'] | null>(null);

  const service = useMachine(editable.machine, {
    id,
    value,
    defaultValue,
    disabled,
    readOnly,
    placeholder,
    activationMode,
    onValueChange: (details) => onValueChange?.(details.value),
    onValueCommit: (details) => {
      if (details.value.trim() === '') {
        // Revert the display (and the machine's internal value) instead of
        // persisting/propagating an empty rename.
        sendRef.current?.({ type: 'VALUE.SET', value: lastValidValueRef.current, src: 'setValue' });
        return;
      }
      lastValidValueRef.current = details.value;
      onValueCommit?.(details.value);
    },
  });
  // react-hooks/refs (React Compiler lint) forbids writing a ref during
  // render — `useLayoutEffect` (not `useEffect`) so `sendRef` is populated
  // before the browser paints and before any user interaction can reach
  // the input's event handlers.
  React.useLayoutEffect(() => {
    sendRef.current = service.send;
  });
  const api = editable.connect(service, normalizeProps);

  // A parent that confirms (or reverts) a value passes a new `defaultValue`;
  // adopt it in place rather than forcing a remount via `key`, which would
  // destroy the focused element. Not while editing: that would clobber typing.
  const editingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    editingRef.current = api.editing;
  });
  const syncedDefaultRef = React.useRef(defaultValue);
  React.useEffect(() => {
    if (defaultValue === undefined || defaultValue === syncedDefaultRef.current) return;
    syncedDefaultRef.current = defaultValue;
    lastValidValueRef.current = defaultValue;
    if (!editingRef.current)
      sendRef.current?.({ type: 'VALUE.SET', value: defaultValue, src: 'setValue' });
  }, [defaultValue]);

  // After Enter/Save the machine unmounts the focused control; put focus back
  // on the Edit button so keyboard users do not land on <body>.
  const wasEditingRef = React.useRef(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (wasEditingRef.current && !api.editing) {
      const active = document.activeElement;
      if (!active || active === document.body || rootRef.current?.contains(active)) {
        rootRef.current?.querySelector<HTMLElement>('[data-part="edit-trigger"]')?.focus();
      }
    }
    wasEditingRef.current = api.editing;
  }, [api.editing]);
  const editLabel = label ? `Edit ${label}` : 'Edit';

  return (
    <div
      {...api.getRootProps()}
      ref={rootRef}
      className={cn('inline-flex items-center gap-1', className)}
    >
      <div {...api.getAreaProps()} className="relative inline-flex">
        <input
          {...api.getInputProps()}
          aria-label={label ?? api.getInputProps()['aria-label']}
          className={cn(
            'h-8 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground',
            'ring-offset-background placeholder:text-muted-foreground',
            'focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          )}
        />
        <span
          {...api.getPreviewProps()}
          // The machine makes the preview a tab stop with a bare "edit" label
          // but gives it no role or key handler, so it is a dead stop. The
          // Edit button is the keyboard path; mouse users still click the text.
          tabIndex={undefined}
          aria-label={undefined}
          className={cn(
            'inline-flex h-8 items-center rounded-md px-2 py-1 text-sm text-foreground',
            !api.empty && 'hover:bg-accent',
            api.empty && 'text-muted-foreground',
            activationMode !== 'none' && 'cursor-text',
          )}
        >
          {api.valueText}
        </span>
      </div>
      <div {...api.getControlProps()} className="flex items-center gap-0.5">
        {!api.editing ? (
          <Button
            {...api.getEditTriggerProps()}
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={editLabel}
            {...(readOnly ? { 'aria-disabled': true, 'aria-describedby': describedBy } : {})}
          >
            <PencilIcon className="size-3.5" />
          </Button>
        ) : (
          <>
            <Button
              {...api.getSubmitTriggerProps()}
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label="Save"
            >
              <CheckIcon className="size-3.5" />
            </Button>
            <Button
              {...api.getCancelTriggerProps()}
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label="Cancel"
            >
              <XIcon className="size-3.5" />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
Editable.displayName = 'Editable';

export { Editable };
