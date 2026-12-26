import { ConfigService } from '@nestjs/config';

export interface OpenAiChatSettings {
  apiKey: string;
  baseURL: string;
  model: string;
  gateway?: { provider: 'litellm'; revision: string };
  backup?: { apiKey: string; baseURL: string };
}

function endpoint(baseURL: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error(`${name} must be an HTTP(S) URL`);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      `${name} must be an HTTP(S) URL without credentials, query or fragment`,
    );
  return url;
}

export function openAiChatSettings(
  config: ConfigService,
  prefix: 'DEEPSEEK' | 'LITELLM',
): OpenAiChatSettings {
  const gateway = prefix === 'LITELLM';
  const apiKey = config.get<string>(`${prefix}_API_KEY`)?.trim();
  if (!apiKey)
    throw new Error(
      `${prefix}_API_KEY is required for the ${gateway ? 'LiteLLM' : 'DeepSeek'} answer provider`,
    );
  const model = config
    .get<string>(
      `${prefix}_MODEL`,
      gateway ? 'deepseek-flash' : 'deepseek-v4-pro',
    )
    .trim();
  if (!model) throw new Error(`${prefix}_MODEL must not be empty`);
  const baseURL = config
    .get<string>(
      `${prefix}_BASE_URL`,
      gateway ? 'http://127.0.0.1:4000/v1' : 'https://api.deepseek.com',
    )
    .trim();
  const url = endpoint(baseURL, `${prefix}_BASE_URL`);
  const backupURL = gateway
    ? config.get<string>('LITELLM_BACKUP_BASE_URL')?.trim()
    : undefined;
  const backupKey = gateway
    ? config.get<string>('LITELLM_BACKUP_API_KEY')?.trim()
    : undefined;
  if (backupURL || backupKey) {
    if (!backupURL || !backupKey || model !== 'deepseek-flash')
      throw new Error(
        'LiteLLM backup requires an address, a key and the exact deepseek-flash route',
      );
    if (endpoint(backupURL, 'LITELLM_BACKUP_BASE_URL').origin === url.origin)
      throw new Error('LiteLLM backup must use a separate origin');
  }
  return {
    apiKey,
    baseURL: baseURL.replace(/\/+$/, ''),
    model,
    ...(backupURL && backupKey
      ? {
          backup: { apiKey: backupKey, baseURL: backupURL.replace(/\/+$/, '') },
        }
      : {}),
    ...(gateway
      ? {
          gateway: {
            provider: 'litellm' as const,
            revision: '1.112.0',
          },
        }
      : {}),
  };
}
