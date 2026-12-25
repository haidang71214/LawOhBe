import { Inject, Logger, forwardRef } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Types } from 'mongoose';
import { Server, Socket } from 'socket.io';
import { KeyService } from 'src/shared/key/key.service';
import { ConversationRepository } from './repository/conversation.repository';

interface TypingPayload {
  conversationId?: string;
  /** Misspelled by older clients */
  conversastionId?: string;
}

@WebSocketGateway({
  cors: {
    origin: true,
    credentials: true,
  },
  transports: ['polling', 'websocket'],
})
export class MessageGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(MessageGateway.name);

  // Lưu trữ số lượng tab/socket đang hoạt động của mỗi user: Map<userId, tab_count>
  private readonly userSocketsCount = new Map<string, number>();

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly keyService: KeyService,
    @Inject(forwardRef(() => ConversationRepository))
    private readonly conversationRepository: ConversationRepository,
  ) {}

  handleConnection(socket: Socket) {
    this.authenticate(socket, socket.handshake.auth?.token);
  }

  handleDisconnect(socket: Socket) {
    this.removeOnlineUser(socket);
  }

  /**
   * Who is on the other end comes from the signed token only. A user id sent by
   * the client proves nothing: anyone could read someone else's messages.
   */
  private authenticate(socket: Socket, token: unknown): boolean {
    if (typeof token !== 'string' || !token) return false;
    try {
      const decoded = this.jwtService.verify(token.replace(/^Bearer\s+/i, ''), {
        secret: this.keyService.getPublicKey(),
        algorithms: ['RS256'],
      });
      const userId = decoded?.data?.userId;
      if (!userId) return false;
      this.addOnlineUser(String(userId), socket);
      return true;
    } catch (error: any) {
      this.logger.debug(`Socket ${socket.id} rejected: ${error.message}`);
      return false;
    }
  }

  // Dành cho client đăng nhập sau khi đã mở kết nối
  @SubscribeMessage('userLogin')
  handleUserLogin(
    @MessageBody() data: { token?: string } | string,
    @ConnectedSocket() socket: Socket,
  ) {
    if (socket.data?.userId) return;
    this.authenticate(socket, typeof data === 'object' ? data?.token : null);
  }

  @SubscribeMessage('joinRoom')
  async handleJoinRoom(
    @MessageBody() conversationId: string,
    @ConnectedSocket() socket: Socket,
  ) {
    const userId = socket.data?.userId;
    if (!userId || !Types.ObjectId.isValid(conversationId)) return;

    const conversation =
      await this.conversationRepository.findById(conversationId);
    const isParticipant = conversation?.participants?.some(
      (participant) => participant.toString() === userId,
    );
    if (isParticipant) {
      await socket.join(conversationId);
    }
  }

  @SubscribeMessage('leaveRoom')
  async handleLeaveRoom(
    @MessageBody() conversationId: string,
    @ConnectedSocket() socket: Socket,
  ) {
    // The personal room must survive, it carries notifications
    if (conversationId && conversationId !== socket.data?.userId) {
      await socket.leave(conversationId);
    }
  }

  // Kiểm tra 1 user cụ thể có đang online hay không
  @SubscribeMessage('checkUserOnline')
  handleCheckUserOnline(
    @MessageBody() targetUserId: string,
    @ConnectedSocket() socket: Socket,
  ) {
    if (!socket.data?.userId) return;
    const isOnline = this.userSocketsCount.has(targetUserId);
    socket.emit('userOnlineStatus', { userId: targetUserId, isOnline });
  }

  // Lấy danh sách toàn bộ ID đang online
  @SubscribeMessage('getOnlineUsers')
  handleGetOnlineUsers(@ConnectedSocket() socket: Socket) {
    if (!socket.data?.userId) return;
    socket.emit('onlineUsersList', Array.from(this.userSocketsCount.keys()));
  }

  @SubscribeMessage('typing')
  handleUserTyping(
    @MessageBody() data: TypingPayload,
    @ConnectedSocket() socket: Socket,
  ) {
    this.relayTyping('userTyping', data, socket);
  }

  @SubscribeMessage('stopTyping')
  handleUserStopTyping(
    @MessageBody() data: TypingPayload,
    @ConnectedSocket() socket: Socket,
  ) {
    this.relayTyping('userStopTyping', data, socket);
  }

  private relayTyping(event: string, data: TypingPayload, socket: Socket) {
    const roomId = data?.conversationId || data?.conversastionId;
    if (roomId && socket.rooms.has(roomId)) {
      socket.to(roomId).emit(event, socket.data.userId);
    }
  }

  // --- Helper Methods xử lý Online / Offline ---

  private addOnlineUser(userId: string, socket: Socket) {
    // Tránh tăng count nhiều lần trên cùng 1 socket
    if (socket.data?.userId === userId) return;

    void socket.join(userId);
    socket.data.userId = userId;
    const currentCount = this.userSocketsCount.get(userId) || 0;
    this.userSocketsCount.set(userId, currentCount + 1);

    // Nếu vừa mở tab đầu tiên -> Phát sự kiện Online cho tất cả người khác
    if (currentCount === 0) {
      socket.broadcast.emit('userOnline', userId);
    }
  }

  private removeOnlineUser(socket: Socket) {
    const userId = socket.data?.userId;
    if (!userId) return;

    const currentCount = (this.userSocketsCount.get(userId) || 1) - 1;
    if (currentCount <= 0) {
      this.userSocketsCount.delete(userId);
      // Bắn sự kiện Offline cho tất cả client
      this.server.emit('userOffline', userId);
    } else {
      this.userSocketsCount.set(userId, currentCount);
    }
  }
}
