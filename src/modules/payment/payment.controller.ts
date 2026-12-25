import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Res,
  HttpStatus,
  Ip,
  Logger,
  Param,
} from '@nestjs/common';
import { clientUrl } from 'libs/utils/client-url.util';
import { GatewayReply, PaymentService } from './payment.service';
import {
  CreatePaymentDto,
  ResponseDto,
  PaymentItemResponseDto,
  PaymentListResponseDataDto,
} from './dto';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';
import { Response } from 'express';
import { AuthorizerDecorator, RoleDecorator, UserData } from 'libs/decorators';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { USER_ROLE } from 'libs/constant';
import { ApiTags } from '@nestjs/swagger';

const IPN_MESSAGES: Record<GatewayReply, string> = {
  [GatewayReply.OK]: 'Confirm Success',
  [GatewayReply.ORDER_NOT_FOUND]: 'Order not found',
  [GatewayReply.ALREADY_CONFIRMED]: 'Order already confirmed',
  [GatewayReply.WRONG_AMOUNT]: 'Invalid amount',
  [GatewayReply.BAD_SIGNATURE]: 'Invalid signature',
  [GatewayReply.UNKNOWN_ERROR]: 'Unknown error',
};

@ApiTags('payment')
@Controller('payment')
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);

  constructor(private readonly paymentService: PaymentService) {}

  @Post('/create-url')
  @AuthorizerDecorator({ secured: true })
  async createPaymentUrl(
    @Body() createPaymentDto: CreatePaymentDto,
    @UserData() user: AuthorizedMetadata,
    @Ip() ip: string,
  ): Promise<ResponseDto<{ paymentUrl: string; txnRef: string }>> {
    return ResponseDto.success(
      await this.paymentService.createPaymentUrl(
        createPaymentDto,
        user.userId,
        ip,
      ),
      'Payment URL created successfully',
      HttpStatus.OK,
    );
  }

  /** Where VNPay sends the browser back to. */
  @Get('/vnpay-return')
  async handleVnpayReturn(@Query() query: any, @Res() res: Response) {
    const params = new URLSearchParams({ status: 'error' });
    try {
      const { payment } = await this.paymentService.handleGatewayResult(query);
      if (payment) {
        // Report what is stored: the IPN may have settled it already
        params.set(
          'status',
          payment.status === 'success' ? 'success' : 'failed',
        );
        params.set('code', String(query['vnp_ResponseCode'] || '99'));
        params.set('txnRef', payment.transaction_no);
      } else {
        params.set('message', 'Giao dịch không hợp lệ');
      }
    } catch (error: any) {
      this.logger.error(`VNPay return failed: ${error.message}`);
      params.set('message', 'Không xử lý được kết quả thanh toán');
    }
    return res.redirect(clientUrl(`/paymentResult?${params.toString()}`));
  }

  /**
   * Server-to-server confirmation. VNPay reads RspCode at the top level, so
   * the usual response envelope must not wrap it.
   */
  @Get('/vnpay-ipn')
  async handleVnpayIpn(@Query() query: any, @Res() res: Response) {
    let code = GatewayReply.UNKNOWN_ERROR;
    try {
      ({ code } = await this.paymentService.handleGatewayResult(query));
    } catch (error: any) {
      this.logger.error(`VNPay IPN failed: ${error.message}`);
    }
    return res
      .status(HttpStatus.OK)
      .json({ RspCode: code, Message: IPN_MESSAGES[code] });
  }

  @Get('/status/:txnRef')
  async getPaymentStatus(
    @Param('txnRef') txnRef: string,
  ): Promise<ResponseDto<any>> {
    return this.paymentService.getPaymentStatus(txnRef);
  }

  @Get('/admin')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async getAdminPayments(
    @UserData() user: AuthorizedMetadata,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<PaymentListResponseDataDto>> {
    return this.paymentService.getPaymentForAdmin(user.userId, queryDto);
  }

  @Get('/my-payments')
  @AuthorizerDecorator({ secured: true })
  async getUserPayments(
    @UserData() user: AuthorizedMetadata,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<PaymentListResponseDataDto>> {
    return this.paymentService.getUserPayment(user.userId, queryDto);
  }

  @Get('/lawyer-payments')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  async getLawyerPayments(
    @UserData() user: AuthorizedMetadata,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<any>> {
    return this.paymentService.getLawyerPayments(user.userId, queryDto);
  }

  @Get('/lawyer-income')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  async getLawyerIncomeSummary(
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<any>> {
    return this.paymentService.getLawyerIncomeSummary(user.userId);
  }

  @Get('/admin/lawyer-commissions')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async getLawyerCommissionsForAdmin(
    @UserData() user: AuthorizedMetadata,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<any>> {
    return this.paymentService.getLawyerPaymentsForAdmin(user.userId, queryDto);
  }

  @Get('/:id')
  @AuthorizerDecorator({ secured: true })
  async getPaymentById(
    @Param('id') id: string,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<PaymentItemResponseDto>> {
    return this.paymentService.getPaymentById(id, user);
  }
}
