import { useCallback, useEffect, useState } from 'react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import {
  requestCheckoutSession,
  requestCustomerPortal,
} from '../services/subscriptionApi';

const STRIPE_PUBLISHABLE_KEY =
  import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY?.trim() || '';

let cachedStripePromise: Promise<Stripe | null> | null = null;

export function getStripeClientPromise(): Promise<Stripe | null> {
  if (!STRIPE_PUBLISHABLE_KEY) {
    return Promise.resolve(null);
  }
  if (!cachedStripePromise) {
    cachedStripePromise = loadStripe(STRIPE_PUBLISHABLE_KEY).catch(() => {
      cachedStripePromise = null;
      return null;
    });
  }
  return cachedStripePromise;
}

export interface StripeCheckoutResult {
  ok: boolean;
  exempt?: boolean;
  url?: string;
  sessionId?: string;
}

export interface UseStripePaymentResult {
  stripe: Stripe | null;
  isStripeReady: boolean;
  isInitializing: boolean;
  isProcessing: boolean;
  hasPublishableKey: boolean;
  isEmbeddedInIframe: boolean;
  error: string | null;
  statusMessage: string | null;
  actionUrl: string | null;
  lastSessionId: string | null;
  startCheckout: (planId: 'leitor_plus' | 'autor_pro') => Promise<StripeCheckoutResult>;
  openCustomerPortal: () => Promise<StripeCheckoutResult>;
  redirectToCheckoutUrl: (checkoutUrl: string, sessionId?: string) => void;
  setStatusMessage: (message: string | null) => void;
  setError: (error: string | null) => void;
  clearFeedback: () => void;
}

export function useStripePayment(): UseStripePaymentResult {
  const [stripe, setStripe] = useState<Stripe | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(
    Boolean(STRIPE_PUBLISHABLE_KEY)
  );
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionUrl, setActionUrl] = useState<string | null>(null);
  const [lastSessionId, setLastSessionId] = useState<string | null>(null);

  const isEmbeddedInIframe =
    typeof window !== 'undefined' && window.self !== window.top;

  useEffect(() => {
    let active = true;
    if (!STRIPE_PUBLISHABLE_KEY) {
      setIsInitializing(false);
      return;
    }

    setIsInitializing(true);
    getStripeClientPromise()
      .then((instance) => {
        if (!active) return;
        setStripe(instance);
      })
      .catch(() => {
        if (!active) return;
        setStripe(null);
      })
      .finally(() => {
        if (!active) return;
        setIsInitializing(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const clearFeedback = useCallback(() => {
    setError(null);
    setStatusMessage(null);
    setActionUrl(null);
  }, []);

  const redirectToCheckoutUrl = useCallback(
    (targetUrl: string, sessionId?: string, portalMode = false) => {
      if (sessionId) {
        setLastSessionId(sessionId);
      }
      if (typeof window !== 'undefined' && window.self === window.top) {
        window.location.assign(targetUrl);
        return;
      }
      setActionUrl(targetUrl);
      setStatusMessage(
        portalMode
          ? 'Portal de gerenciamento pronto. Clique no botão abaixo para abrir no Stripe.'
          : 'Sessão de pagamento iniciada no Stripe. Clique no botão abaixo para concluir o checkout seguro.'
      );
    },
    []
  );

  const startCheckout = useCallback(
    async (planId: 'leitor_plus' | 'autor_pro'): Promise<StripeCheckoutResult> => {
      setIsProcessing(true);
      setError(null);
      setStatusMessage(null);
      setActionUrl(null);

      try {
        if (STRIPE_PUBLISHABLE_KEY && !stripe) {
          const initializedStripe = await getStripeClientPromise();
          if (initializedStripe) setStripe(initializedStripe);
        }

        const res = await requestCheckoutSession(planId);
        if (res.exempt) {
          setStatusMessage(
            res.message || 'Conta de administrador isenta do fluxo Stripe.'
          );
          return { ok: true, exempt: true };
        }

        if (res.url) {
          redirectToCheckoutUrl(res.url, res.sessionId, false);
          return { ok: true, url: res.url, sessionId: res.sessionId };
        }

        const msg =
          res.message || 'Não foi possível criar a sessão de pagamento no Stripe.';
        setError(msg);
        return { ok: false };
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Erro ao iniciar fatura mensal no Stripe.';
        setError(msg);
        return { ok: false };
      } finally {
        setIsProcessing(false);
      }
    },
    [redirectToCheckoutUrl, stripe]
  );

  const openCustomerPortal = useCallback(async (): Promise<StripeCheckoutResult> => {
    setIsProcessing(true);
    setError(null);
    setStatusMessage(null);
    setActionUrl(null);

    try {
      if (STRIPE_PUBLISHABLE_KEY && !stripe) {
        const initializedStripe = await getStripeClientPromise();
        if (initializedStripe) setStripe(initializedStripe);
      }

      const res = await requestCustomerPortal();
      if (res.exempt) {
        setStatusMessage(
          res.message || 'Conta de administrador isenta do Stripe.'
        );
        return { ok: true, exempt: true };
      }

      if (res.url) {
        redirectToCheckoutUrl(res.url, undefined, true);
        return { ok: true, url: res.url };
      }

      const msg =
        res.message || 'Não foi possível abrir o portal do cliente Stripe.';
      setError(msg);
      return { ok: false };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao abrir portal de assinatura.';
      setError(msg);
      return { ok: false };
    } finally {
      setIsProcessing(false);
    }
  }, [redirectToCheckoutUrl, stripe]);

  return {
    stripe,
    isStripeReady: Boolean(stripe),
    isInitializing,
    isProcessing,
    hasPublishableKey: Boolean(STRIPE_PUBLISHABLE_KEY),
    isEmbeddedInIframe,
    error,
    statusMessage,
    actionUrl,
    lastSessionId,
    startCheckout,
    openCustomerPortal,
    redirectToCheckoutUrl,
    setStatusMessage,
    setError,
    clearFeedback,
  };
}
