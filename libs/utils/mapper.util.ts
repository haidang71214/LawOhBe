import { ClassConstructor, plainToInstance } from 'class-transformer';

/** Columns that must never leave the server, whatever the endpoint. */
export const SENSITIVE_FIELDS = [
  'password',
  'access_token',
  'refresh_token',
  'reset_token',
  'verify_email_token',
];

export function omitSensitive<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const field of SENSITIVE_FIELDS) {
      delete (value as Record<string, unknown>)[field];
    }
  }
  return value;
}

export function toDto<T, V>(cls: ClassConstructor<T>, plain: V): T {
  const plainObject =
    plain && typeof (plain as any).toObject === 'function'
      ? (plain as any).toObject({ virtuals: true })
      : plain;

  return omitSensitive(
    plainToInstance(cls, plainObject, {
      excludeExtraneousValues: false,
    }),
  );
}

export function toDtoList<T, V>(cls: ClassConstructor<T>, plainList: V[]): T[] {
  if (!Array.isArray(plainList)) {
    return [];
  }
  return plainList.map((item) => toDto(cls, item));
}
