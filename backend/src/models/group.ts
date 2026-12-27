import { z } from 'zod'

export const GroupMemberAddSchema = z.object({
  uid: z
    .string()
    .min(1)
    .max(64)
    // eslint-disable-next-line no-control-regex
    .refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), 'No control characters'),
})
