
export function resetProviderCooldowns(): void {
  // Restablece contadores de error de API keys en cada ciclo autónomo
  for (const slot of providerSlots) {
    if (slot.status === "exhausted" || slot.status === "rate_limited") {
      slot.status = "configured";
      slot.errorCount = 0;
    }
  }
}
export type AIProvider = "openai" | "gemini" | "groq";

export interface AIProviderKeySlot {
  provider: AIProvider;
  envKey: string;
  key: string;
}

export type AIProviderSlotStatus =
  | "configured"
  | "not_configured"
  | "temporarily_unavailable";

const FAILURE_COOLDOWN_MS = 15 * 60_000;

const unavailableUntilRow1 = new Map<string, number>();
const unavailableUntilRow2 = new Map<string, number>();

const providerSlotNames: Array<{ provider: AIProvider; envKeys: [string, string] }> = [
  { provider: "openai", envKeys: ["OPENAI_API_KEY", "OPENAI_API_KEY_2"] },
  { provider: "gemini", envKeys: ["GEMINI_API_KEY", "GEMINI_API_KEY_2"] },
  { provider: "groq", envKeys: ["GROQ_API_KEY", "GROQ_API_KEY_2"] },
];

const providerSlotNamesRow1: Array<{ provider: AIProvider; envKey: string }> =
  providerSlotNames.map(({ provider, envKeys }) => ({
    provider,
    envKey: envKeys[0],
  }));

const providerSlotNamesRow2: Array<{ provider: AIProvider; envKey: string }> =
  providerSlotNames.map(({ provider, envKeys }) => ({
    provider,
    envKey: envKeys[1],
  }));

function getSlots(
  row: 1 | 2,
): AIProviderKeySlot[] {
  const names = row === 1 ? providerSlotNamesRow1 : providerSlotNamesRow2;
  const unavailableUntil =
    row === 1 ? unavailableUntilRow1 : unavailableUntilRow2;

  return names.flatMap(({ provider, envKey }) => {
    const key = process.env[envKey]?.trim();
    const blockedUntil = unavailableUntil.get(envKey) ?? 0;

    return key && blockedUntil <= Date.now()
      ? [{ provider, envKey, key }]
      : [];
  });
}

export function getAI1ProviderKeySlots(): AIProviderKeySlot[] {
  return getSlots(1);
}

export function getAI2ProviderKeySlots(): AIProviderKeySlot[] {
  return getSlots(2);
}

export function getAI1ProviderKeys(provider: AIProvider): AIProviderKeySlot[] {
  return getAI1ProviderKeySlots().filter((slot) => slot.provider === provider);
}

export function getAI2ProviderKeys(provider: AIProvider): AIProviderKeySlot[] {
  return getAI2ProviderKeySlots().filter((slot) => slot.provider === provider);
}

export function getAI1ProviderAvailability(): Record<AIProvider, number> {
  return {
    openai: getAI1ProviderKeys("openai").length,
    gemini: getAI1ProviderKeys("gemini").length,
    groq: getAI1ProviderKeys("groq").length,
  };
}

export function getAI2ProviderAvailability(): Record<AIProvider, number> {
  return {
    openai: getAI2ProviderKeys("openai").length,
    gemini: getAI2ProviderKeys("gemini").length,
    groq: getAI2ProviderKeys("groq").length,
  };
}

export function getAIProviderSlotStatuses(): Array<{
  provider: AIProvider;
  slot: 1 | 2;
  status: AIProviderSlotStatus;
}> {
  return providerSlotNames.flatMap(({ provider, envKeys }) =>
    envKeys.map((envKey, index) => {
      const configured = Boolean(process.env[envKey]?.trim());
      const unavailableUntil =
        index === 0 ? unavailableUntilRow1 : unavailableUntilRow2;
      const blockedUntil = unavailableUntil.get(envKey) ?? 0;

      return {
        provider,
        slot: (index + 1) as 1 | 2,
        status: !configured
          ? "not_configured"
          : blockedUntil > Date.now()
            ? "temporarily_unavailable"
            : "configured",
      };
    }),
  );
}

export function markAI1ProviderKeyUnavailable(envKey: string): void {
  unavailableUntilRow1.set(envKey, Date.now() + FAILURE_COOLDOWN_MS);
}

export function markAI2ProviderKeyUnavailable(envKey: string): void {
  unavailableUntilRow2.set(envKey, Date.now() + FAILURE_COOLDOWN_MS);
}

export function markAI1ProviderKeyAvailable(envKey: string): void {
  unavailableUntilRow1.delete(envKey);
}

export function markAI2ProviderKeyAvailable(envKey: string): void {
  unavailableUntilRow2.delete(envKey);
}