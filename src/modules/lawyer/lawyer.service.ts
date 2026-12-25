import { DEFAULT_CONSULTATION_PRICE, ETypeLawyer, User } from 'libs/schemas';
import {
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  UpdateLawyerDto,
  FilterLawyerDto,
  CreateLawyerDto,
  ResponseDto,
  LawyerItemResponseDto,
  LawyerListResponseDataDto,
} from './dto';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';
import { getDeletedFilter } from 'libs/utils/pagination.util';
import { RedisService, REDIS_KEYS, REDIS_TTL } from 'src/shared/redis';
import { UsersRepository } from '../users/repository/users.repository';
import { TypeLawyerRepository } from './repository/type-lawyer.repository';
import { SubTypeLawyerRepository } from './repository/sub-type-lawyer.repository';
import { CustomPriceRepository } from './repository/custom-price.repository';
import { LawyerMapper } from './mapper/lawyer.mapper';
import { escapeRegex } from 'libs/utils/regex.util';

@Injectable()
export class LawyerService {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly typeLawyerRepository: TypeLawyerRepository,
    private readonly subTypeLawyerRepository: SubTypeLawyerRepository,
    private readonly customPriceRepository: CustomPriceRepository,
    private readonly lawyerMapper: LawyerMapper,
    private readonly redisService: RedisService,
  ) {}

  async findAllLawyers(
    queryDto?: PaginationQueryDto,
  ): Promise<ResponseDto<LawyerListResponseDataDto>> {
    const cacheKey = REDIS_KEYS.LAWYER_LIST(JSON.stringify(queryDto || {}));
    const cached =
      await this.redisService.get<LawyerListResponseDataDto>(cacheKey);
    if (cached) {
      return ResponseDto.success(
        cached,
        'Lawyers retrieved successfully (cached)',
        HttpStatus.OK,
      );
    }

    const page = Math.max(1, Number(queryDto?.page) || 1);
    const limit = Math.max(1, Number(queryDto?.limit) || 10);

    const filter = {
      role: 'lawyer',
      ...getDeletedFilter(),
    };

    const { data: response, total } =
      await this.usersRepository.findWithPagination(filter, page, limit, {
        createdAt: -1,
      });

    const resultData = this.lawyerMapper.toListResponseDto(
      response,
      total,
      page,
      limit,
    );

    await this.redisService.set(cacheKey, resultData, REDIS_TTL.FIVE_MINUTES);

    return ResponseDto.success(
      resultData,
      'Lawyers retrieved successfully',
      HttpStatus.OK,
    );
  }

  async updateSelfProfile(
    updateLawyerDto: UpdateLawyerDto,
    userId: string,
    uploadedCertificates: string[] = [],
  ): Promise<ResponseDto<null>> {
    const lawyer = await this.usersRepository.findById(userId);
    if (!lawyer || lawyer.role !== 'lawyer') {
      throw new ForbiddenException('Only lawyers can update this profile');
    }

    await this.saveLawyerProfile(lawyer, updateLawyerDto, uploadedCertificates);

    return ResponseDto.success(
      null,
      'Profile updated successfully',
      HttpStatus.OK,
    );
  }

  async updateLawyerByAdmin(
    dto: CreateLawyerDto,
    id: string,
    uploadedCertificates: string[] = [],
  ): Promise<ResponseDto<null>> {
    const lawyer = await this.usersRepository.findById(id);
    if (!lawyer) {
      throw new NotFoundException('Lawyer not found');
    }

    const { name, phone, age, province, avartar_url } = dto;
    await this.saveLawyerProfile(lawyer, dto, uploadedCertificates, {
      name,
      phone,
      age,
      province,
      avartar_url,
      role: 'lawyer',
    });

    return ResponseDto.success(
      null,
      `Lawyer with ID ${id} has been updated successfully`,
      HttpStatus.OK,
    );
  }

  /** Fields left out of the request keep their current value. */
  private async saveLawyerProfile(
    lawyer: User,
    dto: UpdateLawyerDto,
    uploadedCertificates: string[],
    account: Partial<User> = {},
  ): Promise<void> {
    const changes: Record<string, unknown> = {
      ...account,
      description: dto.description,
      experienceYear: dto.experienceYear,
    };
    if (dto.certificate || uploadedCertificates.length > 0) {
      changes.certificate = [
        ...(dto.certificate ?? lawyer.certificate ?? []),
        ...uploadedCertificates,
      ];
    }

    let typeLawyerId = lawyer.typeLawyer;
    const isNewLawyer = !typeLawyerId;
    if (isNewLawyer) {
      const created = await this.typeLawyerRepository.create({
        type: dto.type_lawyer?.length ? dto.type_lawyer : [ETypeLawyer.CIVIL],
        lawyer_id: lawyer._id,
      });
      typeLawyerId = created._id;
      changes.typeLawyer = typeLawyerId;
    } else if (dto.type_lawyer) {
      await this.typeLawyerRepository.findByIdAndUpdate(typeLawyerId, {
        type: dto.type_lawyer,
      });
    }

    await this.usersRepository.findByIdAndUpdate(lawyer._id, {
      $set: Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      ),
    });

    if (dto.sub_type_lawyers) {
      await this.syncSubTypes(typeLawyerId, dto.sub_type_lawyers);
    }
    if (dto.type_lawyer || isNewLawyer) {
      await this.syncPrices(
        lawyer._id,
        dto.type_lawyer?.length ? dto.type_lawyer : [ETypeLawyer.CIVIL],
      );
    }

    await this.redisService.delByPattern('cache:lawyers:*');
    await this.redisService.delByPattern('cache:users:*');
  }

  private async syncSubTypes(
    parentType: Types.ObjectId,
    names: string[],
  ): Promise<void> {
    const current =
      (await this.subTypeLawyerRepository.findByParentType(parentType)) || [];
    const nameOf = (sub: (typeof current)[number]) => sub.name || '';
    await this.subTypeLawyerRepository.deleteMany({
      _id: {
        $in: current
          .filter((sub) => !names.includes(nameOf(sub)))
          .map((sub) => sub._id),
      },
    });
    const known = current.map(nameOf);
    await Promise.all(
      names
        .filter((name) => !known.includes(name))
        .map((name) =>
          this.subTypeLawyerRepository.create({ name, parentType }),
        ),
    );
  }

  /** Bookings are priced per main specialization, so each one needs a price. */
  private async syncPrices(
    lawyerId: Types.ObjectId,
    types: ETypeLawyer[],
  ): Promise<void> {
    await this.customPriceRepository.deleteMany({
      lawyer_id: lawyerId,
      type: { $nin: types },
    });
    await Promise.all(
      types.map((type) =>
        this.customPriceRepository.findOneAndUpdate(
          { lawyer_id: lawyerId, type },
          {
            $setOnInsert: {
              price: DEFAULT_CONSULTATION_PRICE,
              description: 'Default consultation price',
            },
          },
          { upsert: true, new: true },
        ),
      ),
    );
  }

  async filterLawyers(
    filterDto: FilterLawyerDto,
  ): Promise<ResponseDto<LawyerListResponseDataDto>> {
    const cacheKey = REDIS_KEYS.LAWYER_LIST(JSON.stringify(filterDto));
    const cached =
      await this.redisService.get<LawyerListResponseDataDto>(cacheKey);
    if (cached) {
      return ResponseDto.success(
        cached,
        'Lawyers retrieved successfully (cached)',
        HttpStatus.OK,
      );
    }

    const { stars, typeLawyer, province, page = 1, limit = 10 } = filterDto;
    const query: any = {
      role: 'lawyer',
      ...getDeletedFilter(),
    };

    if (stars !== undefined) {
      query.star = { $gte: stars };
    }

    if (typeLawyer) {
      const typeLawyers =
        await this.typeLawyerRepository.findByTypeRegex(typeLawyer);
      const lawyerIds = typeLawyers.map((type) => type.lawyer_id);

      if (lawyerIds.length > 0) {
        query._id = { $in: lawyerIds };
      } else {
        return ResponseDto.success(
          {
            data: [],
            total: 0,
            page: Number(page),
            limit: Number(limit),
            totalPages: 0,
          },
          'No matching lawyers found',
          HttpStatus.OK,
        );
      }
    }

    if (province) {
      query.province = { $regex: escapeRegex(province), $options: 'i' };
    }

    const pageNumber = Math.max(1, Number(page) || 1);
    const limitNumber = Math.max(1, Number(limit) || 10);

    const { data, total } = await this.usersRepository.findWithPagination(
      query,
      pageNumber,
      limitNumber,
      { star: -1 },
      'typeLawyer',
    );

    const resultData = this.lawyerMapper.toListResponseDto(
      data,
      total,
      pageNumber,
      limitNumber,
    );

    await this.redisService.set(cacheKey, resultData, REDIS_TTL.FIVE_MINUTES);

    return ResponseDto.success(
      resultData,
      'Lawyers retrieved successfully',
      HttpStatus.OK,
    );
  }

  async getLawyerDetails(
    id: string,
  ): Promise<ResponseDto<LawyerItemResponseDto>> {
    const cacheKey = REDIS_KEYS.LAWYER_DETAIL(id);
    const cached = await this.redisService.get<LawyerItemResponseDto>(cacheKey);
    if (cached) {
      return ResponseDto.success(
        cached,
        'Lawyer details retrieved successfully (cached)',
        HttpStatus.OK,
      );
    }

    const data = await this.usersRepository.findById(id, {
      path: 'typeLawyer',
    });

    if (!data || data.role !== 'lawyer' || !data.typeLawyer) {
      throw new NotFoundException('Lawyer not found');
    }

    const subTypes = await this.subTypeLawyerRepository.findByParentType(
      (data.typeLawyer as any)._id,
    );

    const customPrice = await this.customPriceRepository.findByLawyerId(
      data._id?.toString() || data.id,
    );

    const composite = {
      ...((data as any).toObject ? (data as any).toObject() : data),
      subTypes,
      customPrice,
    };

    const result = this.lawyerMapper.toResponseDto(composite);
    await this.redisService.set(cacheKey, result, REDIS_TTL.FIVE_MINUTES);

    return ResponseDto.success(
      result,
      'Lawyer details retrieved successfully',
      HttpStatus.OK,
    );
  }

  async removeLawyer(id: string): Promise<ResponseDto<null>> {
    const lawyer = await this.usersRepository.findOneAndUpdate(
      { _id: id, role: 'lawyer' },
      { isDeleted: true, deletedAt: new Date() },
      { new: true },
    );

    if (!lawyer) {
      throw new NotFoundException('Lawyer not found');
    }

    await this.redisService.delByPattern('cache:lawyers:*');
    await this.redisService.delByPattern('cache:users:*');

    return ResponseDto.success(
      null,
      `Lawyer ${lawyer.name || id} removed successfully`,
      HttpStatus.OK,
    );
  }
}
