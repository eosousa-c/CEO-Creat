import Stripe from 'stripe';
import {
  findWebhookEntitlement,
  getStripeBillingConfigRecord,
  isDelegatedAdmin,
  saveWebhookEntitlementRecord,
} from './storageService.ts';

export const ADMIN_EMAIL = 'ofsousa02@gmail.com';
export const TRIAL_DAYS = 7;
export const MONTHLY_INVOICE_AMOUNT_CENTS = 200;
export const MONTHLY_INVOICE_CURRENCY = 'usd' as const;
export const MONTHLY_INVOICE_PRICE_LABEL = 'US$ 2,00/mês';

export type SubscriptionPlanId = 'free' | 'leitor_plus' | 'autor_pro' | 'admin_unlimited';

export interface VerifiedAuthCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface SubscriptionEntitlement {
  uid: string;
  email: string;
  isAdmin: boolean;
  isRootAdmin?: boolean;
  exemptFromStripe: boolean;
  tier: 'free' | 'trial' | 'premium';
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
  planId: SubscriptionPlanId;
  planName: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  storageLimitBytes: number | null;
  maxUploadsPerMonth: number | null;
  earlyAccess: boolean;
  paymentWarning: string | null;
  stripeConfigured: boolean;
  validatedAt: string;
}

export interface PlanDefinition {
  id: 'free' | 'leitor_plus' | 'autor_pro';
  name: string;
  priceLabel: string;
  description: string;
  storageLabel: string;
  uploadsLabel: string;
  earlyAccess: boolean;
  trialDays: number;
}

export function isRootAdminCaller(email?: string, emailVerified?: boolean): boolean {
  return Boolean(email && emailVerified && email.toLowerCase() === ADMIN_EMAIL);
}

export function isDelegatedAdminCaller(
  uid?: string,
  email?: string,
  emailVerified?: boolean
): boolean {
  if (!emailVerified) return false;
  return isDelegatedAdmin(uid, email);
}

export function isAdminCaller(
  email?: string,
  emailVerified?: boolean,
  uid?: string
): boolean {
  if (!emailVerified) return false;
  if (isRootAdminCaller(email, emailVerified)) return true;
  return isDelegatedAdmin(uid, email);
}

export function getStripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || key === 'MY_STRIPE_SECRET_KEY') return null;
  return new Stripe(key);
}

export interface StripeBillingPublicConfig {
  paymentLinkUrl: string;
  amountCents: number;
  currency: 'usd';
  priceLabel: string;
  stripeConfigured: boolean;
  updatedAt: string;
}

export interface StripeInvoiceSummary {
  id: string;
  number: string | null;
  status: string;
  amountDueCents: number;
  amountPaidCents: number;
  currency: string;
  createdAt: string;
  periodStart: string | null;
  periodEnd: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdf: string | null;
}

export function sanitizeStripePaymentLinkUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildPersonalizedStripePaymentLink(
  baseUrl: string,
  caller: { uid?: string; email?: string }
): string {
  const safe = sanitizeStripePaymentLinkUrl(baseUrl);
  if (!safe) return '';
  try {
    const url = new URL(safe);
    if (caller.email && !url.searchParams.has('prefilled_email')) {
      url.searchParams.set('prefilled_email', caller.email);
    }
    if (caller.uid && !url.searchParams.has('client_reference_id')) {
      url.searchParams.set('client_reference_id', caller.uid);
    }
    return url.toString();
  } catch {
    return safe;
  }
}

export function getBillingPublicConfig(): StripeBillingPublicConfig {
  const rec = getStripeBillingConfigRecord();
  const safeLink = sanitizeStripePaymentLinkUrl(rec.paymentLinkUrl) || '';
  return {
    paymentLinkUrl: safeLink,
    amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
    currency: MONTHLY_INVOICE_CURRENCY,
    priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
    stripeConfigured: Boolean(getStripeClient()),
    updatedAt: rec.updatedAt,
  };
}

