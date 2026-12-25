import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseInterceptors,
  UploadedFiles,
} from '@nestjs/common';
import { LawyerService } from './lawyer.service';
import {
  CreateLawyerDto,
  UpdateLawyerDto,
  FilterLawyerDto,
  ResponseDto,
  LawyerItemResponseDto,
  LawyerListResponseDataDto,
} from './dto';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';
import { AuthorizerDecorator, RoleDecorator, UserData } from 'libs/decorators';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { USER_ROLE } from 'libs/constant';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  FilesInterceptor,
  FileFieldsInterceptor,
} from '@nestjs/platform-express';
import { CloudUploadService } from 'src/shared/cloudinary/cloudUpload.service';

@ApiTags('lawyer')
@Controller('lawyer')
export class LawyerController {
  constructor(
    private readonly lawyerService: LawyerService,
    private readonly cloudUploadService: CloudUploadService,
  ) {}

  @Get()
  async findAllLawyers(
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<LawyerListResponseDataDto>> {
    return this.lawyerService.findAllLawyers(queryDto);
  }

  @Get('/filter')
  async filterLawyers(
    @Query() filterDto: FilterLawyerDto,
  ): Promise<ResponseDto<LawyerListResponseDataDto>> {
    return this.lawyerService.filterLawyers(filterDto);
  }

  @Get('/:id')
  async getLawyerDetails(
    @Param('id') id: string,
  ): Promise<ResponseDto<LawyerItemResponseDto>> {
    return this.lawyerService.getLawyerDetails(id);
  }

  @Patch('/me')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FilesInterceptor('certificate_files'))
  async updateSelfProfile(
    @Body() updateLawyerDto: UpdateLawyerDto,
    @UserData() user: AuthorizedMetadata,
    @UploadedFiles() files?: Array<Express.Multer.File>,
  ): Promise<ResponseDto<null>> {
    const uploaded = await this.uploadCertificates(files);
    return this.lawyerService.updateSelfProfile(
      updateLawyerDto,
      user.userId,
      uploaded,
    );
  }

  @Patch('/:id')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'img', maxCount: 1 },
      { name: 'certificate_files', maxCount: 10 },
    ]),
  )
  async updateLawyerByAdmin(
    @Body() createLawyerDto: CreateLawyerDto,
    @Param('id') id: string,
    @UploadedFiles()
    files?: {
      img?: Express.Multer.File[];
      certificate_files?: Express.Multer.File[];
    },
  ): Promise<ResponseDto<null>> {
    if (files?.img && files.img.length > 0) {
      const uploadResult = await this.cloudUploadService.uploadImage(
        files.img[0],
        'avatar',
      );
      createLawyerDto.avartar_url = uploadResult.secure_url;
    }

    const uploaded = await this.uploadCertificates(files?.certificate_files);
    return this.lawyerService.updateLawyerByAdmin(
      createLawyerDto,
      id,
      uploaded,
    );
  }

  private async uploadCertificates(
    files?: Express.Multer.File[],
  ): Promise<string[]> {
    if (!files?.length) return [];
    const results = await this.cloudUploadService.uploadMultipleImages(
      files,
      'certificates',
    );
    return results.map((result) => result.secure_url);
  }

  @Delete('/:id')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async removeLawyer(@Param('id') id: string): Promise<ResponseDto<null>> {
    return this.lawyerService.removeLawyer(id);
  }
}
