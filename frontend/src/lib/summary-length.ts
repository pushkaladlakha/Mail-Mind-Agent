export const SUMMARY_LABELS = { 1: "Short", 2: "Medium", 3: "Detailed" } as const;
export type SummaryLength = keyof typeof SUMMARY_LABELS;

export function summaryLength(value: unknown): SummaryLength {
  return value === 1 || value === 3 ? value : 2;
}
