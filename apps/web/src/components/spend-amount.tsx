import { t, type Locale } from "@/lib/i18n";
import type { SpendBreakdown } from "@/lib/types";
import { usd } from "./ui";

function combineSpend(rows: { cost: number; spendBreakdown?: SpendBreakdown }[]): SpendBreakdown {
  const combined: SpendBreakdown = { realUsd: null, simulatedUsd: null, unverifiedUsd: null };
  for (const { cost, spendBreakdown } of rows) {
    const portions = spendBreakdown ?? { realUsd: null, simulatedUsd: null, unverifiedUsd: cost || null };
    for (const key of ["realUsd", "simulatedUsd", "unverifiedUsd"] as const) {
      if (portions[key] != null) combined[key] = (combined[key] ?? 0) + portions[key];
    }
  }
  return combined;
}

export function SpendAmount({ value, rows, locale, showZeroSimulated = false }: {
  value: string;
  rows: { cost: number; spendBreakdown?: SpendBreakdown }[];
  locale: Locale;
  showZeroSimulated?: boolean;
}) {
  const breakdown = combineSpend(rows);
  const simulated = showZeroSimulated ? breakdown.simulatedUsd : breakdown.simulatedUsd || null;
  const unverified = breakdown.unverifiedUsd || null;
  if (simulated == null && unverified == null) return value;
  const portions = [
    { cost: breakdown.realUsd, label: t(locale, "finance.realSpend") },
    { cost: simulated, label: t(locale, "finance.simulatedSpend") },
    { cost: unverified, label: t(locale, "finance.unverifiedSpend") },
  ].filter(({ cost }) => cost != null);
  return (
    <span className="q-finance-amount">
      <span>{value}</span>
      {portions.map(({ cost, label }) => (
        <span key={label} className="q-finance-provenance">{portions.length > 1 && <span>{usd(cost)} </span>}{label}</span>
      ))}
    </span>
  );
}
