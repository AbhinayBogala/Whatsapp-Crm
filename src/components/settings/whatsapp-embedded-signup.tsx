'use client';

// ============================================================
// "Connect WhatsApp" — Meta Embedded Signup (v4).
//
// Follows Meta's implementation guide:
// https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation
//
//   1. Load the Facebook JavaScript SDK and FB.init it with the app id.
//   2. On click, FB.login with the Embedded Signup configuration id,
//      response_type 'code' and override_default_response_type true.
//   3. Meta reports back through TWO channels that arrive in either
//      order:
//        - a window 'message' event of type WA_EMBEDDED_SIGNUP with
//          the customer's waba_id and phone_number_id
//        - the FB.login callback with the exchangeable `code`
//   4. As soon as both are in hand, POST them to
//      /api/whatsapp/embedded-signup, which exchanges the code,
//      subscribes the app to the WABA, registers the number and saves.
//      If the message never arrives, the code is sent on its own and
//      the server finds the WABA and number from the token.
//
// The code lives for about 30 seconds, so nothing waits on the user
// between the popup closing and that POST.
//
// Renders nothing unless NEXT_PUBLIC_META_APP_ID and
// NEXT_PUBLIC_META_CONFIG_ID are set, so installs that only use the
// manual credentials form are unaffected.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, MessageCircle } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { NoAutofillInput } from '@/components/settings/no-autofill-input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

const APP_ID = process.env.NEXT_PUBLIC_META_APP_ID ?? '';
const CONFIG_ID = process.env.NEXT_PUBLIC_META_CONFIG_ID ?? '';

/** Graph API version the SDK targets — Meta's guide: "the latest API version". */
const SDK_GRAPH_VERSION = 'v27.0';
const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';
const SDK_SCRIPT_ID = 'facebook-jssdk';

/**
 * FB.init parameters — Meta's Embedded Signup guide, verbatim.
 */
const FB_INIT_PARAMS = {
  appId: APP_ID,
  autoLogAppEvents: true,
  xfbml: true,
  version: SDK_GRAPH_VERSION,
} as const;

/**
 * FB.login options — Meta's Embedded Signup guide, verbatim:
 *
 *   config_id                       the Facebook Login for Business
 *                                   configuration (NEXT_PUBLIC_META_CONFIG_ID).
 *                                   It must be a configuration whose login
 *                                   variation is "WhatsApp Embedded Signup" —
 *                                   with any other variation the popup only
 *                                   signs the user in and closes.
 *   response_type 'code'            + override_default_response_type true
 *   extras.setup {}                 no prefilled business data
 *
 * `extras` holds ONLY `setup`, as in the current (v4) guide. The older
 * `featureType` and `sessionInfoVersion: '3'` keys belong to Embedded
 * Signup v2/v3, which Meta retired on 15 October 2026; v4 posts the
 * WA_EMBEDDED_SIGNUP session info without being asked.
 *
 * There is deliberately NO `scope`: with a config_id the permissions
 * come from the configuration, and a scope would turn this into a
 * plain Facebook Login.
 */
const FB_LOGIN_OPTIONS = {
  config_id: CONFIG_ID,
  response_type: 'code',
  override_default_response_type: true,
  extras: {
    setup: {},
  },
} as const;

/** Dialog parameters worth showing — what the SDK really sent to Meta. */
const DIALOG_PARAMS_SHOWN = [
  'app_id',
  'client_id',
  'config_id',
  'response_type',
  'override_default_response_type',
  'extras',
  'scope',
  'display',
] as const;

/** How long to wait for the session-info message once the code has arrived. */
const SESSION_INFO_WAIT_MS = 2500;

