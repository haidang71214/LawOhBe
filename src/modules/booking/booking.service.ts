import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { USER_ROLE } from 'libs/constant';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { Booking } from 'libs/schemas';
import { clientUrl } from 'libs/utils/client-url.util';
import { BOOKING_QUEUE, BookingJob, BookingJobName } from './booking.queue';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CreateBookingDto,
  ResponseDto,
  BookingItemResponseDto,
  BookingListResponseDataDto,
} from './dto';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';
import { getDeletedFilter } from 'libs/utils/pagination.util';
import {
  CustomPrice,
  CustomPriceModelName,
  User,
  UserModelName,
} from 'libs/schemas';
import { Model } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import { EmailService } from 'src/shared/email/email.service';
import { RedisService, REDIS_KEYS } from 'src/shared/redis';
import { BookingRepository } from './repository/booking.repository';
import { BookingMapper } from './mapper/booking.mapper';
import { NotificationService } from '../notification/notification.service';

/** Delayed jobs may fire a moment before the clock says so. */
const CLOCK_TOLERANCE_MS = 5000;

@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);

  constructor(
    private readonly bookingRepository: BookingRepository,
    private readonly bookingMapper: BookingMapper,
    private readonly mailService: EmailService,
    private readonly redisService: RedisService,
    private readonly notificationService: NotificationService,
    @InjectModel(UserModelName) private UserModel: Model<User>,
    @InjectModel(CustomPriceModelName)
    private CustomPriceModel: Model<CustomPrice>,
    @InjectQueue(BOOKING_QUEUE)
    private readonly bookingQueue: Queue<BookingJob>,
  ) {}

  async create(
    createBookingDto: CreateBookingDto,
    userId: string,
  ): Promise<ResponseDto<BookingItemResponseDto>> {
    const { lawyer_id, booking_end, booking_start, typeBooking, note } =
      createBookingDto;

    const startDate = new Date(booking_start);
    const endDate = new Date(booking_end);
    if (endDate <= startDate) {
      throw new BadRequestException('End time must be after start time.');
    }
    if (startDate <= new Date()) {
      throw new BadRequestException('Start time must be in the future.');
    }
    if (String(lawyer_id) === String(userId)) {
      throw new BadRequestException('You cannot book yourself.');
    }

    const lawyer = await this.UserModel.findById(lawyer_id);
    if (!lawyer || lawyer.role !== 'lawyer') {
      throw new NotFoundException('Lawyer not found.');
    }

    const customPrice = await this.CustomPriceModel.findOne({
      lawyer_id,
      type: typeBooking,
    });
    if (!customPrice) {
      throw new NotFoundException(
        'Price not found for this consultation type.',
      );
    }
    const hours = Math.max(
      1,
      Math.ceil((endDate.getTime() - startDate.getTime()) / (1000 * 3600)),
    );
    const totalAmount = customPrice.price * hours;

    // Redis Distributed Lock chống Double-Booking
    const lockKey = REDIS_KEYS.BOOKING_LOCK(lawyer_id);
    if (!(await this.waitForLock(lockKey))) {
      throw new ConflictException(
        'This lawyer is currently being booked by another user. Please try again in a few seconds.',
      );
    }

    try {
      const existingBooking =
        await this.bookingRepository.findConflictingBooking(
          lawyer_id,
          startDate,
          endDate,
        );

      if (existingBooking) {
        throw new ConflictException(
          'The lawyer is already booked for this time slot.',
        );
      }

      const booking = await this.bookingRepository.create({
        client_id: userId,
        lawyer_id,
        booking_start: startDate,
        booking_end: endDate,
        typeBooking,
        note,
        status: 'pending',
        income: totalAmount,
        amount: totalAmount,
      });

      await this.scheduleJobs(booking);
      await this.clearBookingCache();

      // Gửi thông báo cho Luật sư
      try {
        const clientUser = await this.UserModel.findById(userId);
        await this.notificationService.createNotification({
          recipient_id: lawyer_id,
          sender_id: userId,
          title: 'Yêu cầu đặt lịch mới',
          content: `Khách hàng ${clientUser?.name || ''} vừa đặt lịch tư vấn (${typeBooking}).`,
          type: 'BOOKING',
          metadata: {
            reference_id: booking._id.toString(),
            typeBooking,
          },
        });
      } catch (notiError) {
        this.logger.error(`New booking notification failed: ${notiError}`);
      }

      return ResponseDto.success(
        this.bookingMapper.toResponseDto(booking),
        'Booking created successfully',
        HttpStatus.OK,
      );
    } finally {
      await this.redisService.releaseLock(lockKey);
    }
  }

  /** The lock is held for a few milliseconds, so waiting beats failing. */
  private async waitForLock(key: string): Promise<boolean> {
    for (let attempt = 0; attempt < 10; attempt++) {
      if (await this.redisService.acquireLock(key, 10)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  private async clearBookingCache(): Promise<void> {
    await this.redisService.delByPattern('cache:bookings:*');
    // User details embed their bookings
    await this.redisService.delByPattern('cache:users:detail:*');
  }

  private async scheduleJobs(booking: Booking): Promise<void> {
    const bookingId = booking._id.toString();
    const add = (name: BookingJobName, at: Date) =>
      this.bookingQueue.add(
        name,
        { bookingId },
        {
          jobId: `${name}-${bookingId}`,
          delay: Math.max(0, new Date(at).getTime() - Date.now()),
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      );
    try {
      await add(BookingJobName.EXPIRE, booking.booking_start);
      await add(BookingJobName.COMPLETE, booking.booking_end);
    } catch (error: any) {
      // The nightly sweep picks up whatever is missed here
      this.logger.error(`Could not schedule booking jobs: ${error.message}`);
    }
  }

  /** Tell someone about a booking; never fail the request because of it. */
  private async notify(payload: {
    recipient_id: string;
    sender_id?: string;
    title: string;
    content: string;
    bookingId: string;
  }): Promise<void> {
    const { bookingId, ...rest } = payload;
    try {
      await this.notificationService.createNotification({
        ...rest,
        type: 'BOOKING',
        metadata: { reference_id: bookingId },
      });
    } catch (error: any) {
      this.logger.error(`Could not notify about booking: ${error.message}`);
    }
  }

  private async sendMail(
    to: string | undefined,
    subject: string,
    text: string,
  ): Promise<void> {
    if (!to) return;
    try {
      await this.mailService.sendMail(to, subject, text);
    } catch (error: any) {
      this.logger.error(`Could not queue booking email: ${error.message}`);
    }
  }

  async findAll(
    lawyerId: string,
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<BookingListResponseDataDto>> {
    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter: any = {
      lawyer_id: lawyerId,
      ...getDeletedFilter(queryDto?.status_deleted),
    };

    const { data: bookings, total } =
      await this.bookingRepository.findWithPagination(
        filter,
        page,
        limit,
        { createdAt: -1 },
        { path: 'client_id', select: 'name email phone avartar_url' },
      );

    return ResponseDto.success(
      this.bookingMapper.toListResponseDto(bookings, total, page, limit),
      'Bookings retrieved successfully',
      HttpStatus.OK,
    );
  }

  async findOne(
    id: string,
    viewer: Pick<AuthorizedMetadata, 'userId' | 'role'>,
  ): Promise<ResponseDto<BookingItemResponseDto>> {
    const booking = await this.bookingRepository.findById(id, [
      { path: 'client_id', select: 'name email phone avartar_url' },
      { path: 'lawyer_id', select: 'name email phone avartar_url' },
    ]);

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    const isParticipant = [booking.client_id, booking.lawyer_id].some(
      (person: any) => (person?._id ?? person)?.toString() === viewer.userId,
    );
    if (!isParticipant && viewer.role !== USER_ROLE.ADMIN) {
      throw new ForbiddenException('This is not your booking');
    }

    return ResponseDto.success(
      this.bookingMapper.toResponseDto(booking),
      'Booking details retrieved successfully',
      HttpStatus.OK,
    );
  }

  /**
   * Move a booking to a new status, only from the statuses that allow it.
   * One atomic update, so two requests cannot both win.
   */
  private async transition(
    lawyerId: string,
    bookingId: string,
    from: string[],
    to: string,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOneAndUpdate(
      { _id: bookingId, lawyer_id: lawyerId, status: { $in: from } },
      { status: to },
      { new: true },
    );
    if (!booking) {
      const current = await this.bookingRepository.findOne({
        _id: bookingId,
        lawyer_id: lawyerId,
      });
      if (!current) {
        throw new NotFoundException('Booking not found');
      }
      throw new ConflictException(
        `Booking is '${current.status}' and can no longer be changed to '${to}'.`,
      );
    }
    await this.clearBookingCache();
    return booking;
  }

  async acceptBooking(
    lawyerId: string,
    bookingId: string,
  ): Promise<ResponseDto<BookingItemResponseDto>> {
    const booking = await this.transition(
      lawyerId,
      bookingId,
      ['pending'],
      'accept',
    );
    const [client, lawyer] = await Promise.all([
      this.UserModel.findById(booking.client_id),
      this.UserModel.findById(booking.lawyer_id),
    ]);

    await this.sendMail(
      client?.email,
      `Lawyer ${lawyer?.name} has accepted your booking`,
      `Please pay before the consultation starts and prepare relevant documents: ${clientUrl('/bookingList')}`,
    );
    await this.notify({
      recipient_id: booking.client_id.toString(),
      sender_id: lawyerId,
      title: 'Lịch hẹn đã được chấp nhận',
      content: `Luật sư ${lawyer?.name || ''} đã đồng ý lịch hẹn tư vấn của bạn. Vui lòng thanh toán trước giờ hẹn.`,
      bookingId,
    });

    return ResponseDto.success(
      this.bookingMapper.toResponseDto(booking),
      'Booking accepted successfully',
      HttpStatus.OK,
    );
  }

  async rejectBooking(
    lawyerId: string,
    bookingId: string,
  ): Promise<ResponseDto<null>> {
    const booking = await this.transition(
      lawyerId,
      bookingId,
      ['pending', 'accept'],
      'reject',
    );
    const [client, lawyer] = await Promise.all([
      this.UserModel.findById(booking.client_id),
      this.UserModel.findById(booking.lawyer_id),
    ]);

    await this.sendMail(
      client?.email,
      `Lawyer ${lawyer?.name} has declined your booking`,
      `Please search for another suitable lawyer: ${clientUrl('/lawyers')}`,
    );
    await this.notify({
      recipient_id: booking.client_id.toString(),
      sender_id: lawyerId,
      title: 'Lịch hẹn bị từ chối',
      content: `Luật sư ${lawyer?.name || ''} đã từ chối lịch hẹn tư vấn của bạn.`,
      bookingId,
    });

    return ResponseDto.success(
      null,
      'Booking rejected successfully',
      HttpStatus.OK,
    );
  }

  async cancelBooking(userId: string, id: string): Promise<ResponseDto<null>> {
    const checkStatus = await this.bookingRepository.findOne({
      client_id: userId,
      _id: id,
    });

    if (!checkStatus) {
      throw new NotFoundException('Booking not found');
    }

    if (checkStatus.status !== 'pending') {
      throw new ConflictException(
        `Booking cannot be cancelled directly because it is in '${checkStatus.status}' status. Please contact admin for support.`,
      );
    }

    const cancelled = await this.bookingRepository.findOneAndUpdate(
      { client_id: userId, _id: id, status: 'pending' },
      { status: 'cancelled', isDeleted: true, deletedAt: new Date() },
      { new: true },
    );
    if (!cancelled) {
      throw new ConflictException(
        'The lawyer has just answered this booking. Please reload the page.',
      );
    }

    await this.clearBookingCache();

    // Gửi thông báo cho Luật sư rằng khách hàng đã hủy lịch
    try {
      const clientData = await this.UserModel.findById(userId);
      if (checkStatus.lawyer_id) {
        await this.notificationService.createNotification({
          recipient_id: checkStatus.lawyer_id.toString(),
          sender_id: userId,
          title: 'Khách hàng đã hủy lịch hẹn',
          content: `Khách hàng ${clientData?.name || ''} đã hủy yêu cầu tư vấn.`,
          type: 'BOOKING',
          metadata: {
            reference_id: id,
          },
        });
      }
    } catch (notiError) {
      this.logger.error(`Cancel booking notification failed: ${notiError}`);
    }

    return ResponseDto.success(
      null,
      'Booking cancelled successfully',
      HttpStatus.OK,
    );
  }

  async autoClearBooking(): Promise<ResponseDto<null>> {
    await this.bookingRepository.updateMany(
      { status: 'reject' },
      { isDeleted: true, deletedAt: new Date() },
    );
    await this.redisService.delByPattern(`cache:bookings:*`);
    return ResponseDto.success(
      null,
      'Rejected bookings cleaned successfully',
      HttpStatus.OK,
    );
  }

  /** Nobody accepted or paid before the start time: free the slot. */
  async expireBooking(bookingId: string): Promise<void> {
    const booking = await this.bookingRepository.findOneAndUpdate(
      {
        _id: bookingId,
        status: { $in: ['pending', 'accept'] },
        booking_start: { $lte: new Date(Date.now() + CLOCK_TOLERANCE_MS) },
      },
      { status: 'cancelled' },
      { new: true },
    );
    if (!booking) return;

    await this.clearBookingCache();
    const title = 'Lịch hẹn đã hết hạn';
    const content =
      'Lịch hẹn tư vấn đã tự động hủy vì chưa được xác nhận hoặc thanh toán trước giờ hẹn.';
    for (const person of [booking.client_id, booking.lawyer_id]) {
      await this.notify({
        recipient_id: person.toString(),
        title,
        content,
        bookingId,
      });
    }
  }

  /** A paid consultation is over: close it and ask the client for a review. */
  async completeBooking(bookingId: string): Promise<void> {
    const booking = await this.bookingRepository.findOneAndUpdate(
      {
        _id: bookingId,
        status: 'paid',
        booking_end: { $lte: new Date(Date.now() + CLOCK_TOLERANCE_MS) },
      },
      { status: 'done' },
      { new: true },
    );
    if (!booking) return;

    await this.clearBookingCache();
    const [client, lawyer] = await Promise.all([
      this.UserModel.findById(booking.client_id),
      this.UserModel.findById(booking.lawyer_id),
    ]);
    await this.sendMail(
      client?.email,
      `Please rate your consultation with lawyer ${lawyer?.name}`,
      `Thank you for using LawOh services. Leave a review here: ${clientUrl('/bookingList')}`,
    );
    await this.notify({
      recipient_id: booking.client_id.toString(),
      title: 'Buổi tư vấn đã hoàn tất',
      content: `Hãy đánh giá buổi tư vấn với luật sư ${lawyer?.name || ''}.`,
      bookingId,
    });
  }

  /** Safety net for jobs lost with Redis, and for bookings made before them. */
  async sweepOverdueBookings(): Promise<void> {
    const now = new Date();
    await this.bookingRepository.updateMany(
      { status: { $in: ['pending', 'accept'] }, booking_start: { $lte: now } },
      { status: 'cancelled' },
    );
    const finished = await this.bookingRepository.find({
      status: 'paid',
      booking_end: { $lte: now },
    });
    for (const booking of finished) {
      await this.completeBooking(booking._id.toString());
    }
    await this.clearBookingCache();
  }
}
