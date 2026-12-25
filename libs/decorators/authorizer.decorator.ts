import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { MetadataKeys } from 'libs/constant';

export interface AuthorizerOptions {
  /** A valid token is required. */
  secured: boolean;
  /** Read the token when there is one, but let anonymous requests through. */
  optional?: boolean;
}

export const AuthorizerDecorator = (
  options: AuthorizerOptions = { secured: true },
) => {
  const setMetadata = SetMetadata(MetadataKeys.SECURED, options);
  if (options.secured || options.optional) {
    return applyDecorators(ApiBearerAuth(), setMetadata);
  }
  return setMetadata;
};

export const Authorizer = AuthorizerDecorator;