export function getPlanCatalog(): PlanDefinition[] {
  return [
    {
      id: 'free',
      name: 'Publicação 100% Gratuita',
      priceLabel: 'R$ 0/mês (Sem taxas)',
      description: 'Publique livros, mangás, manhwas, webtoons, HQs e NovelChat gratuitamente.',
      storageLabel: '10 GB na nuvem',
      uploadsLabel: 'Publicações ilimitadas e gratuitas',
      earlyAccess: false,
      trialDays: 0,
    },
    {
      id: 'leitor_plus',
      name: 'Fatura Mensal KomaFolio',
      priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
      description:
        'Fatura mensal recorrente de US$ 2,00/mês via Stripe com leitura antecipada e recibos automáticos.',
      storageLabel: '10 GB na nuvem',
      uploadsLabel: 'Publicações ilimitadas e gratuitas',
      earlyAccess: true,
      trialDays: 0,
    },
    {
      id: 'autor_pro',
      name: 'Fatura Mensal Criador',
      priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
      description:
        'Fatura mensal única de US$ 2,00/mês via Stripe com 50 GB na nuvem e agendamento completo.',
      storageLabel: '50 GB na nuvem',
      uploadsLabel: 'Publicações ilimitadas',
      earlyAccess: true,
      trialDays: 0,
    },
  ];
}

function getPriceIdForPlan(planId: string): string | null {
  if (planId === 'leitor_plus') {
    return process.env.STRIPE_PRICE_LEITOR_PLUS?.trim() || null;
  }
  if (planId === 'autor_pro') {
    return process.env.STRIPE_PRICE_AUTOR_PRO?.trim() || null;
  }
  return null;
}

function buildAdminEntitlement(caller: VerifiedAuthCaller, stripeConfigured: boolean): SubscriptionEntitlement {
  const isRoot = isRootAdminCaller(caller.email, caller.emailVerified);
  return {
    uid: caller.uid,
    email: caller.email,
    isAdmin: true,
    isRootAdmin: isRoot,
    exemptFromStripe: true,
    tier: 'premium',
    status: 'active',
    planId: 'admin_unlimited',
    planName: isRoot ? 'Administrador Principal' : 'Publicador Grátis Autorizado',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    storageLimitBytes: null,
    maxUploadsPerMonth: null,
    earlyAccess: true,
    paymentWarning: null,
    stripeConfigured,
    validatedAt: new Date().toISOString(),
  };
}

