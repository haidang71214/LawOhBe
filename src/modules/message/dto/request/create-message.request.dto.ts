import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** The sender is always the logged-in user. */
export class CreateMessageDto {
  @ApiPropertyOptional({
    description: 'Leave out to start a conversation with `participants`',
  })
  @Transform(({ value }) => value || undefined)
  @IsOptional()
  @IsMongoId()
  conversationId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  participants?: string[];

  @ApiProperty()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  content: string;
}

export class CreateMessageRequestDto extends CreateMessageDto {}
