import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { BOOKING_QUEUE, BookingJob, BookingJobName } from './booking.queue';
import { BookingService } from './booking.service';

@Processor(BOOKING_QUEUE)
export class BookingProcessor extends WorkerHost {
  constructor(private readonly bookingService: BookingService) {
    super();
  }

  async process(job: Job<BookingJob>): Promise<void> {
    const { bookingId } = job.data;
    switch (job.name as BookingJobName) {
      case BookingJobName.EXPIRE:
        return this.bookingService.expireBooking(bookingId);
      case BookingJobName.COMPLETE:
        return this.bookingService.completeBooking(bookingId);
    }
  }
}