export async function validateUserSubscription(
  caller: VerifiedAuthCaller,
  fallbackState?: { tier?: string; trialEndsAt?: string | null; status?: string }
): Promise<SubscriptionEntitlement> {
  const stripe = getStripeClient();
  const stripeConfigured = Boolean(stripe);

  if (isAdminCaller(caller.email, caller.emailVerified, caller.uid)) {
    return buildAdminEntitlement(caller, stripeConfigured);
  }

  if (stripe && caller.email) {
    try {
      const customers = await stripe.customers.list({
        email: caller.email,
        limit: 1,
      });

      if (customers.data.length > 0) {
        const customer = customers.data[0];
        const subs = await stripe.subscriptions.list({
          customer: customer.id,
          status: 'all',
          limit: 5,
        });

        const preferred =
          subs.data.find((s) => s.status === 'active' || s.status === 'trialing') ||
          subs.data.find((s) => s.status === 'past_due' || s.status === 'incomplete') ||
          subs.data[0];

        if (preferred) {
          const item = preferred.items.data[0];
          const priceId = item?.price?.id || '';
          const metaPlan = preferred.metadata?.planId;
          const resolvedPlan: SubscriptionPlanId =
            metaPlan === 'autor_pro' || priceId === process.env.STRIPE_PRICE_AUTOR_PRO
              ? 'autor_pro'
              : 'leitor_plus';

          const isTrialing = preferred.status === 'trialing';
          const isActive = preferred.status === 'active';
          const isPastDue = preferred.status === 'past_due' || preferred.status === 'incomplete';

          const periodEndUnix = item?.current_period_end;
          const currentPeriodEnd = periodEndUnix
            ? new Date(periodEndUnix * 1000).toISOString()
            : null;
          const trialEndsAt = preferred.trial_end
            ? new Date(preferred.trial_end * 1000).toISOString()
            : null;

          return {
            uid: caller.uid,
            email: caller.email,
            isAdmin: false,
            exemptFromStripe: false,
            tier: isTrialing ? 'trial' : isActive ? 'premium' : 'free',
            status: preferred.status as SubscriptionEntitlement['status'],
            planId: isActive || isTrialing ? resolvedPlan : 'free',
            planName:
              resolvedPlan === 'autor_pro' ? 'Autor Pro' : 'Leitor Plus',
            trialEndsAt,
            currentPeriodEnd,
            cancelAtPeriodEnd: Boolean(preferred.cancel_at_period_end),
            storageLimitBytes:
              resolvedPlan === 'autor_pro'
                ? 50 * 1024 * 1024 * 1024
                : isActive || isTrialing
                  ? 5 * 1024 * 1024 * 1024
                  : 100 * 1024 * 1024,
            maxUploadsPerMonth:
              resolvedPlan === 'autor_pro' ? null : isActive || isTrialing ? 20 : 3,
            earlyAccess: isActive || isTrialing,
            paymentWarning: isPastDue
              ? 'Pagamento pendente ou recusado. Atualize seu método de pagamento no portal de assinatura.'
              : null,
            stripeConfigured: true,
            validatedAt: new Date().toISOString(),
          };
        }
      }
    } catch (error) {
      console.error('Erro ao validar assinatura no Stripe:', error);
    }
  }

  // Check persisted webhook entitlement (from checkout.session.completed / customer.subscription.deleted)
  const webhookRec = findWebhookEntitlement(caller.uid, caller.email);
  if (webhookRec) {
    const isCanceled = webhookRec.status === 'canceled';
    const isTrialing = webhookRec.status === 'trialing';
    const isActive = webhookRec.status === 'active';
    const isPastDue =
      webhookRec.status === 'past_due' || webhookRec.status === 'incomplete';
    const resolvedPlan: SubscriptionPlanId = isCanceled
      ? 'free'
      : webhookRec.planId;

    return {
      uid: caller.uid,
      email: caller.email,
      isAdmin: false,
      exemptFromStripe: false,
      tier: isCanceled
        ? 'free'
        : isTrialing
          ? 'trial'
          : isActive
            ? 'premium'
            : 'free',
      status: webhookRec.status,
      planId: resolvedPlan,
      planName:
        resolvedPlan === 'autor_pro'
          ? 'Autor Pro'
          : resolvedPlan === 'leitor_plus'
            ? 'Leitor Plus'
            : 'Plano Gratuito',
      trialEndsAt: webhookRec.trialEndsAt,
      currentPeriodEnd: webhookRec.currentPeriodEnd,
      cancelAtPeriodEnd: webhookRec.cancelAtPeriodEnd,
      storageLimitBytes:
        resolvedPlan === 'autor_pro'
          ? 50 * 1024 * 1024 * 1024
          : resolvedPlan === 'leitor_plus'
            ? 5 * 1024 * 1024 * 1024
            : 100 * 1024 * 1024,
      maxUploadsPerMonth:
        resolvedPlan === 'autor_pro'
          ? null
          : resolvedPlan === 'leitor_plus'
            ? 20
            : 3,
      earlyAccess: !isCanceled && (isActive || isTrialing),
      paymentWarning: isPastDue
        ? 'Pagamento pendente ou recusado. Atualize seu método de pagamento no portal de assinatura.'
        : null,
      stripeConfigured,
      validatedAt: new Date().toISOString(),
    };
  }

  // Fallback validation using persisted trial window when Stripe key/customer is not active
  const trialDate = fallbackState?.trialEndsAt ? new Date(fallbackState.trialEndsAt) : null;
  const trialValid = Boolean(trialDate && trialDate.getTime() > Date.now());

  if (trialValid && trialDate) {
    return {
      uid: caller.uid,
      email: caller.email,
      isAdmin: false,
      exemptFromStripe: false,
      tier: 'trial',
      status: 'trialing',
      planId: 'leitor_plus',
      planName: 'Período de Teste (7 dias)',
      trialEndsAt: trialDate.toISOString(),
      currentPeriodEnd: trialDate.toISOString(),
      cancelAtPeriodEnd: false,
      storageLimitBytes: 5 * 1024 * 1024 * 1024,
      maxUploadsPerMonth: 20,
      earlyAccess: true,
      paymentWarning: null,
      stripeConfigured,
      validatedAt: new Date().toISOString(),
    };
  }

  return {
    uid: caller.uid,
    email: caller.email,
    isAdmin: false,
    isRootAdmin: false,
    exemptFromStripe: true,
    tier: 'free',
    status: 'active',
    planId: 'free',
    planName: 'Publicação 100% Gratuita',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    storageLimitBytes: 10 * 1024 * 1024 * 1024,
    maxUploadsPerMonth: null,
    earlyAccess: false,
    paymentWarning: null,
    stripeConfigured,
    validatedAt: new Date().toISOString(),
  };
}

