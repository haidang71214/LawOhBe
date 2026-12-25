import { BullModule } from '@nestjs/bullmq';
import { NotificationModule } from '../notification/notification.module';
import { PaymentProcessor } from './payment.processor';
import { PAYMENT_QUEUE } from './payment.queue';
import { Module } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { PaymentController } from './payment.controller';
import { MongooseModule } from '@nestjs/mongoose';
import {
  BookingDestination,
  LawyerPaymentDestination,
  PaymentDestination,
  UserDestination,
} from 'libs/schemas';
import { PaymentRepository } from './repository/payment.repository';
import { LawyerPaymentRepository } from './repository/lawyer-payment.repository';
import { PaymentMapper } from './mapper/payment.mapper';
import { BookingModule } from '../booking/booking.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      UserDestination,
      PaymentDestination,
      LawyerPaymentDestination,
      BookingDestination,
    ]),
    BookingModule,
    NotificationModule,
    BullModule.registerQueue({ name: PAYMENT_QUEUE }),
  ],
  controllers: [PaymentController],
  providers: [
    PaymentService,
    PaymentProcessor,
    PaymentRepository,
    LawyerPaymentRepository,
    PaymentMapper,
  ],
  exports: [
    PaymentService,
    PaymentRepository,
    LawyerPaymentRepository,
    PaymentMapper,
  ],
})
export class PaymentModule {}
