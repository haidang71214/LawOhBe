import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Types } from 'mongoose';
import { Server, Socket } from 'socket.io';
import { BookingRepository } from '../booking/repository/booking.repository';

/** The room opens a little early so both sides can test camera and sound. */
const EARLY_ENTRY_MS = 15 * 60 * 1000;

const roomOf = (bookingId: string) => `video:${bookingId}`;

type JoinReply =
  | { ok: true; peers: string[] }
  | { ok: false; message: string; opensAt?: Date };

/**
 * Signalling for the 1-1 consultation room of a booking. Media goes directly
 * between the browsers through PeerJS; here they only exchange peer ids.
 * Relies on MessageGateway having put the verified user id on the socket.
 */
@WebSocketGateway({
  cors: { origin: true, credentials: true },
  transports: ['polling', 'websocket'],
})
export class VideoCallGateway implements OnGatewayDisconnect {
  private readonly logger = new Logger(VideoCallGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(private readonly bookingRepository: BookingRepository) {}

  @SubscribeMessage('joinVideoRoom')
  async join(
    @MessageBody() data: { bookingId?: string; peerId?: string },
    @ConnectedSocket() socket: Socket,
  ): Promise<JoinReply> {
    const { bookingId, peerId } = data || {};
    const userId = socket.data?.userId;
    if (!userId) {
      return { ok: false, message: 'Vui lòng đăng nhập lại' };
    }
    if (!bookingId || !peerId || !Types.ObjectId.isValid(bookingId)) {
      return { ok: false, message: 'Phòng tư vấn không hợp lệ' };
    }

    const booking = await this.bookingRepository.findById(bookingId);
    const isParticipant = [booking?.client_id, booking?.lawyer_id].some(
      (person) => person?.toString() === userId,
    );
    if (!booking || !isParticipant) {
      return { ok: false, message: 'Bạn không thuộc lịch hẹn này' };
    }
    if (booking.status !== 'paid') {
      return {
        ok: false,
        message: 'Phòng chỉ mở cho lịch hẹn đã thanh toán và chưa kết thúc',
      };
    }
    const opensAt = new Date(booking.booking_start.getTime() - EARLY_ENTRY_MS);
    if (Date.now() < opensAt.getTime()) {
      return { ok: false, message: 'Chưa đến giờ hẹn', opensAt };
    }

    const room = roomOf(bookingId);
    const others = await this.server.in(room).fetchSockets();
    const peers = others
      .filter((other) => other.id !== socket.id)
      .map((other) => other.data.videoPeerId as string)
      .filter(Boolean);

    socket.data.videoRoom = room;
    socket.data.videoPeerId = peerId;
    await socket.join(room);
    this.logger.debug(`User ${userId} joined ${room}`);

    // The newcomer calls everyone already in the room
    return { ok: true, peers };
  }

  @SubscribeMessage('leaveVideoRoom')
  async leave(@ConnectedSocket() socket: Socket) {
    const { videoRoom, videoPeerId } = socket.data || {};
    if (!videoRoom) return;
    socket.to(videoRoom).emit('videoPeerLeft', videoPeerId);
    delete socket.data.videoRoom;
    delete socket.data.videoPeerId;
    await socket.leave(videoRoom);
  }

  handleDisconnect(socket: Socket) {
    const { videoRoom, videoPeerId } = socket.data || {};
    if (videoRoom) {
      this.server.to(videoRoom).emit('videoPeerLeft', videoPeerId);
    }
  }
}
