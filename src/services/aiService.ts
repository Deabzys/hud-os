import { invoke } from "@tauri-apps/api/core";
import type { AiSettings, ChatMessage, ChatProvider } from "../types";

export const OPENROUTER_FREE_MODEL = "openrouter/free";

export const OPENROUTER_MODEL_PRESETS = [
  OPENROUTER_FREE_MODEL,
  "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
  "nvidia/nemotron-3-ultra:free",
] as const;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  chatProvider: "openrouter",
  openRouterApiKey: "",
  openRouterModel: OPENROUTER_FREE_MODEL,
  customBaseUrl: "https://api.openai.com/v1",
  customApiKey: "",
  customModel: "gpt-4o-mini",
};

interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatCompletionResult {
  text: string;
  model: string;
  fallbackFrom?: string;
  fallbackStatus?: 429 | 503;
}

function providerConfig(settings: AiSettings): ProviderConfig {
  if (settings.chatProvider === "custom") {
    return {
      baseUrl: settings.customBaseUrl.trim(),
      apiKey: settings.customApiKey.trim(),
      model: settings.customModel.trim(),
    };
  }
  return {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: settings.openRouterApiKey.trim(),
    model: settings.openRouterModel.trim(),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function retryableOpenRouterStatus(error: unknown): 429 | 503 | null {
  const status = errorText(error).match(/\bHTTP\s+(429|503)\b/i)?.[1];
  return status === "429" ? 429 : status === "503" ? 503 : null;
}

export function selectedChatKey(settings: AiSettings): string {
  return providerConfig(settings).apiKey;
}

async function requestCompletion(
  config: ProviderConfig,
  messages: ChatMessage[],
): Promise<string> {
  return invoke<string>("chat_completion", {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    messages: messages.map(({ role, text }) => ({ role, content: text })),
  });
}

export async function sendChatCompletion(
  messages: ChatMessage[],
  settings: AiSettings,
): Promise<ChatCompletionResult> {
  const config = providerConfig(settings);
  if (!config.apiKey) {
    throw new Error(`Configure a chave de API do ${settings.chatProvider} em CONFIGURAÇÕES.`);
  }
  if (!config.model) {
    throw new Error("Informe o nome do modelo em CONFIGURAÇÕES.");
  }
  if (!config.baseUrl) {
    throw new Error("Informe a Base URL em CONFIGURAÇÕES.");
  }

  try {
    const text = await requestCompletion(config, messages);
    return { text, model: config.model };
  } catch (error) {
    const status = retryableOpenRouterStatus(error);
    if (
      settings.chatProvider !== "openrouter"
      || config.model === OPENROUTER_FREE_MODEL
      || status === null
    ) {
      throw error;
    }

    try {
      const text = await requestCompletion(
        { ...config, model: OPENROUTER_FREE_MODEL },
        messages,
      );
      return {
        text,
        model: OPENROUTER_FREE_MODEL,
        fallbackFrom: config.model,
        fallbackStatus: status,
      };
    } catch (fallbackError) {
      throw new Error(
        `${errorText(error)}. O fallback ${OPENROUTER_FREE_MODEL} também falhou: ${errorText(fallbackError)}`,
      );
    }
  }
}

export async function openProviderKeyPage(provider: ChatProvider): Promise<void> {
  if (provider === "custom") {
    throw new Error("O provedor personalizado não possui uma página de criação de chave definida.");
  }
  await invoke("open_provider_key_page", { provider });
}
