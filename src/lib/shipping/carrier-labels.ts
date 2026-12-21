/**
 * Carrier keys in a product's shipment counts. "UPS" and "USPS" are shipments we paid for and chose the carrier of;
 * "UPS collect" was billed to the receiver or a third party, who chose the carrier; "UPS pending" isn't on an
 * imported cost report yet (or was counted before who paid was recorded), so it's presumed ours; "USPS expedited" and
 * "UPS expedited" are ours, but the customer paid for expedited shipping (and so chose the service): they count for
 * the warehouse split, not the carrier split.
 */
export const CARRIER_LABELS: Record<string, string> = { UPS: "UPS prepaid", "UPS pending": "UPS, who paid not known yet", "UPS collect": "UPS collect/third-party", USPS: "USPS", "USPS expedited": "USPS expedited (customer paid)", "UPS expedited": "UPS expedited (customer paid)" };

/** "1 USPS, 5 UPS prepaid, 15 UPS collect/third-party": USPS, then UPS prepaid, not invoiced and collect. */
export function carrierCounts(carriers: Record<string, number> | null | undefined): string {
  const order = ["USPS", "UPS", "UPS pending", "UPS collect"];
  const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : order.length);
  return Object.entries(carriers ?? {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([c, n]) => `${n} ${CARRIER_LABELS[c] ?? c}`)
    .join(", ");
}

/**
 * How many of a product's UPS shipments not yet on an invoice ("UPS pending") to count as ours: the same share as
 * its UPS shipments whose payer is known (a product whose checked UPS shipments are 10 of 11 collect is mostly
 * shipped collect), else all of them. `rate` is that prepaid share, or null when none is known yet.
 */
export function pendingAsOurs(carriers: Record<string, number> | null | undefined): { pending: number; ours: number; rate: number | null } {
  const pending = carriers?.["UPS pending"] ?? 0, prepaid = carriers?.UPS ?? 0, collect = carriers?.["UPS collect"] ?? 0;
  const rate = prepaid + collect > 0 ? prepaid / (prepaid + collect) : null;
  return { pending, ours: rate == null ? pending : pending * rate, rate };
}