export function startTrialPeriod(caller: VerifiedAuthCaller): {
  exempt: boolean;
  trialEndsAt: string | null;
  entitlement: SubscriptionEntitlement;
} {
  if (isAdminCaller(caller.email, caller.emailVerified, caller.uid)) {
    return {
      exempt: true,
      trialEndsAt: null,
      entitlement: buildAdminEntitlement(caller, Boolean(getStripeClient())),
    };
  }

  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return {
    exempt: false,
    trialEndsAt,
    entitlement: {
      uid: caller.uid,
      email: caller.email,
      isAdmin: false,
      exemptFromStripe: false,
      tier: 'trial',
      status: 'trialing',
      planId: 'leitor_plus',
      planName: 'Período de Teste (7 dias)',
      trialEndsAt,
      currentPeriodEnd: trialEndsAt,
      cancelAtPeriodEnd: false,
      storageLimitBytes: 5 * 1024 * 1024 * 1024,
      maxUploadsPerMonth: 20,
      earlyAccess: true,
      paymentWarning: null,
      stripeConfigured: Boolean(getStripeClient()),
      validatedAt: new Date().toISOString(),
    },
  };
}

export async function createStripeCheckoutSession(params: {
  caller: VerifiedAuthCaller;
  planId: 'leitor_plus' | 'autor_pro';
  origin: string;
}): Promise<{
  exempt?: boolean;
  url?: string;
  sessionId?: string;
  usingPaymentLink?: boolean;
  message?: string;
}> {
  const { caller, planId, origin } = params;

  if (isAdminCaller(caller.email, caller.emailVerified, caller.uid)) {
    return {
      exempt: true,
      message: 'Sua conta de administrador já possui acesso total e gratuito, sem necessidade de fatura no Stripe.',
    };
  }

  const configuredLink = buildPersonalizedStripePaymentLink(
    getBillingPublicConfig().paymentLinkUrl,
    caller
  );

  const stripe = getStripeClient();
  if (!stripe) {
    if (configuredLink) {
      return {
        url: configuredLink,
        usingPaymentLink: true,
        message: 'Link de pagamento Stripe (US$ 2,00/mês) pronto para conclusão.',
      };
    }
    return {
      message:
        'Configure seu link de pagamento Stripe (STRIPE_PAYMENT_LINK_URL ou no Painel Admin) ou a chave STRIPE_SECRET_KEY para gerar a fatura mensal de US$ 2,00.',
    };
  }

  const priceId = getPriceIdForPlan(planId);
  const lineItem: Stripe.Checkout.SessionCreateParams.LineItem = priceId
    ? { price: priceId, quantity: 1 }
    : {
        price_data: {
          currency: MONTHLY_INVOICE_CURRENCY,
          unit_amount: MONTHLY_INVOICE_AMOUNT_CENTS,
          recurring: { interval: 'month' },
          product_data: {
            name: 'KomaFolio — Fatura Mensal (US$ 2,00/mês)',
            description:
              planId === 'autor_pro'
                ? 'Fatura mensal recorrente de US$ 2,00/mês no Stripe com 50 GB na nuvem e recursos completos.'
                : 'Fatura mensal recorrente de US$ 2,00/mês no Stripe para apoio ao KomaFolio e leitura antecipada.',
          },
        },
        quantity: 1,
      };

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer_email: caller.email,
    client_reference_id: caller.uid,
    line_items: [lineItem],
    subscription_data: {
      metadata: {
        firebaseUid: caller.uid,
        email: caller.email,
        planId,
        billingType: 'monthly_invoice_2usd',
      },
    },
    metadata: {
      firebaseUid: caller.uid,
      email: caller.email,
      planId,
      billingType: 'monthly_invoice_2usd',
    },
    allow_promotion_codes: true,
    success_url: `${origin}/?assinatura=sucesso&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?assinatura=cancelada`,
  });

  return {
    sessionId: session.id,
    url: session.url || undefined,
  };
}

