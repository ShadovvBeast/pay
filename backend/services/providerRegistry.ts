/**
 * Mobile Money Provider Registry
 *
 * Single place that decides whether a mobile money payment can be collected:
 *
 *   1. MOBILE_MONEY_ENABLED=true          — the product feature switch
 *   2. phone number → provider + country  — phoneRouter (prefix table)
 *   3. provider credentials configured    — client.isAvailable()
 *   4. country served by those creds      — client.supportedCountries
 *
 * Everything else (payment service, controllers, /providers) asks this
 * registry instead of re-implementing those checks.
 */

import type {
  PaymentProvider,
  MobileMoneyProvider,
  MobileMoneyPaymentRequest,
  MobileMoneyPaymentResponse,
  MobileMoneyStatusResponse,
  MobileMoneyStatusContext,
  MobileMoneyCallbackPayload,
  ProviderRouteResult,
} from '../types/mobileMoney.js';
import { mtnMomoClient } from './mtnMomo.js';
import { airtelMoneyClient } from './airtelMoney.js';
import { mpesaClient } from './mpesa.js';
import { routeToProvider, getSupportedCountries, hasValidLength } from './phoneRouter.js';

/**
 * Country calling code assumed for local numbers such as 0772 123 456.
 * Uganda is the launch market.
 */
const DEFAULT_COUNTRY_CODE = process.env.MOBILE_MONEY_DEFAULT_COUNTRY_CODE || '256';

export const MOBILE_MONEY_PROVIDERS: readonly PaymentProvider[] = ['mtn_momo', 'airtel_money', 'mpesa'];

export function isMobileMoneyProvider(provider: string | undefined | null): provider is PaymentProvider {
  return !!provider && (MOBILE_MONEY_PROVIDERS as readonly string[]).includes(provider);
}

/** Why a phone number cannot be charged by mobile money right now. */
export type MobileMoneyRouteError =
  | 'MOBILE_MONEY_DISABLED'
  | 'NO_PROVIDER_FOUND'
  | 'INVALID_PHONE'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'COUNTRY_NOT_SUPPORTED';

/** A mobile money payment that was refused before or by the provider. */
export class MobileMoneyError extends Error {
  constructor(
    readonly code: MobileMoneyRouteError | 'CURRENCY_NOT_SUPPORTED' | 'INVALID_AMOUNT' | 'PROVIDER_REJECTED',
    message: string
  ) {
    super(message);
    this.name = 'MobileMoneyError';
  }

  /** 4xx for anything the caller can fix or must wait for; 502 when the provider said no. */
  get httpStatus(): number {
    return this.code === 'PROVIDER_REJECTED' ? 502 : 422;
  }
}

export type MobileMoneyRouteResolution =
  | { ok: true; route: ProviderRouteResult; client: MobileMoneyProvider }
  | { ok: false; code: MobileMoneyRouteError; message: string; route?: ProviderRouteResult };

class ProviderRegistry {
  private providers: Map<PaymentProvider, MobileMoneyProvider> = new Map();

  constructor() {
    this.providers.set('mtn_momo', mtnMomoClient);
    this.providers.set('airtel_money', airtelMoneyClient);
    this.providers.set('mpesa', mpesaClient);
  }

  /** Feature switch. Mobile money stays "coming soon" until this is set. */
  isEnabled(): boolean {
    return process.env.MOBILE_MONEY_ENABLED === 'true';
  }

  getProvider(provider: PaymentProvider): MobileMoneyProvider | undefined {
    return this.providers.get(provider);
  }

  /**
   * Resolve a phone number to a provider that can actually collect from it,
   * or explain why it cannot. This is the only routing entry point.
   */
  resolve(phone: string, defaultCountryCode: string = DEFAULT_COUNTRY_CODE): MobileMoneyRouteResolution {
    if (!this.isEnabled()) {
      return { ok: false, code: 'MOBILE_MONEY_DISABLED', message: 'Mobile money payments are not available yet' };
    }

    const route = routeToProvider(phone, defaultCountryCode);
    if (!route) {
      return { ok: false, code: 'NO_PROVIDER_FOUND', message: 'This phone number is not on a supported mobile money network' };
    }

    if (!hasValidLength(route)) {
      return { ok: false, code: 'INVALID_PHONE', message: `${route.normalizedPhone} is not a valid ${route.country} mobile number`, route };
    }

    const client = this.providers.get(route.provider);
    if (!client || !client.isAvailable()) {
      return {
        ok: false,
        code: 'PROVIDER_NOT_CONFIGURED',
        message: `${client?.displayName ?? route.provider} is not available yet`,
        route,
      };
    }

    if (!client.supportedCountries.has(route.country)) {
      return {
        ok: false,
        code: 'COUNTRY_NOT_SUPPORTED',
        message: `${client.displayName} is not available in ${route.country} yet`,
        route,
      };
    }

    return { ok: true, route, client };
  }

  /** Send the payment prompt through an already-resolved route. */
  async requestPayment(
    resolution: Extract<MobileMoneyRouteResolution, { ok: true }>,
    request: MobileMoneyPaymentRequest
  ): Promise<MobileMoneyPaymentResponse> {
    return resolution.client.requestPayment(request);
  }

  /**
   * Ask the provider for the authoritative status. Throws if the provider
   * cannot be reached or does not know the outcome yet; callers must then
   * leave the transaction untouched.
   */
  async getPaymentStatus(
    provider: PaymentProvider,
    providerTransactionId: string,
    context?: MobileMoneyStatusContext
  ): Promise<MobileMoneyStatusResponse> {
    const client = this.providers.get(provider);
    if (!client) throw new Error(`Provider ${provider} is not registered`);
    return client.getPaymentStatus(providerTransactionId, context);
  }

  parseCallback(
    provider: PaymentProvider,
    payload: Record<string, any>,
    headers?: Record<string, string>
  ): MobileMoneyCallbackPayload | null {
    const client = this.providers.get(provider);
    if (!client) return null;
    return client.parseCallback(payload, headers);
  }

  /** Providers and whether this deployment can use them. */
  getAvailableProviders(): Array<{ provider: PaymentProvider; displayName: string; available: boolean; countries: string[] }> {
    const enabled = this.isEnabled();
    return Array.from(this.providers.entries()).map(([key, client]) => ({
      provider: key,
      displayName: client.displayName,
      available: enabled && client.isAvailable(),
      countries: Array.from(client.supportedCountries),
    }));
  }

  /**
   * Countries where mobile money can be collected *today* — not every country
   * in the prefix table, only those served by an enabled, configured provider.
   */
  getSupportedCountries() {
    if (!this.isEnabled()) return [];
    return getSupportedCountries()
      .map(c => ({
        ...c,
        providers: c.providers.filter(p => {
          const client = this.providers.get(p);
          return !!client && client.isAvailable() && client.supportedCountries.has(c.country);
        }),
      }))
      .filter(c => c.providers.length > 0);
  }

  async healthCheckAll(): Promise<Record<PaymentProvider, boolean>> {
    const results: Record<string, boolean> = {};
    for (const [key, client] of this.providers) {
      try {
        results[key] = await client.healthCheck();
      } catch {
        results[key] = false;
      }
    }
    return results as Record<PaymentProvider, boolean>;
  }
}

export const providerRegistry = new ProviderRegistry();
