import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';

/** The price, client and lawyer come from the booking, never from the request. */
export class CreatePaymentDto {
  @ApiProperty({ description: 'Booking to pay for' })
  @IsMongoId()
  bookingId: string;

  @ApiPropertyOptional({ description: 'Order description' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  orderInfo?: string;

  @ApiPropertyOptional({ description: 'Bank code (NCB, VNPAYQR...)' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  bankCode?: string;
}

export class CreatePaymentRequestDto extends CreatePaymentDto {}