export async function fetchUserStripeInvoices(caller: VerifiedAuthCaller): Promise<{
  invoices: StripeInvoiceSummary[];
  stripeConfigured: boolean;
  paymentLinkUrl: string;
  priceLabel: string;
  amountCents: number;
  currency: 'usd';
}> {
  const billingConfig = getBillingPublicConfig();
  const personalizedLink = billingConfig.paymentLinkUrl
    ? buildPersonalizedStripePaymentLink(billingConfig.paymentLinkUrl, caller)
    : '';
  const stripe = getStripeClient();

  if (!stripe || !caller.email) {
    return {
      invoices: [],
      stripeConfigured: Boolean(stripe),
      paymentLinkUrl: personalizedLink,
      priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
      amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
      currency: MONTHLY_INVOICE_CURRENCY,
    };
  }

  try {
    const customers = await stripe.customers.list({
      email: caller.email,
      limit: 1,
    });
    if (customers.data.length === 0) {
      return {
        invoices: [],
        stripeConfigured: true,
        paymentLinkUrl: personalizedLink,
        priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
        amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
        currency: MONTHLY_INVOICE_CURRENCY,
      };
    }

    const invoiceList = await stripe.invoices.list({
      customer: customers.data[0].id,
      limit: 12,
    });

    const invoices: StripeInvoiceSummary[] = invoiceList.data.map((inv) => ({
      id: inv.id,
      number: inv.number ?? null,
      status: inv.status || 'open',
      amountDueCents: inv.amount_due ?? MONTHLY_INVOICE_AMOUNT_CENTS,
      amountPaidCents: inv.amount_paid ?? 0,
      currency: (inv.currency || MONTHLY_INVOICE_CURRENCY).toLowerCase(),
      createdAt: inv.created ? new Date(inv.created * 1000).toISOString() : new Date().toISOString(),
      periodStart: inv.period_start ? new Date(inv.period_start * 1000).toISOString() : null,
      periodEnd: inv.period_end ? new Date(inv.period_end * 1000).toISOString() : null,
      hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
      invoicePdf: inv.invoice_pdf ?? null,
    }));

    return {
      invoices,
      stripeConfigured: true,
      paymentLinkUrl: personalizedLink,
      priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
      amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
      currency: MONTHLY_INVOICE_CURRENCY,
    };
  } catch (error) {
    console.error('Erro ao buscar faturas no Stripe:', error);
    return {
      invoices: [],
      stripeConfigured: true,
      paymentLinkUrl: personalizedLink,
      priceLabel: MONTHLY_INVOICE_PRICE_LABEL,
      amountCents: MONTHLY_INVOICE_AMOUNT_CENTS,
      currency: MONTHLY_INVOICE_CURRENCY,
    };
  }
}

