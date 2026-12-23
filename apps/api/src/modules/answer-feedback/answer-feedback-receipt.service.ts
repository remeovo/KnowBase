import { BadRequestException, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import type { AnswerResult } from '../answer/answer.service';
import type { FeedbackSource } from './answer-feedback.types';

const purpose = 'answer_feedback';

interface Receipt {
  sub: string;
  purpose: string;
  requestId: string;
  questionHash: string;
  topK: number;
  issuedAtMs: number;
  sources: FeedbackSource[];
}

function hashQuestion(question: string): string {
  return createHash('sha256').update(question.trim()).digest('base64url');
}

@Injectable()
export class AnswerFeedbackReceiptService {
  constructor(private readonly jwt: JwtService) {}

  issue(
    userId: string,
    requestId: string,
    topK: number,
    result: AnswerResult,
  ): string {
    const sources = result.citations.flatMap(
      ({ sourceId, documentId, sourceReference, sourceType }) =>
        sourceReference && sourceType !== 'graph'
          ? [{ sourceId, documentId, sourceReference }]
          : [],
    );
    return this.jwt.sign(
      {
        sub: userId,
        purpose,
        requestId,
        questionHash: hashQuestion(result.question),
        topK,
        issuedAtMs: Date.now(),
        sources,
      } satisfies Receipt,
      { expiresIn: '8h' },
    );
  }

  read(token: string, userId: string, question: string): Receipt {
    let receipt: Receipt | undefined;
    try {
      receipt = this.jwt.verify<Receipt>(token);
    } catch {
      throw new BadRequestException(
        'Answer feedback receipt is invalid or expired',
      );
    }
    if (
      !receipt ||
      receipt.purpose !== purpose ||
      receipt.sub !== userId ||
      receipt.questionHash !== hashQuestion(question)
    )
      throw new BadRequestException(
        'Answer feedback receipt does not match this answer',
      );
    return receipt;
  }
}
