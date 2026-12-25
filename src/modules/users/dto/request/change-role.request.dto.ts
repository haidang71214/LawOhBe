import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { USER_ROLE } from 'libs/constant';

export class ChangeRoleDto {
  @ApiProperty({ enum: USER_ROLE })
  @IsEnum(USER_ROLE)
  newRole: USER_ROLE;
}

export class ChangeRoleRequestDto extends ChangeRoleDto {}
