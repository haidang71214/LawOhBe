import { Transform } from 'class-transformer';
import { ToStringArray } from 'libs/decorators/transform.decorator';
import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { ETypeLawyer } from 'libs/schemas';
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateNewsDto {
  @ApiProperty({ enum: ETypeLawyer })
  @IsNotEmpty({ message: 'Type is required' })
  @IsEnum(ETypeLawyer, { message: 'Invalid news type' })
  type: ETypeLawyer;

  @ApiProperty()
  @IsNotEmpty({ message: 'Main title is required' })
  @IsString({ message: 'Main title must be a string' })
  mainTitle: string;

  @ApiProperty({ type: String })
  // multipart/form-data turns every line break into CRLF
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/\r\n/g, '\n') : value,
  )
  @IsNotEmpty({ message: 'Content is required' })
  @IsString({ message: 'Content must be a string' })
  content: string;

  @ApiHideProperty()
  @ToStringArray({ splitComma: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  image_urls?: string[];

  @ApiProperty({ type: [String], format: 'binary', required: false })
  @IsOptional()
  imgs?: any[];
}

export class CreateNewsRequestDto extends CreateNewsDto {}
