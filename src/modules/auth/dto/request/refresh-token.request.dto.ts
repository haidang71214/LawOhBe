import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class RefreshTokenDto {
  @ApiPropertyOptional({
    description: 'Falls back to the refreshToken cookie when missing',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}
