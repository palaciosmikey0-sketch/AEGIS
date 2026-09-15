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
const unavailableUntil = new Map<string, number>();

const providerSlotNames: Array<{ provider: AIProvider; envKeys: [string, string] }> = [
  { provider: "openai", envKeys: ["OPENAI_API_KEY", "OPENAI_API_KEY_2"] },
  { provider: "gemini", envKeys: ["GEMINI_API_KEY", "GEMINI_API_KEY_2"] },
  { provider: "groq", envKeys: ["GROQ_API_KEY", "GROQ_API_KEY_2"] },
];

export function getAIProviderKeySlots(): AIProviderKeySlot[] {
  return providerSlotNames.flatMap(({ provider, envKeys }) =>
    envKeys.flatMap((envKey) => {
      const key = process.env[envKey]?.trim();
      const blockedUntil = unavailableUntil.get(envKey) ?? 0;
      return key && blockedUntil <= Date.now()
        ? [{ provider, envKey, key }]
        : [];
    }),
  );
}

export function getAIProviderKeys(provider: AIProvider): AIProviderKeySlot[] {
  return getAIProviderKeySlots().filter((slot) => slot.provider === provider);
}

export function getAIProviderAvailability(): Record<AIProvider, number> {
  return {
    openai: getAIProviderKeys("openai").length,
    gemini: getAIProviderKeys("gemini").length,
    groq: getAIProviderKeys("groq").length,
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

export function markAIProviderKeyUnavailable(envKey: string): void {
  unavailableUntil.set(envKey, Date.now() + FAILURE_COOLDOWN_MS);
}

export function markAIProviderKeyAvailable(envKey: string): void {
  unavailableUntil.delete(envKey);
}