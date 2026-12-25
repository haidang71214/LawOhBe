import { Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerRequest } from '@nestjs/throttler';

@Injectable()
export class CustomThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    // The token is not verified yet at this point, so on /auth routes a made-up
    // Authorization header must not buy a fresh quota.
    const isAuthRoute = /\/auth\//.test(req.originalUrl || req.url || '');
    const authHeader = req.headers?.authorization;
    if (authHeader && !isAuthRoute) {
      return `auth_${authHeader.slice(-20)}`;
    }
    // req.ip honours X-Forwarded-For through Express "trust proxy" (see main.ts)
    return `ip_${req.ip || req.socket?.remoteAddress || 'unknown_ip'}`;
  }

  protected async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const { context } = requestProps;
    const { req } = this.getRequestResponse(context);

    // Nếu là request GET, HEAD, OPTIONS:
    // Đặt hạn mức rộng 1500 requests/phút (~25 requests/giây liên tục)
    // Người dùng cuộn trang, refetch, chuyển tab, reload thoải mái mà không lo bị chặn nhầm,
    // đồng thời vẫn ngăn chặn được các đợt tấn công DDoS/spam dồn dập.
    let customLimit = requestProps.limit;
    if (
      req?.method === 'GET' ||
      req?.method === 'HEAD' ||
      req?.method === 'OPTIONS'
    ) {
      customLimit = 1500;
    }

    return super.handleRequest({
      ...requestProps,
      limit: customLimit,
    });
  }
}
