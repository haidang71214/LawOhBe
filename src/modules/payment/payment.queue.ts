export const PAYMENT_QUEUE = 'payment';
export const EXPIRE_PAYMENT_JOB = 'expire';

export interface PaymentJob {
  transactionNo: string;
}
