import { Transform } from 'class-transformer';

const isBlank = (value: unknown) =>
  value === undefined || value === null || value === '';

/** multipart/form-data and query strings only carry text: '' means "not sent". */
export const ToNumber = () =>
  Transform(({ value }) => (isBlank(value) ? undefined : Number(value)));

/**
 * Accepts a real array, a JSON array in text form ('["CIVIL"]') or, when
 * `splitComma` is on, a comma separated list ('CIVIL,LAND').
 */
export const ToStringArray = ({ splitComma = true } = {}) =>
  Transform(({ value }) => {
    if (isBlank(value)) return undefined;
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (text.startsWith('[')) {
      try {
        return JSON.parse(text);
      } catch {
        return value;
      }
    }
    return splitComma
      ? text
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [text];
  });
