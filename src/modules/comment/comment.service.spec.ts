import { Test, TestingModule } from '@nestjs/testing';
import { CommentService } from './comment.service';
import { CommentRepository } from './repository/comment.repository';
import { CommentMapper } from './mapper/comment.mapper';
import { RedisService } from 'src/shared/redis';

import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { VideoModelName } from 'libs/schemas';

describe('CommentService (Unit Test)', () => {
  let service: CommentService;
  let commentRepository: jest.Mocked<any>;
  let redisService: jest.Mocked<any>;
  let videoModel: jest.Mocked<any>;

  beforeEach(async () => {
    commentRepository = {
      create: jest.fn(),
      findWithPagination: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };

    redisService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(true),
      delByPattern: jest.fn().mockResolvedValue(true),
    };

    videoModel = { exists: jest.fn().mockResolvedValue(null) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CommentService,
        CommentMapper,
        { provide: CommentRepository, useValue: commentRepository },
        { provide: RedisService, useValue: redisService },
        { provide: getModelToken(VideoModelName), useValue: videoModel },
      ],
    }).compile();

    service = module.get<CommentService>(CommentService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should not comment on a video that is missing or not published', async () => {
    await expect(
      service.createComment({ content: 'hi' }, 'user_1', 'video_1'),
    ).rejects.toThrow(NotFoundException);
    expect(commentRepository.create).not.toHaveBeenCalled();
  });
});
