export type SenseTone = "teal" | "gold" | "coral" | "blue" | "purple";

const SENSE_TONES: SenseTone[] = ["teal", "gold", "coral", "blue", "purple"];

export function normalizeSense(value?: string | null): string {
  return (value || "")
    .trim()
    .toLocaleLowerCase()
    .replace(/[；;、，,。.!！?？\s]+/g, "");
}

export function senseToneFor(value?: string | null): SenseTone | undefined {
  const normalized = normalizeSense(value);
  if (!normalized) return undefined;
  let hash = 0;
  for (const character of normalized) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return SENSE_TONES[hash % SENSE_TONES.length];
}

export function splitDictionaryMeanings(value?: string | null): string[] {
  return (value || "")
    .split(/[；;、，,\/|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
