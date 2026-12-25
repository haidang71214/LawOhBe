export const BOOKING_QUEUE = 'booking';

export enum BookingJobName {
  /** The consultation starts but was never accepted or paid. */
  EXPIRE = 'expire',
  /** A paid consultation is over. */
  COMPLETE = 'complete',
}

export interface BookingJob {
  bookingId: string;
}
