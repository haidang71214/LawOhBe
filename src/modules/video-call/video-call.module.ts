import { Module } from '@nestjs/common';
import { BookingModule } from '../booking/booking.module';
import { VideoCallGateway } from './video-call.gateway';

@Module({
  imports: [BookingModule],
  providers: [VideoCallGateway],
})
export class VideoCallModule {}
