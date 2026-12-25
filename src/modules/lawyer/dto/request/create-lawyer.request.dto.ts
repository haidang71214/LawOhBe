import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString } from 'class-validator';
import { ToNumber } from 'libs/decorators/transform.decorator';
import { UpdateLawyerDto } from './update-lawyer.request.dto';

/** What an admin may change on a lawyer: the profile plus account details. */
export class CreateLawyerDto extends UpdateLawyerDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiProperty({ required: false })
  @ToNumber()
  @IsOptional()
  @IsNumber()
  phone?: number;

  @ApiProperty({ required: false })
  @ToNumber()
  @IsOptional()
  @IsNumber()
  age?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  province?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  avartar_url?: string;

  @ApiProperty({ type: 'string', format: 'binary', required: false })
  @IsOptional()
  img?: any;
}

export class CreateLawyerRequestDto extends CreateLawyerDto {}
