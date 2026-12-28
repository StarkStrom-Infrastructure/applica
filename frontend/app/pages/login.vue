<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<script setup lang="ts">
import { z } from 'zod';

definePageMeta({
  layout: false,
  middleware: ['not-authorized'],
});

const { t } = useI18n();
const { settings } = usePublicSettings();
const userStore = useUserStore();
const logger = useLogger("LoginPage");
const route = useRoute();
const { $api } = useNuxtApp();
const config = useRuntimeConfig();

/**
 * Which ways in the backend offers: password (LDAP), SSO (OIDC), or both.
 * If it can't be reached, fall back to the password form.
 */
const { data: methods } = await useAsyncData('auth-methods', () =>
  $api<{ password: boolean; oidc: boolean; oidcLabel?: string | null }>('/auth/methods'), {
  default: () => ({ password: true, oidc: false, oidcLabel: null }),
});

// The OIDC flow redirects back here with ?error=... when something fails
const ssoError = computed(() => {
  const error = route.query.error;
  if (!error) return '';
  const known = ['oidc_unavailable', 'oidc_state', 'oidc_failed', 'not_allowed', 'mfa_required', 'server'];
  return t(`login.ssoErrors.${known.includes(String(error)) ? error : 'oidc_failed'}`);
});

const ssoUrl = `${config.public.apiBaseURL}/auth/oidc/login`;

const { handleSubmit, isSubmitting, resetForm, setErrors } = useForm({
  validationSchema: toTypedSchema(
    z.object({
      userName: z.string().min(1, t('login.errors.usernameRequired')),
      password: z.string().min(1, t('login.errors.passwordRequired')),
    })
  ),
});

const onSubmit = handleSubmit(async (values) => {
  try {
    await userStore.login(values.userName, values.password);
    navigateTo('/');
  } catch (error) {
    // Only the status: the fetch error also carries the request body (password)
    const status = (error as { statusCode?: number })?.statusCode;
    logger.warn("Login failed", { status });
    resetForm();
    const message = t(status === 429 ? 'login.errors.tooManyAttempts' : 'login.errors.invalidCredentials');
    setErrors({ userName: message, password: message });
  }
});
</script>

<template>
  <div class="flex h-full items-center justify-center login-backdrop">
    <el-card class="w-full max-w-[25rem] mx-4 shadow-xl">
      <template #header>
        <div class="flex items-center gap-2">
          <span class="flex items-center justify-center w-8 h-8 rounded-lg bg-brand text-brand-text">
            <i class="i-mdi-account-group text-lg" />
          </span>
          <span class="font-semibold">{{ t('login.title', { appName: settings.appName }) }}</span>
        </div>
      </template>
      <el-alert v-if="ssoError" type="error" :title="ssoError" :closable="false" show-icon class="mt-4" />

      <!-- Single sign-on: two-factor authentication and recovery live in the
           identity provider, this app never sees a password -->
      <a v-if="methods.oidc" :href="ssoUrl" class="block mt-4 no-underline">
        <el-button type="primary" class="w-full">{{ methods.oidcLabel || t('login.sso') }}</el-button>
      </a>

      <el-divider v-if="methods.oidc && methods.password" class="my-4">
        <span class="text-xs text-text-secondary">{{ t('login.or') }}</span>
      </el-divider>

      <form v-if="methods.password" class="flex flex-col gap-4 mt-4" @submit="onSubmit">
        <!-- autocomplete/autofocus: without them Element Plus sets
             autocomplete="off", which stops password managers from filling
             and saving the login -->
        <FormInputText
          name="userName"
          :label="t('login.username')"
          autocomplete="username"
          autofocus
        />
        <FormInputText
          name="password"
          :label="t('login.password')"
          type="password"
          autocomplete="current-password"
          show-password
        />
        <el-button
          class="mt-2"
          type="primary"
          native-type="submit"
          :loading="isSubmitting"
          :disabled="isSubmitting"
        >
          {{ t('login.submit') }}
        </el-button>
      </form>

      <!-- The public application form is otherwise only reachable by
           knowing its URL -->
      <p class="mt-6 text-center text-sm text-text-secondary">
        {{ t('login.applicationHint') }}
        <NuxtLink class="underline" to="/mitgliedsantrag">{{ t('login.applicationLink') }}</NuxtLink>
      </p>

      <LoginFooter />
    </el-card>
  </div>
</template>

<style scoped>
.login-backdrop {
  background: radial-gradient(circle at top left, color-mix(in srgb, var(--el-color-primary) 22%, transparent), transparent 55%),
    radial-gradient(circle at bottom right, color-mix(in srgb, var(--el-color-primary) 18%, transparent), transparent 55%),
    var(--el-bg-color-page);
}
</style>