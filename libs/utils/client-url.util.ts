/** Build an absolute link to the web client (used in emails and redirects). */
export function clientUrl(path = ''): string {
  const base = process.env.CLIENT_URL || 'http://localhost:3002';
  return `${base.replace(/\/+$/, '')}${path}`;
}
