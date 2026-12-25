import { InjectQueue } from '@nestjs/bullmq';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bullmq';
import { randomInt } from 'crypto';
import { USER_ROLE } from 'libs/constant';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { User, UserModelName } from 'libs/schemas';
import { Model } from 'mongoose';
import { NotificationService } from '../notification/notification.service';
import { EXPIRE_PAYMENT_JOB, PAYMENT_QUEUE, PaymentJob } from './payment.queue';
import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Payment } from 'libs/schemas';
import {
  CreatePaymentDto,
  ResponseDto,
  PaymentItemResponseDto,
  PaymentListResponseDataDto,
} from './dto';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';
import { getDeletedFilter } from 'libs/utils/pagination.util';
import { RedisService } from 'src/shared/redis';
import { PaymentRepository } from './repository/payment.repository';
import { LawyerPaymentRepository } from './repository/lawyer-payment.repository';
import { PaymentMapper } from './mapper/payment.mapper';
import { BookingRepository } from '../booking/repository/booking.repository';

/** How long a VNPay link stays usable. */
const PAYMENT_WINDOW_MS = 15 * 60 * 1000;

/** Our own response code for links nobody finished. */
const EXPIRED_CODE = 'EXPIRED';

/** Answers VNPay understands on the IPN endpoint. */
export enum GatewayReply {
  OK = '00',
  ORDER_NOT_FOUND = '01',
  ALREADY_CONFIRMED = '02',
  WRONG_AMOUNT = '04',
  BAD_SIGNATURE = '97',
  UNKNOWN_ERROR = '99',
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly lawyerPaymentRepository: LawyerPaymentRepository,
    private readonly bookingRepository: BookingRepository,
    private readonly paymentMapper: PaymentMapper,
    private readonly redisService: RedisService,
    private readonly notificationService: NotificationService,
    @InjectModel(UserModelName) private readonly userModel: Model<User>,
    @InjectQueue(PAYMENT_QUEUE)
    private readonly paymentQueue: Queue<PaymentJob>,
  ) {}

  async createPaymentUrl(
    dto: CreatePaymentDto,
    userId: string,
    ip = '127.0.0.1',
  ): Promise<{ paymentUrl: string; txnRef: string }> {
    const { tmnCode, secretKey, vnpUrl, returnUrl } = this.gatewayConfig();

    const booking = await this.bookingRepository.findById(dto.bookingId);
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.client_id.toString() !== userId) {
      throw new ForbiddenException('This is not your booking');
    }
    if (booking.status !== 'accept') {
      throw new ConflictException(
        `A booking in '${booking.status}' status cannot be paid.`,
      );
    }

    const now = Date.now();
    const txnRef = `${now}${randomInt(1000, 10000)}`;
    const params: Record<string, string> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: tmnCode,
      vnp_Locale: 'vn',
      vnp_CurrCode: 'VND',
      vnp_TxnRef: txnRef,
      vnp_OrderInfo: this.toPlainText(
        dto.orderInfo || `Thanh toan lich hen ${booking._id.toString()}`,
      ),
      vnp_OrderType: 'other',
      vnp_Amount: String(Math.round(booking.amount * 100)),
      vnp_ReturnUrl: returnUrl,
      vnp_IpAddr: ip.replace(/^::ffff:/, ''),
      vnp_CreateDate: this.toVnpayDate(now),
      vnp_ExpireDate: this.toVnpayDate(now + PAYMENT_WINDOW_MS),
    };
    if (dto.bankCode) {
      params.vnp_BankCode = dto.bankCode;
    }

    await this.paymentRepository.create({
      transaction_no: txnRef,
      amount: booking.amount,
      client_id: booking.client_id,
      lawyer_id: booking.lawyer_id,
      booking_id: booking._id,
      status: 'pending',
      payment_method: 'VNPAY',
    });
    await this.scheduleExpiry(txnRef);
    await this.redisService.delByPattern('cache:payments:*');

    // Send exactly the text that was signed, or VNPay rejects the signature
    const query = this.toSignedText(params);
    return {
      paymentUrl: `${vnpUrl}?${query}&vnp_SecureHash=${this.sign(query, secretKey)}`,
      txnRef,
    };
  }

  private gatewayConfig() {
    const env = process.env;
    const config = {
      tmnCode: env.VNP_TMN_CODE || env.VNPAY_TMN_CODE || '',
      secretKey: env.VNP_HASH_SECRET || env.VNPAY_HASH_SECRET || '',
      vnpUrl: env.VNP_URL || env.VNPAY_URL || '',
      returnUrl: env.VNP_RETURN_URL || env.VNPAY_RETURN_URL || '',
    };
    if (Object.values(config).some((value) => !value)) {
      throw new ServiceUnavailableException('Missing VNPay configuration');
    }
    return config;
  }

  private async scheduleExpiry(transactionNo: string): Promise<void> {
    try {
      await this.paymentQueue.add(
        EXPIRE_PAYMENT_JOB,
        { transactionNo },
        {
          jobId: `expire-${transactionNo}`,
          // Leave VNPay some time to report a payment made at the last second
          delay: PAYMENT_WINDOW_MS * 2,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      );
    } catch (error: any) {
      this.logger.error(`Could not schedule payment expiry: ${error.message}`);
    }
  }

  /** VNPay reads every date as GMT+7, whatever the server time zone is. */
  private toVnpayDate(time: number): string {
    return new Date(time + 7 * 3600 * 1000)
      .toISOString()
      .replace(/\D/g, '')
      .slice(0, 14);
  }

  /** VNPay wants the description without accents or special characters. */
  private toPlainText(text: string): string {
    return text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9 .,:-]/g, '')
      .trim();
  }

  private toSignedText(params: Record<string, any>): string {
    const encode = (value: unknown) =>
      encodeURIComponent(String(value)).replace(/%20/g, '+');
    return Object.keys(params)
      .sort()
      .map((key) => `${encode(key)}=${encode(params[key])}`)
      .join('&');
  }

  private sign(text: string, secretKey: string): string {
    return crypto
      .createHmac('sha512', secretKey)
      .update(Buffer.from(text, 'utf-8'))
      .digest('hex');
  }

  verifyVnpayReturn(query: Record<string, any>): boolean {
    const received = String(query['vnp_SecureHash'] || '').toLowerCase();
    const params = Object.fromEntries(
      Object.entries(query).filter(
        ([key]) =>
          key.startsWith('vnp_') &&
          key !== 'vnp_SecureHash' &&
          key !== 'vnp_SecureHashType',
      ),
    );
    const expected = this.sign(
      this.toSignedText(params),
      this.gatewayConfig().secretKey,
    );
    return (
      received.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected))
    );
  }

  /**
   * Apply what VNPay says about a transaction. The browser return and the
   * server-to-server IPN both end up here, in any order and possibly twice.
   */
  async handleGatewayResult(
    query: Record<string, any>,
  ): Promise<{ code: GatewayReply; payment: Payment | null }> {
    if (!this.verifyVnpayReturn(query)) {
      return { code: GatewayReply.BAD_SIGNATURE, payment: null };
    }

    const txnRef = String(query['vnp_TxnRef'] || '');
    const payment = await this.paymentRepository.findByTransactionNo(txnRef);
    if (!payment) {
      return { code: GatewayReply.ORDER_NOT_FOUND, payment: null };
    }
    if (Number(query['vnp_Amount']) !== Math.round(payment.amount * 100)) {
      return { code: GatewayReply.WRONG_AMOUNT, payment };
    }

    const responseCode = String(query['vnp_ResponseCode'] || '99');
    const isPaid =
      responseCode === '00' &&
      (query['vnp_TransactionStatus'] ?? '00') === '00';
    const updated = isPaid
      ? await this.processSuccessfulPayment(txnRef, responseCode)
      : await this.processFailedPayment(txnRef, responseCode);

    return updated
      ? { code: GatewayReply.OK, payment: updated }
      : { code: GatewayReply.ALREADY_CONFIRMED, payment };
  }

  /** Returns null when the payment was already settled. */
  async processSuccessfulPayment(transactionNo: string, responseCode = '00') {
    const payment = await this.paymentRepository.findOneAndUpdate(
      {
        transaction_no: transactionNo,
        // Money that arrives after we gave up waiting still counts
        $or: [
          { status: 'pending' },
          { status: 'failed', response_code: EXPIRED_CODE },
        ],
      },
      {
        status: 'success',
        response_code: responseCode,
        payment_date: new Date(),
      },
      { new: true },
    );
    if (!payment) return null;

    const booking = payment.booking_id
      ? await this.bookingRepository.findOneAndUpdate(
          { _id: payment.booking_id, status: 'accept' },
          { status: 'paid', income: payment.amount, amount: payment.amount },
        )
      : null;

    if (payment.booking_id && !booking) {
      // Paid twice, or the booking was cancelled while the client was paying
      await this.askAdminsToRefund(payment);
    } else {
      await this.createLawyerPaymentSplit(payment);
      await this.notifyPaid(payment);
    }

    await this.redisService.delByPattern('cache:bookings:*');
    await this.redisService.delByPattern('cache:users:detail:*');
    await this.redisService.delByPattern('cache:payments:*');
    return payment;
  }

  /** Returns null when the payment was already settled. */
  async processFailedPayment(transactionNo: string, responseCode = '97') {
    const payment = await this.paymentRepository.findOneAndUpdate(
      { transaction_no: transactionNo, status: 'pending' },
      {
        status: 'failed',
        response_code: responseCode,
        payment_date: new Date(),
      },
      { new: true },
    );
    if (payment) {
      await this.redisService.delByPattern('cache:payments:*');
    }
    return payment;
  }

  /** The payment link ran out: the client can open a new one. */
  async expirePayment(transactionNo: string): Promise<void> {
    await this.processFailedPayment(transactionNo, EXPIRED_CODE);
  }

  private async notifyPaid(payment: Payment): Promise<void> {
    const amount = payment.amount.toLocaleString('vi-VN');
    await this.notify(
      payment.lawyer_id,
      'Khách hàng đã thanh toán',
      `Lịch hẹn tư vấn đã được thanh toán ${amount} VND.`,
      payment,
    );
    await this.notify(
      payment.client_id,
      'Thanh toán thành công',
      `Bạn đã thanh toán ${amount} VND cho lịch hẹn tư vấn.`,
      payment,
    );
  }

  private async askAdminsToRefund(payment: Payment): Promise<void> {
    this.logger.warn(
      `Payment ${payment.transaction_no} has no payable booking, refund needed`,
    );
    const admins = await this.userModel.find({ role: 'admin' });
    for (const admin of admins) {
      await this.notify(
        admin._id,
        'Cần hoàn tiền cho khách',
        `Giao dịch ${payment.transaction_no} đã thu ${payment.amount.toLocaleString('vi-VN')} VND nhưng lịch hẹn không còn hiệu lực.`,
        payment,
      );
    }
  }

  private async notify(
    recipient: unknown,
    title: string,
    content: string,
    payment: Payment,
  ): Promise<void> {
    if (!recipient) return;
    try {
      await this.notificationService.createNotification({
        recipient_id: String(recipient),
        title,
        content,
        type: 'PAYMENT',
        metadata: { reference_id: payment.booking_id?.toString() },
      });
    } catch (error: any) {
      this.logger.error(`Could not notify about payment: ${error.message}`);
    }
  }

  async createLawyerPaymentSplit(payment: Payment) {
    if (!payment.lawyer_id) return null;

    const existing = await this.lawyerPaymentRepository.findByPaymentId(
      payment._id,
    );
    if (existing) return existing;

    const commissionRate = 0.1;
    const commission = Math.round(payment.amount * commissionRate);
    const lawyerAmount = payment.amount - commission;

    const lawyerPayment = await this.lawyerPaymentRepository.create({
      payment_id: payment._id,
      lawyer_id: payment.lawyer_id,
      amount: lawyerAmount,
      commission: commission,
      status: 'success',
      transaction_no: `LP_${payment.transaction_no}`,
      payment_date: new Date(),
      payment_method: payment.payment_method || 'VNPAY',
    });

    await this.redisService.delByPattern('cache:payments:*');
    return lawyerPayment;
  }

  async getLawyerPayments(
    lawyerId: string,
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<any>> {
    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter = {
      lawyer_id: lawyerId,
      ...getDeletedFilter(queryDto?.status_deleted),
    };

    const { data: payments, total } =
      await this.lawyerPaymentRepository.findWithPagination(
        filter,
        page,
        limit,
        { createdAt: -1 },
        'payment_id',
      );

    return ResponseDto.success(
      {
        data: payments,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      'Lawyer payments retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getLawyerIncomeSummary(lawyerId: string): Promise<ResponseDto<any>> {
    const summary =
      await this.lawyerPaymentRepository.getIncomeSummary(lawyerId);

    return ResponseDto.success(
      {
        ...summary,
        commissionRate: '10%',
      },
      'Revenue summary retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getLawyerPaymentsForAdmin(
    userId: string,
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<any>> {
    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter = getDeletedFilter(queryDto?.status_deleted);

    const { data: payments, total } =
      await this.lawyerPaymentRepository.findWithPagination(
        filter,
        page,
        limit,
        { createdAt: -1 },
        [
          { path: 'lawyer_id', select: 'name email phone' },
          { path: 'payment_id' },
        ],
      );

    // Over every transaction, not only the ones on this page
    const totalPlatformCommission =
      await this.lawyerPaymentRepository.sumCommission(filter);

    return ResponseDto.success(
      {
        totalCommissionRevenue: totalPlatformCommission,
        totalTransactions: total,
        data: payments,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      'Admin lawyer payments retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getPaymentForAdmin(
    userId: string,
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<PaymentListResponseDataDto>> {
    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter = getDeletedFilter(queryDto?.status_deleted);

    const { data: response, total } =
      await this.paymentRepository.findWithPagination(
        filter,
        page,
        limit,
        { createdAt: -1 },
        [
          { path: 'client_id', select: 'name email phone avartar_url' },
          { path: 'lawyer_id', select: 'name email phone avartar_url' },
        ],
      );

    return ResponseDto.success(
      {
        ...this.paymentMapper.toListResponseDto(response, total, page, limit),
        totalRevenue: await this.paymentRepository.sumPaidAmount(filter),
      },
      'Payments retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getUserPayment(
    userId: string,
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<PaymentListResponseDataDto>> {
    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter = {
      client_id: userId,
      ...getDeletedFilter(queryDto?.status_deleted),
    };

    const { data: response, total } =
      await this.paymentRepository.findWithPagination(filter, page, limit, {
        createdAt: -1,
      });

    return ResponseDto.success(
      this.paymentMapper.toListResponseDto(response, total, page, limit),
      'Payment history retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getPaymentById(
    id: string,
    viewer: Pick<AuthorizedMetadata, 'userId' | 'role'>,
  ): Promise<ResponseDto<PaymentItemResponseDto>> {
    const response = await this.paymentRepository.findById(id);
    if (!response) {
      throw new NotFoundException('Payment not found');
    }
    const isParticipant = [response.client_id, response.lawyer_id].some(
      (person) => person?.toString() === viewer.userId,
    );
    if (!isParticipant && viewer.role !== USER_ROLE.ADMIN) {
      throw new ForbiddenException('This is not your payment');
    }

    return ResponseDto.success(
      this.paymentMapper.toResponseDto(response),
      'Payment details retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getPaymentStatus(txnRef: string): Promise<ResponseDto<any>> {
    const payment = await this.paymentRepository.findOne({
      transaction_no: txnRef,
    });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    return ResponseDto.success(
      { status: payment.status, txnRef: payment.transaction_no },
      'Payment status retrieved successfully',
      HttpStatus.OK,
    );
  }
}
