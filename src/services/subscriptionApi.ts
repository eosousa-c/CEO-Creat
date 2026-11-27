import { auth } from '../firebase';
import type { SubscriptionEntitlement } from '../types';

export interface PlanCatalogItem {
  id: 'free' | 'leitor_plus' | 'autor_pro';
  name: string;
  priceLabel: string;
  description: string;
  storageLabel: string;
  uploadsLabel: string;
  earlyAccess: boolean;
  trialDays: number;
}

async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Faça login para validar sua assinatura.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

export async function fetchPlanCatalog(): Promise<PlanCatalogItem[]> {
  const res = await fetch('/api/subscriptions/plans');
  if (!res.ok) {
    throw new Error('Não foi possível carregar os planos de assinatura.');
  }
  const data = (await res.json()) as { plans: PlanCatalogItem[] };
  return data.plans;
}

export async function validateSubscriptionStatus(params?: {
  tier?: string;
  trialEndsAt?: string | null;
}): Promise<SubscriptionEntitlement> {
  const headers = await getBearerHeaders();
  const qs = new URLSearchParams();
  if (params?.tier) qs.set('tier', params.tier);
  if (params?.trialEndsAt) qs.set('trialEndsAt', params.trialEndsAt);

  const res = await fetch(`/api/subscriptions/status?${qs.toString()}`, {
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Falha ao validar assinatura no servidor.');
  }
  const data = (await res.json()) as { entitlement: SubscriptionEntitlement };
  return data.entitlement;
}

export interface ServerQuotaUsage {
  uid: string;
  monthKey: string;
  monthlyUploadsCount: number;
  storageUsedBytes: number;
  updatedAt: string;
}

export async function fetchServerQuota(): Promise<{
  entitlement: SubscriptionEntitlement;
  usage: ServerQuotaUsage;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/subscriptions/quota', { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Falha ao consultar cota de armazenamento.');
  }
  return res.json();
}

export async function activateServerTrial(): Promise<{
  exempt: boolean;
  trialEndsAt: string | null;
  entitlement: SubscriptionEntitlement;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/subscriptions/trial', {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Não foi possível iniciar o período de teste.');
  }
  return res.json();
}

export async function requestCheckoutSession(
  planId: 'leitor_plus' | 'autor_pro'
): Promise<{
  exempt?: boolean;
  url?: string;
  sessionId?: string;
  usingPaymentLink?: boolean;
  message?: string;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/subscriptions/checkout', {
    method: 'POST',
    headers,
    body: JSON.stringify({ planId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Erro ao iniciar checkout do Stripe.');
  }
  return res.json();
}

export async function requestCustomerPortal(): Promise<{
  exempt?: boolean;
  url?: string;
  message?: string;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/subscriptions/portal', {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Erro ao abrir portal do cliente Stripe.');
  }
  return res.json();
}

export async function verifyCheckoutSession(
  sessionId: string
): Promise<SubscriptionEntitlement> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/subscriptions/verify-session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ sessionId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Não foi possível confirmar a assinatura no Stripe.');
  }
  const data = (await res.json()) as { entitlement: SubscriptionEntitlement };
  return data.entitlement;
}

export interface BillingConfig {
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

export function appendStripeLinkParams(
  rawUrl: string,
  email?: string,
  uid?: string
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (email && !parsed.searchParams.has('prefilled_email')) {
      parsed.searchParams.set('prefilled_email', email);
    }
    if (uid && !parsed.searchParams.has('client_reference_id')) {
      parsed.searchParams.set('client_reference_id', uid);
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export async function fetchBillingConfig(): Promise<BillingConfig> {
  const res = await fetch('/api/billing/config', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Não foi possível carregar as configurações de fatura do Stripe.');
  }
  return res.json();
}

export async function updateAdminStripeLink(
  paymentLinkUrl: string
): Promise<BillingConfig> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/admin/billing/stripe-link', {
    method: 'POST',
    headers,
    body: JSON.stringify({ paymentLinkUrl }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Não foi possível salvar o link de pagamento do Stripe.');
  }
  return data as BillingConfig;
}

export async function fetchMyStripeInvoices(): Promise<{
  entitlement: SubscriptionEntitlement;
  invoices: StripeInvoiceSummary[];
  stripeConfigured: boolean;
  paymentLinkUrl: string;
  priceLabel: string;
  amountCents: number;
  currency: 'usd';
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/billing/invoices', { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Não foi possível consultar as faturas do Stripe.');
  }
  return data;
}

