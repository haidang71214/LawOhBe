import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class LoginFacebookDto {
  @ApiProperty({
    description:
      'Access token from the Facebook SDK. The server reads the identity from Facebook, never from the client.',
  })
  @IsNotEmpty()
  @IsString()
  accessToken: string;
}

export class LoginFacebookRequestDto extends LoginFacebookDto {}
