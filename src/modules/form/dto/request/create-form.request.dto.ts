import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ETypeLawyer } from 'libs/schemas/enums';

export class CreateFormDto {
  @ApiProperty({ type: 'string', format: 'binary', required: false })
  @IsOptional()
  formFile?: any;

  @ApiHideProperty()
  @IsOptional()
  @IsString()
  uri_secure?: string;

  @ApiProperty({ enum: ETypeLawyer })
  @IsEnum(ETypeLawyer)
  type: ETypeLawyer;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  mainContent: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  description?: string;
}

export class CreateFormRequestDto extends CreateFormDto {}
