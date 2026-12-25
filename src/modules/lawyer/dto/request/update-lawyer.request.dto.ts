import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { ToNumber, ToStringArray } from 'libs/decorators/transform.decorator';
import { ETypeLawyer } from 'libs/schemas/enums';

export class UpdateLawyerDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    description: 'List of lawyer specialization categories',
    isArray: true,
    enum: ETypeLawyer,
    example: ['INSURANCE', 'FAMILY'],
    required: false,
  })
  @ToStringArray()
  @IsOptional()
  @IsArray()
  @IsEnum(ETypeLawyer, { each: true })
  type_lawyer?: ETypeLawyer[];

  @ApiProperty({
    type: [String],
    example: ['life insurance', 'marriage consultation'],
    description: 'List of lawyer sub-specializations',
    required: false,
  })
  @ToStringArray()
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sub_type_lawyers?: string[];

  @ApiProperty({ required: false })
  @ToNumber()
  @IsOptional()
  @IsNumber()
  @Min(0)
  experienceYear?: number;

  @ApiProperty({
    type: [String],
    required: false,
    description:
      'Certificate URLs to keep. Leave out to keep all of them; send "[]" to remove them all.',
  })
  @ToStringArray({ splitComma: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  certificate?: string[];

  @ApiProperty({
    type: [String],
    format: 'binary',
    required: false,
    description: 'Upload certificate images (PNG, JPG, PDF, etc.)',
  })
  @IsOptional()
  certificate_files?: any[];
}

export class UpdateLawyerRequestDto extends UpdateLawyerDto {}
