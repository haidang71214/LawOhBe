import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { UsersRepository } from '../users/repository/users.repository';
import { AuthMapper } from './mapper/auth.mapper';
import { JwtService } from '@nestjs/jwt';
import { KeyService } from 'src/shared/key/key.service';
import { EmailService } from 'src/shared/email/email.service';
import { RedisService } from 'src/shared/redis';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';

jest.mock('bcrypt');

describe('AuthService (Unit Test)', () => {
  let service: AuthService;
  let usersRepository: jest.Mocked<any>;
  let jwtService: jest.Mocked<any>;
  let redisService: jest.Mocked<any>;
  let emailService: jest.Mocked<any>;

  const mockUser = {
    _id: 'user_123',
    email: 'test@example.com',
    password: 'hashed_password',
    name: 'Test User',
    role: 'user',
    isEmailVerified: true,
  };

  beforeEach(async () => {
    usersRepository = {
      findByEmail: jest.fn(),
      findByEmailWithPassword: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn().mockResolvedValue(true),
      create: jest.fn(),
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock_jwt_token'),
      verify: jest.fn().mockReturnValue({ data: { userId: 'user_123' } }),
    };

    redisService = {
      set: jest.fn().mockResolvedValue(true),
      get: jest.fn().mockResolvedValue(null),
      del: jest.fn().mockResolvedValue(true),
      increment: jest.fn().mockResolvedValue(1),
    };

    emailService = { sendMail: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        AuthMapper,
        { provide: UsersRepository, useValue: usersRepository },
        { provide: JwtService, useValue: jwtService },
        {
          provide: KeyService,
          useValue: {
            getPrivateKey: jest.fn().mockReturnValue('private_key'),
            getRefTokenPrivateKey: jest.fn().mockReturnValue('ref_private_key'),
            getRefTokenPublicKey: jest.fn().mockReturnValue('ref_public_key'),
          },
        },
        {
          provide: EmailService,
          useValue: emailService,
        },
        { provide: RedisService, useValue: redisService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should throw BadRequestException if user is not found on login', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce(null);

    await expect(
      service.login({ email: 'unknown@test.com', password: 'password123' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should throw ForbiddenException if account is not email verified', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce({
      ...mockUser,
      isEmailVerified: false,
    });
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

    await expect(
      service.login({ email: 'test@example.com', password: 'password123' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should throw UnauthorizedException if password does not match', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce(mockUser);
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

    await expect(
      service.login({ email: 'test@example.com', password: 'wrongpassword' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should login successfully and return access token', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce(mockUser);
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

    const result = await service.login({
      email: 'test@example.com',
      password: 'correctpassword',
    });

    expect(result.data?.token).toBe('mock_jwt_token');
    expect(result.data?.user.email).toBe('test@example.com');
  });

  it('should verify email using Redis cached OTP', async () => {
    redisService.get.mockResolvedValueOnce('123456');
    usersRepository.findByEmail.mockResolvedValueOnce(mockUser);

    const result = await service.verifyEmail('test@example.com', '123456');

    expect(result.message).toBe(
      'Email verified successfully. You can now login.',
    );
    expect(usersRepository.findByIdAndUpdate).toHaveBeenCalledWith(
      'user_123',
      expect.objectContaining({
        isEmailVerified: true,
      }),
    );
  });

  it('should issue new access token on valid refresh token', async () => {
    usersRepository.findOne.mockResolvedValueOnce(mockUser);

    const result = await service.refreshToken('valid_refresh_token');

    expect(result.data?.accessToken).toBe('mock_jwt_token');
  });

  it('should not email a code when the password of an unverified account is wrong', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce({
      ...mockUser,
      isEmailVerified: false,
    });
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

    await expect(
      service.login({ email: 'test@example.com', password: 'guess' }),
    ).rejects.toThrow(UnauthorizedException);
    expect(emailService.sendMail).not.toHaveBeenCalled();
  });

  it('should never return the password hash on login', async () => {
    usersRepository.findByEmailWithPassword.mockResolvedValueOnce(mockUser);
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

    const result = await service.login({
      email: 'test@example.com',
      password: 'correctpassword',
    });
    expect(result.data?.refreshToken).toBe('mock_jwt_token');
    expect(JSON.stringify(result.data)).not.toContain('hashed_password');
  });

  it('should drop the verification code after too many wrong guesses', async () => {
    redisService.get.mockResolvedValueOnce('123456');
    redisService.increment.mockResolvedValueOnce(5);

    await expect(
      service.verifyEmail('test@example.com', '000000'),
    ).rejects.toThrow(BadRequestException);
    expect(redisService.del).toHaveBeenCalledWith('auth:otp:test@example.com');
  });

  it('should reject a reset token that Redis no longer knows', async () => {
    redisService.get.mockResolvedValueOnce(null);

    await expect(service.resetPassword('newpass', 'old-token')).rejects.toThrow(
      BadRequestException,
    );
    expect(usersRepository.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('should reject a refresh token with a bad signature', async () => {
    jwtService.verify.mockImplementationOnce(() => {
      throw new Error('invalid signature');
    });

    await expect(service.refreshToken('forged')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(usersRepository.findOne).not.toHaveBeenCalled();
  });
});
