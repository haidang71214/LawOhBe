import { Injectable } from '@nestjs/common';
import { User } from 'libs/schemas';
import { toDto, toDtoList } from 'libs/utils/mapper.util';
import { UserItemResponseDto, UserListResponseDataDto } from '../dto';

@Injectable()
export class UsersMapper {
  toResponseDto(user: User): UserItemResponseDto {
    return toDto(UserItemResponseDto, user);
  }

  /** The part of a profile that strangers may see. */
  toPublicDto(user: any) {
    const fields = [
      '_id',
      'name',
      'avartar_url',
      'role',
      'province',
      'description',
      'experienceYear',
      'star',
    ];
    return Object.fromEntries(
      fields
        .filter((key) => user?.[key] != null)
        .map((key) => [key, user[key]]),
    );
  }

  toListResponseDto(
    users: User[],
    total: number,
    page: number,
    limit: number,
  ): UserListResponseDataDto {
    return {
      data: toDtoList(UserItemResponseDto, users),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }
}
