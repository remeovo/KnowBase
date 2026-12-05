import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Response } from 'express';
import { AnswerFailure, AnswerFailureCode } from './answer-failure';

const responses: Record<
  AnswerFailureCode,
  { status: number; message: string; retryable: boolean }
> = {
  ANSWER_SOURCE_CHANGED: {
    status: 409,
    message: '回答所用来源或访问权限已变化，本次问答已停止，请重新提问。',
    retryable: false,
  },
  ANSWER_ACCESS_UNAVAILABLE: {
    status: 503,
    message: '暂时无法确认来源访问权限，本次问答已停止，请稍后重试。',
    retryable: true,
  },
  ANSWER_CANCELLED: {
    status: 499,
    message: '本次问答已取消。',
    retryable: false,
  },
  ANSWER_TIMEOUT: {
    status: 504,
    message: '本次问答超时，请稍后重试。',
    retryable: true,
  },
  ANSWER_BUDGET_EXCEEDED: {
    status: 429,
    message: '本次问答已达到检索或模型调用预算，请缩小问题范围。',
    retryable: false,
  },
  MODEL_TIMEOUT: {
    status: 504,
    message: '回答生成超时，请稍后重试。',
    retryable: true,
  },
  MODEL_RATE_LIMITED: {
    status: 503,
    message: '问答服务繁忙，请稍后重试。',
    retryable: true,
  },
  MODEL_PAYMENT_REQUIRED: {
    status: 503,
    message:
      '问答模型账户需要处理付款问题，请联系管理员检查余额与计费状态。',
    retryable: false,
  },
  MODEL_UNAVAILABLE: {
    status: 503,
    message: '问答模型暂时不可用，请稍后重试。',
    retryable: true,
  },
  MODEL_CONFIGURATION_ERROR: {
    status: 503,
    message: '问答模型配置异常，请联系管理员。',
    retryable: false,
  },
  MODEL_INVALID_RESPONSE: {
    status: 502,
    message: '模型未返回完整有效的回答，请重新提问。',
    retryable: false,
  },
  MODEL_OUTPUT_LIMIT: {
    status: 502,
    message: '回答超出长度限制，请缩小问题范围。',
    retryable: false,
  },
};

@Catch(AnswerFailure)
export class AnswerFailureFilter implements ExceptionFilter {
  catch(error: AnswerFailure, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    // A disconnected socket cannot receive a cancellation response.
    if (response.destroyed || response.writableEnded) return;
    const contract = responses[error.code];
    if (error.retryAfterMs !== undefined)
      response.setHeader(
        'Retry-After',
        String(Math.min(86400, Math.ceil(error.retryAfterMs / 1000))),
      );
    response.status(contract.status).json({
      statusCode: contract.status,
      code: error.code,
      message: contract.message,
      retryable: contract.retryable,
    });
  }
}