export async function verifyStripeCheckoutSession(params: {
  caller: VerifiedAuthCaller;
  sessionId: string;
}): Promise<SubscriptionEntitlement> {
  const { caller, sessionId } = params;
  const stripe = getStripeClient();

  if (isAdminCaller(caller.email, caller.emailVerified)) {
    return buildAdminEntitlement(caller, Boolean(stripe));
  }

  if (!stripe || !sessionId.trim()) {
    return validateUserSubscription(caller);
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId.trim(), {
      expand: ['subscription'],
    });
    const sessionUid = session.metadata?.firebaseUid;
    const sessionEmail = session.customer_details?.email || session.customer_email || '';

    if (
      (sessionUid && sessionUid !== caller.uid) &&
      sessionEmail.toLowerCase() !== caller.email.toLowerCase()
    ) {
      return validateUserSubscription(caller);
    }

    const sub = session.subscription as Stripe.Subscription | null;
    if (sub && typeof sub === 'object') {
      const planId: SubscriptionPlanId =
        sub.metadata?.planId === 'autor_pro' || session.metadata?.planId === 'autor_pro'
          ? 'autor_pro'
          : 'leitor_plus';
      const isTrialing = sub.status === 'trialing';
      const isActive = sub.status === 'active';
      const item = sub.items?.data?.[0];
      const periodEndUnix = item?.current_period_end;

      if (isTrialing || isActive) {
        return {
          uid: caller.uid,
          email: caller.email,
          isAdmin: false,
          exemptFromStripe: false,
          tier: isTrialing ? 'trial' : 'premium',
          status: sub.status as SubscriptionEntitlement['status'],
          planId,
          planName: planId === 'autor_pro' ? 'Autor Pro' : 'Leitor Plus',
          trialEndsAt: sub.trial_end
            ? new Date(sub.trial_end * 1000).toISOString()
            : null,
          currentPeriodEnd: periodEndUnix
            ? new Date(periodEndUnix * 1000).toISOString()
            : null,
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          storageLimitBytes:
            planId === 'autor_pro' ? 50 * 1024 * 1024 * 1024 : 5 * 1024 * 1024 * 1024,
          maxUploadsPerMonth: planId === 'autor_pro' ? null : 20,
          earlyAccess: true,
          paymentWarning: null,
          stripeConfigured: true,
          validatedAt: new Date().toISOString(),
        };
      }
    }
  } catch (error) {
    console.error('Erro ao verificar sessão de checkout do Stripe:', error);
  }

  return validateUserSubscription(caller);
}

export async function createStripePortalSession(params: {
  caller: VerifiedAuthCaller;
  origin: string;
}): Promise<{ exempt?: boolean; url?: string; message?: string }> {
  const { caller, origin } = params;

  if (isAdminCaller(caller.email, caller.emailVerified)) {
    return {
      exempt: true,
      message: 'Conta de administrador é isenta de faturamento no Stripe.',
    };
  }

  const stripe = getStripeClient();
  if (!stripe) {
    return {
      message:
        'O portal de gerenciamento requer a chave secreta do Stripe (STRIPE_SECRET_KEY) configurada no servidor.',
    };
  }

  const customers = await stripe.customers.list({
    email: caller.email,
    limit: 1,
  });

  if (customers.data.length === 0) {
    return {
      message: 'Nenhuma assinatura ativa no Stripe foi encontrada para este e-mail.',
    };
  }

  const portal = await stripe.billingPortal.sessions.create({
    customer: customers.data[0].id,
    return_url: `${origin}/`,
  });

  return { url: portal.url };
}

