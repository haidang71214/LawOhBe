import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, MaxLength, IsString } from 'class-validator';

export class ClassificationRequestDto {
  @ApiProperty({ description: 'Legal text to classify' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  text: string;
}
