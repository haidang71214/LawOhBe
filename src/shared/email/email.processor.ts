import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { EmailService } from './email.service';
import { MAIL_QUEUE, MailJob } from './email.queue';

/** Sends queued emails; BullMQ retries the job when SMTP fails. */
@Processor(MAIL_QUEUE)
export class EmailProcessor extends WorkerHost {
  constructor(private readonly emailService: EmailService) {
    super();
  }

  async process(job: Job<MailJob>): Promise<void> {
    await this.emailService.deliver(job.data);
  }
}
