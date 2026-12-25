import {
  BadRequestException,
  Controller,
  Post,
  Body,
  Get,
  Param,
  Query,
  Logger,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ChatService } from './message.service';
import { MessageGateway } from './message.gateway';
import {
  CreateConversationDto,
  CreateMessageDto,
  ResponseDto,
  ConversationItemResponseDto,
  MessageItemResponseDto,
} from './dto';
import { AuthorizerDecorator, UserData } from 'libs/decorators';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { ApiTags } from '@nestjs/swagger';
import { MessNotificationService } from '../mess-notification/mess-notification.service';
import { ConversationRepository } from './repository/conversation.repository';
import { Types } from 'mongoose';

@ApiTags('chat')
@Controller('chat')
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(
    private readonly chatService: ChatService,
    private readonly messageGateway: MessageGateway,
    @Inject(forwardRef(() => MessNotificationService))
    private readonly messNotificationService: MessNotificationService,
    private readonly conversationRepository: ConversationRepository,
  ) {}
  // tạo phòng chat mới. có id của mình và người kia
  @Post('/conversations')
  @AuthorizerDecorator({ secured: true })
  async createConversation(
    @Body() createConversationDto: CreateConversationDto,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<ConversationItemResponseDto>> {
    const participants = Array.from(
      new Set([...createConversationDto.participants, user.userId]),
    );
    return this.chatService.createConversation(participants);
  }

  @Get('/conversations/:userId')
  @AuthorizerDecorator({ secured: true })
  async getUserConversations(
    @Param('userId') userId: string,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<ConversationItemResponseDto[]>> {
    // If not admin, user can only get their own conversations
    const targetUserId = user.role === 'admin' ? userId : user.userId;
    return this.chatService.getConversationsForUser(targetUserId);
  }

  @Post('/messages')
  @AuthorizerDecorator({ secured: true })
  async sendMessage(
    @Body() body: CreateMessageDto,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<MessageItemResponseDto>> {
    const { content } = body;
    let conversationId = body.conversationId;
    if (!conversationId) {
      const participants = Array.from(
        new Set([...(body.participants || []), user.userId]),
      );
      if (participants.length < 2) {
        throw new BadRequestException(
          'conversationId or participants is required',
        );
      }
      const created = await this.chatService.createConversation(participants);
      conversationId = created.data!._id.toString();
    }

    const result = await this.chatService.addMessage(
      conversationId,
      user.userId, // ngừi gửi
      content,
    );

    // Emit live message to room and broadcast incoming notification
    try {
      if (this.messageGateway && this.messageGateway.server) {
        this.messageGateway.server
          .to(conversationId)
          .emit('newMessage', result);
        const informationConversation =
          await this.conversationRepository.findById(conversationId);

        const recipientId = informationConversation?.participants
          ?.map((p: any) => p.toString())
          ?.find((p: string) => p !== user.userId.toString());

        if (recipientId) {
          await this.messNotificationService.createOrUpdateMessageNotification({
            recipient_id: recipientId,
            sender_id: user.userId,
            conversation_id: conversationId,
            last_message_id: (result as any)?.data?._id,
            content,
          });
        }
      }
    } catch (err: any) {
      this.logger.error(
        `Socket emit error in ChatController: ${err?.message || err}`,
      );
    }

    return result;
  }

  @Get('/messages/:conversationId')
  @AuthorizerDecorator({ secured: true })
  async getMessages(
    @Param('conversationId') conversationId: string,
    @UserData() user: AuthorizedMetadata,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<ResponseDto<MessageItemResponseDto[]>> {
    return this.chatService.getMessages(
      conversationId,
      user.userId,
      page,
      limit,
    );
  }

  @Get('/conversations/check/:lawyerId')
  @AuthorizerDecorator({ secured: true })
  async checkConversation(
    @Param('lawyerId') lawyerId: string,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<ConversationItemResponseDto>> {
    return this.chatService.checkConversationExists(user.userId, lawyerId);
  }
}
