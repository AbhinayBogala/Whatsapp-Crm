'use client';

import * as React from 'react';

import { Input } from '@/components/ui/input';

/**
 * An input the browser's password manager cannot fill.
 *
 * Chrome reads "text field followed by a password field" as a login
 * form and drops the saved email and password into it — here that put
 * an email in the WABA ID field and a password in the access-token and
 * PIN fields. `autocomplete="off"` alone does not stop it, so three
 * things are combined:
 *
 *   1. `autoComplete` — "off" for plain text, "new-password" for
 *      secrets (the one value Chrome honours on a password field).
 *   2. A `name` that looks nothing like a login field, plus the
 *      opt-out attributes password-manager extensions look for.
 *   3. The field is read-only until the user points at or focuses it,
 *      and any change that arrives before then is ignored. Autofill
 *      runs on page load, without either, so nothing it writes can
 *      reach the form state — or the request the buttons send.
 */
export function NoAutofillInput({
  secret = false,
  name,
  onChange,
  onFocus,
  onPointerDown,
  readOnly,
  ...props
}: Omit<React.ComponentProps<'input'>, 'autoComplete' | 'name'> & {
  /** Unique, non-login field name, e.g. "wa-business-account-id". */
  name: string;
  /** True for tokens and PINs: uses autocomplete="new-password". */
  secret?: boolean;
}) {
  const [armed, setArmed] = React.useState(false);

  return (
    <Input
      {...props}
      name={name}
      autoComplete={secret ? 'new-password' : 'off'}
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      data-1p-ignore="true"
      data-lpignore="true"
      data-bwignore="true"
      data-form-type="other"
      readOnly={readOnly || !armed}
      onPointerDown={(e) => {
        setArmed(true);
        onPointerDown?.(e);
      }}
      onFocus={(e) => {
        setArmed(true);
        onFocus?.(e);
      }}
      onChange={(e) => {
        // Nothing the user has not touched may change the value.
        if (!armed) return;
        onChange?.(e);
      }}
    />
  );
}
