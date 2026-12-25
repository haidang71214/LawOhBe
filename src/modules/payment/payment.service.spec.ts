import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getModelToken } from '@nestjs/mongoose';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { UserModelName } from 'libs/schemas';
import { NotificationService } from '../notification/notification.service';
import { PAYMENT_QUEUE } from './payment.queue';
import { GatewayReply, PaymentService } from './payment.service';
import { PaymentRepository } from './repository/payment.repository';
import { LawyerPaymentRepository } from './repository/lawyer-payment.repository';
import { BookingRepository } from '../booking/repository/booking.repository';
import { PaymentMapper } from './mapper/payment.mapper';
import { RedisService } from 'src/shared/redis';

describe('PaymentService (Unit Test)', () => {
  let service: PaymentService;
  let paymentRepository: jest.Mocked<any>;
  let lawyerPaymentRepository: jest.Mocked<any>;
  let bookingRepository: jest.Mocked<any>;
  let redisService: jest.Mocked<any>;
  let notificationService: jest.Mocked<any>;
  let userModel: jest.Mocked<any>;

  beforeEach(async () => {
    paymentRepository = {
      create: jest.fn(),
      findOneAndUpdate: jest.fn(),
      findById: jest.fn(),
      findByTransactionNo: jest.fn(),
      findOne: jest.fn(),
      findWithPagination: jest.fn(),
    };

    lawyerPaymentRepository = {
      create: jest.fn(),
      findByPaymentId: jest.fn(),
      find: jest.fn(),
      getIncomeSummary: jest.fn().mockResolvedValue({
        totalTransactions: 5,
        totalGrossRevenue: 1000000,
        totalNetIncome: 900000,
        totalPlatformCommission: 100000,
      }),
      findWithPagination: jest.fn(),
    };

    bookingRepository = {
      findById: jest.fn(),
      findOneAndUpdate: jest.fn().mockResolvedValue({ _id: 'booking_456' }),
    };

    redisService = {
      delByPattern: jest.fn().mockResolvedValue(true),
    };

    notificationService = {
      createNotification: jest.fn().mockResolvedValue({}),
    };
    userModel = { find: jest.fn().mockResolvedValue([{ _id: 'admin_1' }]) };
    process.env.VNP_TMN_CODE = 'TMN';
    process.env.VNP_HASH_SECRET = 'SECRET';
    process.env.VNP_URL = 'https://vnpay.test/pay';
    process.env.VNP_RETURN_URL = 'https://api.test/return';

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        PaymentMapper,
        { provide: PaymentRepository, useValue: paymentRepository },
        {
          provide: LawyerPaymentRepository,
          useValue: lawyerPaymentRepository,
        },
        { provide: BookingRepository, useValue: bookingRepository },
        { provide: RedisService, useValue: redisService },
        { provide: NotificationService, useValue: notificationService },
        { provide: getModelToken(UserModelName), useValue: userModel },
        {
          provide: getQueueToken(PAYMENT_QUEUE),
          useValue: { add: jest.fn().mockResolvedValue({}) },
        },
      ],
    }).compile();

    service = module.get<PaymentService>(PaymentService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should process successful payment and update booking status to paid', async () => {
    const mockPayment = {
      _id: 'payment_123',
      transaction_no: 'TXN_12345',
      amount: 500000,
      booking_id: 'booking_456',
      lawyer_id: 'lawyer_789',
      status: 'success',
    };

    paymentRepository.findOneAndUpdate.mockResolvedValueOnce(mockPayment);
    lawyerPaymentRepository.findByPaymentId.mockResolvedValueOnce(null);
    lawyerPaymentRepository.create.mockResolvedValueOnce({
      _id: 'lp_123',
      amount: 450000,
      commission: 50000,
      status: 'success',
    });

    const result = await service.processSuccessfulPayment('TXN_12345', '00');

    expect(result).toBeDefined();
    expect(bookingRepository.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'booking_456', status: 'accept' },
      {
        status: 'paid',
        income: 500000,
        amount: 500000,
      },
    );
    expect(lawyerPaymentRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        lawyer_id: 'lawyer_789',
        amount: 450000, // 90%
        commission: 50000, // 10%
      }),
    );
  });

  it('should get lawyer revenue summary from aggregation', async () => {
    const result = await service.getLawyerIncomeSummary('lawyer_789');

    expect(result.data.totalTransactions).toBe(5);
    expect(result.data.totalNetIncome).toBe(900000);
    expect(result.data.totalPlatformCommission).toBe(100000);
    expect(result.data.commissionRate).toBe('10%');
  });

  describe('VNPay', () => {
    const booking = {
      _id: 'booking_456',
      client_id: 'client_1',
      lawyer_id: 'lawyer_789',
      status: 'accept',
      amount: 500000,
    };
    const pendingPayment = {
      transaction_no: 'TXN',
      amount: 500000,
      status: 'pending',
      booking_id: 'booking_456',
    };

    /** What VNPay would send back, signed with our own code. */
    const reply = (fields: Record<string, string> = {}) => {
      const query: Record<string, string> = {
        vnp_TxnRef: 'TXN',
        vnp_Amount: '50000000',
        vnp_ResponseCode: '00',
        vnp_TransactionStatus: '00',
        ...fields,
      };
      const helper = service as any;
      query.vnp_SecureHash = helper.sign(helper.toSignedText(query), 'SECRET');
      return query;
    };

    it('should take the price from the booking and sign the exact URL', async () => {
      bookingRepository.findById.mockResolvedValueOnce(booking);

      const { paymentUrl } = await service.createPaymentUrl(
        { bookingId: 'booking_456', orderInfo: 'Thanh toán lịch #12' },
        'client_1',
      );
      const query = Object.fromEntries(new URL(paymentUrl).searchParams);
      expect(query.vnp_Amount).toBe('50000000');
      expect(query.vnp_OrderInfo).toBe('Thanh toan lich 12');
      expect(service.verifyVnpayReturn(query)).toBe(true);
    });

    it('should only let the client pay, and only an accepted booking', async () => {
      bookingRepository.findById.mockResolvedValueOnce(booking);
      await expect(
        service.createPaymentUrl({ bookingId: 'booking_456' }, 'someone'),
      ).rejects.toThrow(ForbiddenException);

      bookingRepository.findById.mockResolvedValueOnce({
        ...booking,
        status: 'paid',
      });
      await expect(
        service.createPaymentUrl({ bookingId: 'booking_456' }, 'client_1'),
      ).rejects.toThrow(ConflictException);
    });

    it('should ignore a reply with a bad signature', async () => {
      const { code } = await service.handleGatewayResult({
        ...reply(),
        vnp_Amount: '1',
      });
      expect(code).toBe(GatewayReply.BAD_SIGNATURE);
      expect(paymentRepository.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should refuse an unknown order and a wrong amount', async () => {
      paymentRepository.findByTransactionNo.mockResolvedValueOnce(null);
      expect((await service.handleGatewayResult(reply())).code).toBe(
        GatewayReply.ORDER_NOT_FOUND,
      );

      paymentRepository.findByTransactionNo.mockResolvedValueOnce(
        pendingPayment,
      );
      const { code } = await service.handleGatewayResult(
        reply({ vnp_Amount: '100' }),
      );
      expect(code).toBe(GatewayReply.WRONG_AMOUNT);
      expect(paymentRepository.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should settle a payment only once', async () => {
      paymentRepository.findByTransactionNo.mockResolvedValue(pendingPayment);
      paymentRepository.findOneAndUpdate.mockResolvedValueOnce(null);

      const { code } = await service.handleGatewayResult(reply());
      expect(code).toBe(GatewayReply.ALREADY_CONFIRMED);
      expect(lawyerPaymentRepository.create).not.toHaveBeenCalled();
    });

    it('should ask admins for a refund when the booking is gone', async () => {
      paymentRepository.findOneAndUpdate.mockResolvedValueOnce(pendingPayment);
      bookingRepository.findOneAndUpdate.mockResolvedValueOnce(null);

      await service.processSuccessfulPayment('TXN');
      expect(lawyerPaymentRepository.create).not.toHaveBeenCalled();
      expect(notificationService.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ recipient_id: 'admin_1' }),
      );
    });
  });
});
