/**
 * Product feature switches. Keep in step with the backend:
 * VITE_MOBILE_MONEY_ENABLED here ⇔ MOBILE_MONEY_ENABLED on the API.
 * While off, mobile money is shown as "Coming Soon" everywhere.
 */
export const MOBILE_MONEY_ENABLED = import.meta.env.VITE_MOBILE_MONEY_ENABLED === 'true';

// ── Mobile money launch market: Uganda (MTN MoMo + Airtel Money, UGX) ──────

/** Mobile money is collected in UGX only, so it is offered to UGX merchants. */
export const MOBILE_MONEY_CURRENCY = 'UGX';

/** Per-payment ceiling. Keep in step with backend MOBILE_MONEY_MAX_AMOUNT. */
export const MOBILE_MONEY_MAX_AMOUNT = 5_000_000;

const UG_NETWORKS: Record<string, 'MTN MoMo' | 'Airtel Money'> = {
  '77': 'MTN MoMo', '78': 'MTN MoMo', '76': 'MTN MoMo',
  '70': 'Airtel Money', '75': 'Airtel Money', '74': 'Airtel Money',
};

/**
 * Parse a Ugandan mobile number in any common form
 * (0772 123456, 772123456, +256 772 123 456, 00256…).
 * Returns the E.164 number and its network, or null if it is not a
 * Ugandan MTN/Airtel mobile number.
 */
export function parseUgandaMobile(input: string): { e164: string; network: 'MTN MoMo' | 'Airtel Money' } | null {
  let d = input.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0') && d.length === 10) d = '256' + d.slice(1);
  else if (d.length === 9 && d.startsWith('7')) d = '256' + d;
  if (!/^256\d{9}$/.test(d)) return null;
  const network = UG_NETWORKS[d.slice(3, 5)];
  return network ? { e164: '+' + d, network } : null;
}
