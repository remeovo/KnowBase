import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MESSAGE_QUEUE_NAMES,
  MESSAGE_ROUTING_KEYS,
} from '../message-queue/message-queue.constants';
import { MessageQueueService } from '../message-queue/message-queue.service';
import { WikiReleaseDraftService } from './wiki-release-draft.service';
import type { WikiReleaseDraftMessage } from './wiki-release-selection';

@Injectable()
export class WikiReleaseDraftConsumer implements OnModuleInit {
  constructor(
    private readonly config: ConfigService,
    private readonly queue: MessageQueueService,
    private readonly drafts: WikiReleaseDraftService,
  ) {}

  async onModuleInit() {
    const enabled = this.config.get<string | boolean>(
      'PIPELINE_WORKERS_ENABLED',
      true,
    );
    if (![true, 'true'].includes(enabled)) return;
    await this.queue.consume<WikiReleaseDraftMessage>(
      MESSAGE_QUEUE_NAMES.WIKI_RELEASE_DRAFT,
      MESSAGE_ROUTING_KEYS.WIKI_RELEASE_DRAFT,
      async (task) => {
        if (task.type !== 'WIKI_RELEASE_DRAFT')
          throw new Error('Unsupported Wiki release draft command');
        await this.drafts.run(task);
      },
    );
  }
}
