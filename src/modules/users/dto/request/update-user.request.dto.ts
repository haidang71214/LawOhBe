import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateUserDto } from './create-user.request.dto';

/** Email is the login name, so it cannot be changed here. */
export class UpdateUserDto extends PartialType(
  OmitType(CreateUserDto, ['email'] as const),
) {}

export class UpdateUserRequestDto extends UpdateUserDto {}
