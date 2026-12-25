import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import { USER_ROLE } from 'libs/constant';
import { ToNumber } from 'libs/decorators/transform.decorator';

// Every property needs a validator: the global pipe uses `whitelist`, which
// silently drops properties that have none.
export class CreateUserDto {
  @ApiProperty()
  @IsEmail({}, { message: 'Invalid email format' })
  email: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MinLength(6)
  password: string;

  @ApiProperty({ required: false })
  @ToNumber()
  @IsOptional()
  @IsNumber()
  phone?: number;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  name: string;

  @ApiProperty({ type: 'string', format: 'binary', required: false })
  @IsOptional()
  img?: any;

  @ApiHideProperty()
  @IsOptional()
  @IsString()
  avartar_url?: string;

  @ApiProperty({ required: false })
  @ToNumber()
  @IsOptional()
  @IsNumber()
  age?: number;

  @ApiProperty({ enum: USER_ROLE })
  @IsEnum(USER_ROLE)
  role: USER_ROLE;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  province?: string;
}

export class CreateUserRequestDto extends CreateUserDto {}
