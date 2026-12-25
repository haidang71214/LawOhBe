import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MinLength } from 'class-validator';

export class changePass {
  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MinLength(6)
  newPass: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  resetToken: string;
}

export class ChangePassRequestDto extends changePass {}
