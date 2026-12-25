import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { PAYMENT_QUEUE, PaymentJob } from './payment.queue';
import { PaymentService } from './payment.service';

/** Closes payment links that were opened but never finished. */
@Processor(PAYMENT_QUEUE)
export class PaymentProcessor extends WorkerHost {
  constructor(private readonly paymentService: PaymentService) {
    super();
  }

  async process(job: Job<PaymentJob>): Promise<void> {
    await this.paymentService.expirePayment(job.data.transactionNo);
  }
}
