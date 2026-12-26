import { ChatOpenAI } from '@langchain/openai';
import {
  ANSWER_MODEL_MAX_OUTPUT_TOKENS,
  ANSWER_MODEL_TIMEOUT_MS,
} from './answer-budget';
import { invokeAnswerModel } from './chat-model-invocation';
import { ChatModelProvider } from './chat-model.types';
import { fetchWithModelDiagnostics } from './model-fetch';
import { fetchWithGatewayDiagnostics } from './litellm-fetch';
import { OpenAiChatSettings } from './openai-chat-settings';
import { withModelRoute } from '../observability/model-call-telemetry';

// Shared transport only; generation, citation and source-access decisions remain outside.
export class OpenAiChatModel implements ChatModelProvider {
  readonly modelName: string;
  private readonly model: ChatOpenAI;
  private readonly backup?: ChatOpenAI;
  constructor(private readonly settings: OpenAiChatSettings) {
    this.modelName = settings.model;
    this.model = this.client(settings);
    if (settings.backup) this.backup = this.client(settings.backup);
  }

  private client(endpoint: Pick<OpenAiChatSettings, 'apiKey' | 'baseURL'>) {
    return new ChatOpenAI({
      apiKey: endpoint.apiKey,
      model: this.modelName,
      configuration: {
        baseURL: endpoint.baseURL,
        fetch: this.settings.gateway
          ? fetchWithGatewayDiagnostics
          : fetchWithModelDiagnostics,
      },
      useResponsesApi: false,
      streaming: false,
      temperature: 0,
      maxTokens: ANSWER_MODEL_MAX_OUTPUT_TOKENS,
      timeout: ANSWER_MODEL_TIMEOUT_MS,
      maxRetries: 0,
      modelKwargs: { thinking: { type: 'disabled' } },
    });
  }
  generate(prompt: string): Promise<string> {
    const backup = this.backup;
    return withModelRoute(this.settings.gateway, () =>
      invokeAnswerModel(
        (signal) => this.model.invoke(prompt, { signal }),
        this.modelName,
        this.settings.gateway ? this.modelName : undefined,
        prompt,
        backup ? (signal) => backup.invoke(prompt, { signal }) : undefined,
      ),
    );
  }
}
