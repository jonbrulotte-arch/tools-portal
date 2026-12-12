import type { RefreshResult } from "@/lib/shipping/usps-zones";

// Wording for the USPS zone chart card (client-safe: no database imports).

/** "Las Vegas, NV and Groveport, OH": our warehouses (named from the last refresh), then any other stored prefixes as a count. */
export function originPlaces(prefixes: string[], r: RefreshResult | null): string {
  const named = (r?.warehouses ?? []).filter((w) => prefixes.includes(w.prefix));
  const others = prefixes.filter((p) => !named.some((w) => w.prefix === p));
  const parts = [...named.map((w) => w.name), ...(others.length === 1 ? [`ZIP prefix ${others[0]}`] : others.length > 1 ? [`${others.length} other ZIP prefixes`] : [])];
  return parts.length <= 1 ? (parts[0] ?? "no warehouses") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}
