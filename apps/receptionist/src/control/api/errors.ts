import type { FastifyReply } from 'fastify';

const statuses = {
  unauthorized: 401,
  forbidden: 403,
  /** A person removed this device on the company's own page (PANT-4908). */
  device_removed: 403,
  /** Done on the company's own page, never through the shared one. */
  not_through_door: 403,
  confirm_required: 409,
  invalid_input: 400,
  /** What was asked for was there a moment ago. */
  gone: 410,
  rate_limited: 429,
  unsupported_surface: 404,
  internal_error: 500,
} as const;

export function apiError(reply: FastifyReply, code: keyof typeof statuses, message?: string) {
  return reply.code(statuses[code]).send({ error: { code, message: message ?? code.replaceAll('_', ' ') } });
}
