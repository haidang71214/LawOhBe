import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';

export class SendToken {
  @ApiProperty()
  @IsNotEmpty()
  @IsEmail()
  email: string;
}

export class SendTokenResetRequestDto extends SendToken {}
