import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { jwtSecret } from '../common/auth/jwt-settings';
import { AnswerFeedbackController } from './answer-feedback.controller';
import { AnswerFeedbackReceiptService } from './answer-feedback-receipt.service';
import { AnswerFeedbackService } from './answer-feedback.service';
import { AnswerFeedbackStore } from './answer-feedback.store';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ secret: jwtSecret(config) }),
    }),
  ],
  controllers: [AnswerFeedbackController],
  providers: [
    AnswerFeedbackReceiptService,
    AnswerFeedbackStore,
    AnswerFeedbackService,
  ],
  exports: [AnswerFeedbackReceiptService],
})
export class AnswerFeedbackModule {}
