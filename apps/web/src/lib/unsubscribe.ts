import { z } from 'zod';

/** The page the link of a notification email opens (docs/adr/0069). */
export const UNSUBSCRIBE_PATH = '/unsubscribe';

/** The token of such a link, as the notification service takes it. */
export const unsubscribeTokenSchema = z
  .string()
  .min(1)
  .max(1000)
  .regex(/^[A-Za-z0-9_.-]+$/);
