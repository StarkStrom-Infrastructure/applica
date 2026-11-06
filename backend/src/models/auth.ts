import { z } from 'zod';

export const Login = z.object({
  userName: z.string().min(1),
  password: z.string().min(1),
});