interface FacebookSdk {
  init(params: {
    appId: string;
    autoLogAppEvents: boolean;
    xfbml: boolean;
    version: string;
  }): void;
  login(
    callback: (response: {
      authResponse?: { code?: string } | null;
      status?: string;
    }) => void,
    options: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

interface SessionInfo {
  event: string;
  wabaId: string | null;
  phoneNumberId: string | null;
}

type Phase = 'idle' | 'popup' | 'saving';

/**
 * Codes already posted to the server, for the life of the page. A code
 * is single-use, so it must go out exactly once — this holds even if
 * the component remounts or both of Meta's callbacks fire together,
 * which a per-instance ref alone would not guarantee.
 */
const postedCodes = new Set<string>();

export function isEmbeddedSignupConfigured(): boolean {
  return APP_ID !== '' && CONFIG_ID !== '';
}

export function WhatsAppEmbeddedSignup({
  disabled = false,
  connected = false,
  onConnected,
}: {
  /** True when the caller may not link a number (role or platform gate). */
  disabled?: boolean;
  /** True when a number is already connected — changes the button label. */
  connected?: boolean;
  /** Called after a successful save so the parent can reload its state. */
  onConnected?: () => void | Promise<void>;
}) {
  const t = useTranslations('Settings.whatsapp');

  const [sdkReady, setSdkReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [pin, setPin] = useState('');
  const [generatedPin, setGeneratedPin] = useState<string | null>(null);

  // One attempt's worth of state. Refs, not state: the message event
  // and the FB.login callback both need the latest value synchronously.
  const sessionRef = useRef<SessionInfo | null>(null);
  const codeRef = useRef<string | null>(null);
  const submittedRef = useRef(false);
  // The addresses Meta's dialog was opened with — the code is bound to
  // one of them, and the server has to send the same one back.
  const dialogRef = useRef<{
    pageUrl: string;
    redirectUri: string | null;
    fallbackRedirectUri: string | null;
    /** Selected query parameters of the dialog URL, plus its version. */
    params: Record<string, string>;
  } | null>(null);
  // Same thing as state, for the "Technical details" panel.
  const [dialogParams, setDialogParams] = useState<Record<string, string> | null>(null);
  // Did any WA_EMBEDDED_SIGNUP message arrive during the last attempt?
  const [sessionSeen, setSessionSeen] = useState<boolean | null>(null);
  const waitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinRef = useRef('');
  useEffect(() => {
    pinRef.current = pin;
  }, [pin]);
  // True only once the user has typed or pasted into the PIN field
  // themselves. A PIN the browser autofilled must never be sent: it
  // would become the number's two-step verification PIN.
  const pinTypedRef = useRef(false);

  // ---- 1. Load + init the SDK --------------------------------
  useEffect(() => {
    if (!isEmbeddedSignupConfigured()) return;

    const init = () => {
      window.FB?.init({ ...FB_INIT_PARAMS });
      console.info('[embedded-signup] FB.init', FB_INIT_PARAMS);
      setSdkReady(true);
    };

    if (window.FB) {
      init();
      return;
    }

    window.fbAsyncInit = init;
    if (!document.getElementById(SDK_SCRIPT_ID)) {
      const script = document.createElement('script');
      script.id = SDK_SCRIPT_ID;
      script.src = SDK_SRC;
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      document.body.appendChild(script);
    }
  }, []);

  const clearWaitTimer = () => {
    if (waitTimerRef.current) {
      clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
  };

  // ---- 4. Send code + ids to the server -----------------------
  const submit = useCallback(async () => {
    // The session info is optional: when the popup's message never
    // arrived, or its FINISH variant carries no ids, the server looks
    // the WABA and phone number up from the token instead.
    const session = sessionRef.current;
    const code = codeRef.current;
    if (!code || submittedRef.current || postedCodes.has(code)) return;
    submittedRef.current = true;
    postedCodes.add(code);
    clearWaitTimer();

    setPhase('saving');
    try {
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // The app id FB.init used, so the server can confirm it
          // redeems the code as the same app.
          app_id: APP_ID,
          page_url: dialogRef.current?.pageUrl,
          dialog_redirect_uri: dialogRef.current?.redirectUri ?? undefined,
          dialog_fallback_redirect_uri:
            dialogRef.current?.fallbackRedirectUri ?? undefined,
          dialog_params: dialogRef.current?.params,
          code,
          waba_id: session?.wabaId ?? undefined,
          phone_number_id: session?.phoneNumberId ?? undefined,
          event: session?.event,
          pin: (pinTypedRef.current && pinRef.current) || undefined,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        success?: boolean;
        saved?: boolean;
        error?: string;
        generated_pin?: string | null;
        meta?: {
          code?: number | null;
          step?: string | null;
          fbtrace_id?: string | null;
          message?: string | null;
          sent_params?: string[] | null;
          client_id?: string | null;
          browser_app_id?: string | null;
          redirect_uri?: string | null;
          redirect_uri_reason?: string | null;
          session_info?: string | null;
          dialog_redirect_uri?: string | null;
          dialog_fallback_redirect_uri?: string | null;
          dialog_params?: Record<string, string> | null;
        } | null;
      } | null;

      if (!res.ok || !payload?.saved) {
        // Meta's own words under the friendly text: the summary alone
        // cannot tell an expired code from a wrong App Secret.
        const meta = payload?.meta;
        const details = meta
          ? [
              meta.message ? `${t('metaErrorMessage')}: ${meta.message}` : null,
              meta.step ? `${t('metaErrorStep')}: ${meta.step}` : null,
              meta.code != null ? `${t('metaErrorCode')}: ${meta.code}` : null,
              meta.fbtrace_id ? `${t('metaErrorTrace')}: ${meta.fbtrace_id}` : null,
              // Exactly which parameters the code exchange sent (names
              // only) and for which app — to check against Meta's error.
              meta.sent_params?.length
                ? `params: ${meta.sent_params.join(', ')}`
                : null,
              meta.client_id ? `server client_id: ${meta.client_id}` : null,
              `browser app id: ${meta.browser_app_id ?? APP_ID}`,
              meta.redirect_uri_reason
                ? `redirect_uri sent: ${meta.redirect_uri === null || meta.redirect_uri === undefined ? '(none)' : meta.redirect_uri === '' ? '(empty)' : meta.redirect_uri} [${meta.redirect_uri_reason}]`
                : null,
              meta.session_info ? `session info: ${meta.session_info}` : null,
              meta.session_info
                ? `dialog redirect_uri: ${meta.dialog_redirect_uri ?? '(not captured)'}`
                : null,
              meta.session_info
                ? `dialog fallback_redirect_uri: ${meta.dialog_fallback_redirect_uri ?? '(not captured)'}`
                : null,
              meta.dialog_params && Object.keys(meta.dialog_params).length
                ? `dialog params: ${Object.entries(meta.dialog_params)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')}`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : '';
        toast.error(payload?.error || t('embeddedFailed'), {
          description: details || undefined,
          duration: details ? 30000 : 10000,
        });
        return;
      }

      setGeneratedPin(payload.generated_pin ?? null);
      setPin('');
      if (payload.success) {
        toast.success(t('embeddedConnected'));
      } else {
        // Saved, but /register failed — the page's own banner explains.
        toast.error(payload.error || t('embeddedRegisterFailed'), {
          duration: 10000,
        });
      }
      await onConnected?.();
    } catch {
      toast.error(t('embeddedFailed'));
    } finally {
      setPhase('idle');
    }
  }, [onConnected, t]);

  // ---- 3a. Session info: the WA_EMBEDDED_SIGNUP message --------
  useEffect(() => {
    if (!isEmbeddedSignupConfigured()) return;

    const onMessage = (event: MessageEvent) => {
      // Meta's guide checks the origin exactly this way.
      if (typeof event.origin !== 'string' || !event.origin.endsWith('facebook.com')) {
        return;
      }
      let data: {
        type?: string;
        event?: string;
        data?: {
          phone_number_id?: string;
          waba_id?: string;
          current_step?: string;
          error_message?: string;
        };
      };
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        // The SDK posts other, non-JSON messages on this channel too.
        return;
      }
      if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;
      // Any message of this type proves Meta's Embedded Signup flow ran.
      setSessionSeen(true);

      if (data.event === 'CANCEL') {
        // Abandoned part-way. The FB.login callback also fires (with
        // no code) and resets the button; nothing to send.
        sessionRef.current = null;
        return;
      }
      if (data.event === 'ERROR') {
        sessionRef.current = null;
        toast.error(data.data?.error_message || t('embeddedFailed'), {
          duration: 10000,
        });
        return;
      }
      if (typeof data.event === 'string' && data.event.startsWith('FINISH')) {
        sessionRef.current = {
          event: data.event,
          wabaId: data.data?.waba_id ? String(data.data.waba_id) : null,
          phoneNumberId: data.data?.phone_number_id
            ? String(data.data.phone_number_id)
            : null,
        };
        void submit();
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [submit, t]);

  useEffect(() => clearWaitTimer, []);

  // ---- 2. Launch the popup ------------------------------------
  const launch = () => {
    const FB = window.FB;
    if (!FB) return;
    if (pinTypedRef.current && pin && !/^\d{6}$/.test(pin)) {
      toast.error(t('embeddedPinInvalid'));
      return;
    }

    sessionRef.current = null;
    codeRef.current = null;
    submittedRef.current = false;
    clearWaitTimer();
    setGeneratedPin(null);
    setPhase('popup');

    // Record the addresses the SDK opens Meta's dialog with. The code
    // comes back bound to one of them (normally none; the page URL when
    // the popup has to fall back to a redirect), and only the dialog
    // URL says exactly what they were. window.open is wrapped just for
    // the duration of the FB.login call, which opens the popup
    // synchronously, and is always put back.
    dialogRef.current = {
      pageUrl: window.location.href,
      redirectUri: null,
      fallbackRedirectUri: null,
      params: {},
    };
    setDialogParams(null);
    setSessionSeen(false);
    const originalOpen = window.open;
    window.open = function (...args: Parameters<typeof window.open>) {
      try {
        const target = args[0];
        const href = target ? String(target) : '';
        if (dialogRef.current && /facebook\.com\/.*dialog\/oauth/.test(href)) {
          const url = new URL(href);
          const params = url.searchParams;
          dialogRef.current.redirectUri = params.get('redirect_uri');
          dialogRef.current.fallbackRedirectUri = params.get('fallback_redirect_uri');
          // What the SDK actually asked Meta for. A missing config_id
          // here means Embedded Signup was never requested.
          const shown: Record<string, string> = {
            version: /\/(v\d+\.\d+)\//.exec(url.pathname)?.[1] ?? '(none)',
          };
          for (const key of DIALOG_PARAMS_SHOWN) {
            shown[key] = params.get(key) ?? '(absent)';
          }
          dialogRef.current.params = shown;
          setDialogParams(shown);
          console.info('[embedded-signup] dialog opened with', shown);
        }
      } catch {
        // Diagnostics only — never get in the way of the popup.
      }
      return originalOpen.apply(window, args);
    } as typeof window.open;

    try {
      launchLogin(FB);
    } finally {
      window.open = originalOpen;
    }
  };

  const launchLogin = (FB: FacebookSdk) => {
    // 3b. The callback must be a plain (non-async) function — the SDK
    // rejects async callbacks.
    FB.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          // Popup closed or permission declined.
          setPhase('idle');
          return;
        }
        codeRef.current = code;
        if (sessionRef.current) {
          void submit();
          return;
        }
        // The session-info message normally lands first. Give it a
        // moment, then go ahead with the code alone — the server can
        // find the account from the token. Not longer: the code is
        // only good for ~30 seconds.
        waitTimerRef.current = setTimeout(() => {
          void submit();
        }, SESSION_INFO_WAIT_MS);
      },
      // A fresh copy: the SDK may add to the object it is given.
      { ...FB_LOGIN_OPTIONS, extras: { ...FB_LOGIN_OPTIONS.extras, setup: {} } },
    );
    console.info('[embedded-signup] FB.login options', FB_LOGIN_OPTIONS);
  };

  if (!isEmbeddedSignupConfigured()) return null;

  const busy = phase !== 'idle';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">{t('embeddedTitle')}</CardTitle>
        <CardDescription className="text-muted-foreground">
          {t('embeddedDescription')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {generatedPin && (
          <Alert className="bg-card border-primary/40">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="size-5 text-primary mt-0.5 shrink-0" />
              <div className="flex-1">
                <AlertTitle className="text-foreground mb-1">
                  {t('embeddedPinTitle')}
                </AlertTitle>
                <AlertDescription className="text-muted-foreground text-sm">
                  <span className="block font-mono text-lg tracking-[0.3em] text-foreground">
                    {generatedPin}
                  </span>
                  {t('embeddedPinBody')}
                </AlertDescription>
              </div>
            </div>
          </Alert>
        )}

        <div className="space-y-2">
          <Label htmlFor="embedded-signup-pin" className="text-foreground">
            {t('embeddedPinLabel')}
          </Label>
          <NoAutofillInput
            secret
            id="embedded-signup-pin"
            name="wa-embedded-signup-registration-pin"
            type="text"
            inputMode="numeric"
            maxLength={6}
            onKeyDown={() => {
              pinTypedRef.current = true;
            }}
            onPaste={() => {
              pinTypedRef.current = true;
            }}
            placeholder="••••••"
            value={pin}
            disabled={disabled || busy}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="sm:w-40"
          />
          <p className="text-xs text-muted-foreground">{t('embeddedPinHint')}</p>
        </div>

        <Button
          onClick={launch}
          disabled={disabled || busy || !sdkReady}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <MessageCircle className="size-4" />
          )}
          {phase === 'saving'
            ? t('embeddedSaving')
            : phase === 'popup'
              ? t('embeddedWaiting')
              : connected
                ? t('embeddedReconnect')
                : t('embeddedConnect')}
        </Button>

        {/* Exactly what this build passes to Meta's SDK, and — after an
            attempt — what the SDK then put in the dialog URL. */}
        <details className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">
            {t('embeddedTechDetails')}
          </summary>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-foreground">
            {[
              `FB.init(${JSON.stringify(FB_INIT_PARAMS, null, 2)})`,
              `FB.login(callback, ${JSON.stringify(FB_LOGIN_OPTIONS, null, 2)})`,
              `scope: (not sent)`,
              dialogParams
                ? `Last dialog URL parameters:\n${JSON.stringify(dialogParams, null, 2)}`
                : 'Last dialog URL parameters: (click Connect WhatsApp first)',
              sessionSeen === null
                ? null
                : `WA_EMBEDDED_SIGNUP message received: ${sessionSeen ? 'yes' : 'no'}`,
            ]
              .filter(Boolean)
              .join('\n\n')}
          </pre>
        </details>
      </CardContent>
    </Card>
  );
}