export function handleStripeWebhookEventObject(event: Stripe.Event): {
  handled: boolean;
  eventType: string;
  summary?: string;
} {
  const nowIso = new Date().toISOString();

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      const uid =
        session.metadata?.firebaseUid ||
        session.metadata?.uid ||
        session.client_reference_id ||
        undefined;
      const email =
        session.customer_details?.email || session.customer_email || session.metadata?.email || '';
      const planId: 'leitor_plus' | 'autor_pro' =
        session.metadata?.planId === 'autor_pro' ? 'autor_pro' : 'leitor_plus';
      const subscriptionId =
        typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription?.id;
      const customerId =
        typeof session.customer === 'string'
          ? session.customer
          : session.customer?.id;

      const resolvedStatus: WebhookEntitlementStatus =
        session.payment_status === 'unpaid'
          ? 'incomplete'
          : session.payment_status === 'no_payment_required'
            ? 'trialing'
            : 'active';

      if (uid || email) {
        saveWebhookEntitlementRecord({
          uid,
          email,
          planId,
          status: resolvedStatus,
          subscriptionId,
          customerId,
          trialEndsAt: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          updatedAt: nowIso,
        });
      }

      return {
        handled: true,
        eventType: event.type,
        summary: `Checkout concluído sincronizado (${planId}) para ${email || uid || 'usuário'}.`,
      };
    }

    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription;
      const uid = sub.metadata?.firebaseUid || sub.metadata?.uid;
      const metaEmail = sub.metadata?.email;
      const planId: 'leitor_plus' | 'autor_pro' =
        sub.metadata?.planId === 'autor_pro' ? 'autor_pro' : 'leitor_plus';
      const existing = findWebhookEntitlement(uid, metaEmail);
      const item = sub.items?.data?.[0];
      const periodEnd = item?.current_period_end
        ? new Date(item.current_period_end * 1000).toISOString()
        : null;
      const trialEnd = sub.trial_end
        ? new Date(sub.trial_end * 1000).toISOString()
        : null;

      if (uid || existing?.email || metaEmail) {
        saveWebhookEntitlementRecord({
          uid: uid || existing?.uid,
          email: existing?.email || metaEmail || '',
          planId: sub.status === 'canceled' ? 'free' : planId,
          status: sub.status as WebhookEntitlementStatus,
          subscriptionId: sub.id,
          customerId: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
          trialEndsAt: trialEnd,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          updatedAt: nowIso,
        });
      }

      return {
        handled: true,
        eventType: event.type,
        summary: `Assinatura atualizada (${sub.status}).`,
      };
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      const uid = sub.metadata?.firebaseUid || sub.metadata?.uid;
      const metaEmail = sub.metadata?.email;
      const existing = findWebhookEntitlement(uid, metaEmail);

      if (uid || existing?.email || metaEmail) {
        saveWebhookEntitlementRecord({
          uid: uid || existing?.uid,
          email: existing?.email || metaEmail || '',
          planId: 'free',
          status: 'canceled',
          subscriptionId: sub.id,
          customerId: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
          trialEndsAt: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          updatedAt: nowIso,
        });
      }

      return {
        handled: true,
        eventType: event.type,
        summary: `Assinatura cancelada sincronizada para ${existing?.email || metaEmail || uid || sub.id}.`,
      };
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerEmail = invoice.customer_email || '';
      const existing = findWebhookEntitlement(undefined, customerEmail);
      if (existing || customerEmail) {
        saveWebhookEntitlementRecord({
          uid: existing?.uid,
          email: customerEmail || existing?.email || '',
          planId: existing?.planId || 'leitor_plus',
          status: 'past_due',
          subscriptionId: existing?.subscriptionId,
          customerId:
            typeof invoice.customer === 'string'
              ? invoice.customer
              : invoice.customer?.id,
          trialEndsAt: existing?.trialEndsAt || null,
          currentPeriodEnd: existing?.currentPeriodEnd || null,
          cancelAtPeriodEnd: existing?.cancelAtPeriodEnd || false,
          updatedAt: nowIso,
        });
      }
      return {
        handled: true,
        eventType: event.type,
        summary: 'Falha de pagamento registrada.',
      };
    }

    default:
      return { handled: true, eventType: event.type };
  }
}

type WebhookEntitlementStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'canceled'
  | 'incomplete';

export function parseStripeWebhookEvent(rawBody: Buffer, signature: string): {
  handled: boolean;
  eventType?: string;
  summary?: string;
  error?: string;
} {
  const stripe = getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();

  if (!stripe || !webhookSecret) {
    return { handled: false, error: 'Stripe webhook não configurado (STRIPE_WEBHOOK_SECRET ausente).' };
  }

  try {
    const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    return handleStripeWebhookEventObject(event);
  } catch (err) {
    return {
      handled: false,
      error: err instanceof Error ? err.message : 'Assinatura do webhook inválida.',
    };
  }
}
