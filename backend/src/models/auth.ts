// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { z } from 'zod';

export const Login = z.object({
  userName: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
});