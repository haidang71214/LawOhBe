import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ETypeLawyer } from 'libs/schemas/enums';

export class CreateBookingDto {
  @ApiProperty()
  @IsMongoId()
  lawyer_id: string;

  @ApiProperty()
  @Type(() => Date)
  @IsDate()
  booking_start: Date;

  @ApiProperty()
  @Type(() => Date)
  @IsDate()
  booking_end: Date;

  @ApiProperty({ enum: ETypeLawyer })
  @IsEnum(ETypeLawyer)
  typeBooking: ETypeLawyer;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class CreateBookingRequestDto extends CreateBookingDto {}
