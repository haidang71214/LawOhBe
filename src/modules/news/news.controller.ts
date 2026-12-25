import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseInterceptors,
  UploadedFiles,
  Query,
} from '@nestjs/common';
import { NewsService } from './news.service';
import {
  CreateNewsDto,
  UpdateNewsDto,
  ResponseDto,
  NewsItemResponseDto,
  NewsListResponseDataDto,
  AcceptRejectNewsDto,
  RejectNewsDto,
} from './dto';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { FilesInterceptor } from '@nestjs/platform-express';
import { CloudUploadService } from 'src/shared/cloudinary/cloudUpload.service';
import {
  AuthorizerDecorator,
  RoleDecorator,
  UserData,
  OptionalUserData,
} from 'libs/decorators';
import { AuthorizedMetadata } from 'libs/interfaces/auth/authorize.response';
import { USER_ROLE } from 'libs/constant';
import { PaginationQueryDto } from 'libs/dto/pagination.dto';

@ApiTags('news')
@Controller('news')
export class NewsController {
  constructor(
    private readonly newsService: NewsService,
    private readonly cloudUploadService: CloudUploadService,
  ) {}

  @ApiConsumes('multipart/form-data')
  @Post()
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  @UseInterceptors(FilesInterceptor('imgs'))
  async createNews(
    @Body() createNewsDto: CreateNewsDto,
    @UserData() user: AuthorizedMetadata,
    @UploadedFiles() files: Array<Express.Multer.File>,
  ): Promise<ResponseDto<NewsItemResponseDto>> {
    if (files && files.length > 0) {
      const data = await this.cloudUploadService.uploadMultipleImages(
        files,
        'imageNews',
      );
      createNewsDto.image_urls = data.map((d) => d.secure_url);
    }
    return this.newsService.createNews(createNewsDto, user.userId);
  }

  @Get('/public')
  async getPublicNews(
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<NewsListResponseDataDto>> {
    return this.newsService.getPublicNews(queryDto);
  }

  @Get('/my-news')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  async getMyNews(
    @UserData() user: AuthorizedMetadata,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<NewsListResponseDataDto>> {
    return this.newsService.getMyNews(user.userId, queryDto);
  }

  @Get('/admin')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async getAdminNews(
    @Query('status') status: string,
    @Query() queryDto: PaginationQueryDto,
  ): Promise<ResponseDto<NewsListResponseDataDto>> {
    return this.newsService.getAdminNews(status, queryDto);
  }

  @Get('/:id')
  @AuthorizerDecorator({ secured: false, optional: true })
  async getNewsById(
    @Param('id') id: string,
    @OptionalUserData() viewer?: AuthorizedMetadata,
  ): Promise<ResponseDto<NewsItemResponseDto>> {
    return this.newsService.getNewsById(id, viewer);
  }

  @Patch('/:id/approve')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async approveNews(
    @Param('id') id: string,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<NewsItemResponseDto>> {
    return this.newsService.approveNews(id, user.userId);
  }

  @Patch('/:id/reject')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async rejectNews(
    @Param('id') id: string,
    @Body() body: RejectNewsDto,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<NewsItemResponseDto>> {
    return this.newsService.rejectNews(id, user.userId, body?.reason);
  }

  @Patch('/:id/moderate')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.ADMIN)
  async moderateNews(
    @Param('id') id: string,
    @Body() body: AcceptRejectNewsDto,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<any>> {
    return this.newsService.moderateNews(id, body, user.userId);
  }

  @Patch('/:id')
  @ApiConsumes('multipart/form-data')
  @AuthorizerDecorator({ secured: true })
  @RoleDecorator(USER_ROLE.LAWYER)
  @UseInterceptors(FilesInterceptor('imgs'))
  async updateNews(
    @Param('id') id: string,
    @Body() updateNewsDto: UpdateNewsDto,
    @UserData() user: AuthorizedMetadata,
    @UploadedFiles() files?: Array<Express.Multer.File>,
  ): Promise<ResponseDto<NewsItemResponseDto>> {
    if (files?.length) {
      const uploads = await this.cloudUploadService.uploadMultipleImages(
        files,
        'imageNews',
      );
      // The first image is the cover, so new uploads go first
      updateNewsDto.image_urls = [
        ...uploads.map((upload) => upload.secure_url),
        ...(updateNewsDto.image_urls || []),
      ];
    }
    return this.newsService.updateNews(id, updateNewsDto, user);
  }

  @Delete('/:id')
  @AuthorizerDecorator({ secured: true })
  async removeNews(
    @Param('id') id: string,
    @UserData() user: AuthorizedMetadata,
  ): Promise<ResponseDto<null>> {
    return this.newsService.removeNews(id, user);
  }
}
