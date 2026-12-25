import axios from 'axios';
import { randomInt } from 'crypto';
import { User } from 'libs/schemas';
import { clientUrl } from 'libs/utils/client-url.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  loginDto,
  RegisterDto,
  ResponseDto,
  LoginDataResponseDto,
  RegisterDataResponseDto,
} from './dto';
import * as bcrypt from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { KeyService } from 'src/shared/key/key.service';
import { EmailService } from 'src/shared/email/email.service';
import { RedisService, REDIS_KEYS, REDIS_TTL } from 'src/shared/redis';
import { v4 as uuidv4 } from 'uuid';
import { UsersRepository } from '../users/repository/users.repository';
import { AuthMapper } from './mapper/auth.mapper';

/** Wrong guesses allowed before a verification code is thrown away. */
const MAX_OTP_ATTEMPTS = 5;

@Injectable()
export class AuthService {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly authMapper: AuthMapper,
    private readonly jwtService: JwtService,
    private readonly keyService: KeyService,
    private readonly mailService: EmailService,
    private readonly redisService: RedisService,
  ) {}

  async login(body: loginDto): Promise<ResponseDto<LoginDataResponseDto>> {
    const { email, password } = body;
    const findUser = await this.usersRepository.findByEmailWithPassword(email);
    if (!findUser) {
      throw new BadRequestException('User not found');
    }

    // Password first: otherwise anyone could make us email a stranger
    const checkPass = await bcrypt.compare(password, findUser.password || '');
    if (!checkPass) {
      throw new UnauthorizedException('Invalid password');
    }

    if (!findUser.isEmailVerified) {
      await this.sendVerificationCode(email);
      throw new ForbiddenException(
        'Account is not activated. A new OTP has been sent to your email.',
      );
    }

    return ResponseDto.success(
      await this.startSession(findUser),
      'Login successful',
      HttpStatus.OK,
    );
  }

  /** Issue the token pair and remember the refresh token. */
  private async startSession(user: User): Promise<LoginDataResponseDto> {
    const token = this.signAccessToken(user._id);
    const refreshToken = this.jwtService.sign(
      { data: { userId: user._id } },
      {
        expiresIn: '30d',
        secret: this.keyService.getRefTokenPrivateKey(),
        algorithm: 'RS256',
      },
    );
    await this.usersRepository.findByIdAndUpdate(user._id, {
      $set: { refresh_token: refreshToken },
      $unset: { access_token: 1 },
    });
    return this.authMapper.toLoginResponseDto(token, refreshToken, user);
  }

  private signAccessToken(userId: unknown): string {
    return this.jwtService.sign(
      { data: { userId } },
      {
        expiresIn: '7d',
        secret: this.keyService.getPrivateKey(),
        algorithm: 'RS256',
      },
    );
  }

  /** Create a new code (any previous one stops working) and email it. */
  private async sendVerificationCode(email: string): Promise<void> {
    const code = randomInt(100000, 1000000).toString();
    await this.redisService.set(
      REDIS_KEYS.EMAIL_OTP(email),
      code,
      REDIS_TTL.TEN_MINUTES,
    );
    await this.redisService.del(REDIS_KEYS.EMAIL_OTP_ATTEMPTS(email));

    const link = clientUrl(
      `/verify-email?email=${encodeURIComponent(email)}&token=${code}`,
    );
    await this.mailService.sendMail(
      email,
      'Account Verification Code',
      `Your verification code is: ${code}. This code is valid for 10 minutes. Click to verify: ${link}`,
    );
  }

  async register(
    registerDto: RegisterDto,
  ): Promise<ResponseDto<RegisterDataResponseDto>> {
    const { email, password, name, phone, age, province, avartar_url } =
      registerDto;

    const findUser = await this.usersRepository.findByEmail(email);
    if (findUser) {
      throw new ConflictException('Email is already in use');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const user = await this.usersRepository.create({
      email,
      password: hashedPassword,
      name,
      phone,
      age,
      province,
      role: 'user',
      avartar_url,
      isEmailVerified: false,
    });

    await this.sendVerificationCode(email);

    const responseData = this.authMapper.toRegisterResponseDto(user);

    return ResponseDto.success(
      responseData,
      'Registration successful. Please check your email for the verification code.',
      HttpStatus.CREATED,
    );
  }

  async verifyEmail(email: string, token: string): Promise<ResponseDto<null>> {
    const key = REDIS_KEYS.EMAIL_OTP(email);
    const code = await this.redisService.get<string>(key);
    if (!code) {
      throw new BadRequestException('Invalid or expired verification code');
    }

    if (String(code) !== token) {
      // A 6-digit code is only safe when guesses are limited
      const attempts = await this.redisService.increment(
        REDIS_KEYS.EMAIL_OTP_ATTEMPTS(email),
        REDIS_TTL.TEN_MINUTES,
      );
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await this.redisService.del(key);
        throw new BadRequestException(
          'Too many wrong codes. Please request a new verification code.',
        );
      }
      throw new BadRequestException('Invalid or expired verification code');
    }

    const user = await this.usersRepository.findByEmail(email);
    if (!user) {
      throw new BadRequestException('Invalid or expired verification code');
    }
    await this.usersRepository.findByIdAndUpdate(user._id, {
      isEmailVerified: true,
    });
    await this.redisService.del(key);
    await this.redisService.del(REDIS_KEYS.EMAIL_OTP_ATTEMPTS(email));

    return ResponseDto.success(
      null,
      'Email verified successfully. You can now login.',
      HttpStatus.OK,
    );
  }

  async resendVerificationEmail(email: string): Promise<ResponseDto<null>> {
    const user = await this.usersRepository.findByEmail(email);
    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    await this.sendVerificationCode(email);

    return ResponseDto.success(
      null,
      'New verification code has been sent to your email.',
      HttpStatus.OK,
    );
  }

  async forgotPassword(email: string): Promise<ResponseDto<null>> {
    const user = await this.usersRepository.findByEmail(email);
    if (!user) {
      throw new BadRequestException('User with this email does not exist');
    }

    const resetToken = uuidv4();

    // Lưu reset token vào Redis với TTL 15 phút
    await this.redisService.set(
      REDIS_KEYS.RESET_PASSWORD_TOKEN(resetToken),
      email,
      REDIS_TTL.FIFTEEN_MINUTES,
    );

    await this.mailService.sendMail(
      email,
      'Password Reset Request',
      `You requested a password reset. Use this token to reset your password: ${resetToken}\nOr open: ${clientUrl(`/forgot-password?token=${resetToken}`)}\nThis token is valid for 15 minutes.`,
    );

    return ResponseDto.success(
      null,
      'Password reset token has been sent to your email.',
      HttpStatus.OK,
    );
  }

  async resetPassword(
    newPass: string,
    resetToken: string,
  ): Promise<ResponseDto<null>> {
    // Kiểm tra reset token từ Redis
    const cachedEmail = await this.redisService.get<string>(
      REDIS_KEYS.RESET_PASSWORD_TOKEN(resetToken),
    );

    const user = cachedEmail
      ? await this.usersRepository.findByEmail(cachedEmail)
      : null;
    if (!user) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const hashedPassword = await bcrypt.hash(newPass, 10);

    await this.usersRepository.findByIdAndUpdate(user._id, {
      $set: { password: hashedPassword },
      // Sessions opened with the old password must log in again
      $unset: { reset_token: 1, refresh_token: 1 },
    });

    // Xóa reset token khỏi Redis
    await this.redisService.del(REDIS_KEYS.RESET_PASSWORD_TOKEN(resetToken));

    return ResponseDto.success(
      null,
      'Password changed successfully',
      HttpStatus.OK,
    );
  }

  async loginWithFacebook(
    accessToken: string,
  ): Promise<ResponseDto<LoginDataResponseDto>> {
    const profile = await this.getFacebookProfile(accessToken);

    let user = await this.usersRepository.findByEmail(profile.email);
    if (!user) {
      user = await this.usersRepository.create({
        email: profile.email,
        password: await bcrypt.hash(uuidv4(), 10),
        name: profile.name,
        role: 'user',
        avartar_url: profile.picture,
        isEmailVerified: true,
      });
    }
    await this.usersRepository.findByIdAndUpdate(user._id, {
      face_id: profile.id,
    });

    return ResponseDto.success(
      await this.startSession(user),
      'Facebook login successfully',
      HttpStatus.OK,
    );
  }

  /** Ask Facebook who owns the token; the client cannot be trusted with that. */
  private async getFacebookProfile(accessToken: string) {
    const appId = process.env.FACEBOOK_APP_ID;
    const appSecret = process.env.FACEBOOK_APP_SECRET;
    if (!appId || !appSecret) {
      throw new ServiceUnavailableException('Facebook login is not configured');
    }

    const graph = 'https://graph.facebook.com';
    const { data: debug } = await axios
      .get(`${graph}/debug_token`, {
        params: {
          input_token: accessToken,
          access_token: `${appId}|${appSecret}`,
        },
        timeout: 10000,
      })
      .catch(() => ({ data: null }));
    if (!debug?.data?.is_valid || String(debug.data.app_id) !== appId) {
      throw new UnauthorizedException('Invalid Facebook token');
    }

    const { data: me } = await axios
      .get(`${graph}/me`, {
        params: {
          fields: 'id,name,email,picture.type(large)',
          access_token: accessToken,
        },
        timeout: 10000,
      })
      .catch(() => ({ data: null }));
    if (!me?.email) {
      throw new BadRequestException(
        'This Facebook account does not share an email address',
      );
    }
    return {
      id: me.id as string,
      name: (me.name || me.email) as string,
      email: me.email as string,
      picture: me.picture?.data?.url as string | undefined,
    };
  }

  async refreshToken(
    refreshToken?: string,
  ): Promise<ResponseDto<{ accessToken: string }>> {
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token missing');
    }

    try {
      this.jwtService.verify(refreshToken, {
        secret: this.keyService.getRefTokenPublicKey(),
        algorithms: ['RS256'],
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.usersRepository.findOne({
      refresh_token: refreshToken,
    });
    if (!user) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return ResponseDto.success(
      { accessToken: this.signAccessToken(user._id) },
      'Token renewed successfully',
      HttpStatus.OK,
    );
  }

  async getProfile(userId: string): Promise<ResponseDto<any>> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('User profile not found');
    }
    return ResponseDto.success(
      user,
      'User profile retrieved successfully',
      HttpStatus.OK,
    );
  }
}
