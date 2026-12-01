import { TaxAtProperty } from "../hotel-providers/hotel-provider.interface";

/** An amount in the currency the supplier quoted it in. Never converted. */
export interface FeeAmount {
  currency: string;
  amount: number;
}

/** Adds fee lists together, one entry per currency. */
export function mergeFees(a: FeeAmount[], b: FeeAmount[]): FeeAmount[] {
  const merged = new Map<string, number>();
  for (const { currency, amount } of [...a, ...b]) {
    merged.set(currency, (merged.get(currency) ?? 0) + amount);
  }
  return [...merged].map(([currency, amount]) => ({
    currency,
    amount: Math.round(amount * 100) / 100,
  }));
}

/**
 * A rate's taxes payable at the hotel, per currency, in the currency the
 * supplier quoted. The amounts are taken as the total for the rate's rooms and
 * the whole stay. No exchange rate is used anywhere.
 */
export function summarizePayAtProperty(
  taxes: TaxAtProperty[] | undefined,
): FeeAmount[] {
  return mergeFees(
    [],
    (taxes ?? [])
      .filter((tax) => Number(tax.amount) > 0)
      .map((tax) => ({
        currency: tax.currencyCode?.trim().toUpperCase() ?? "",
        amount: Number(tax.amount),
      })),
  );
}
