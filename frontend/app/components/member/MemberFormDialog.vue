<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="mode === 'create' ? t('members.form.title.create') : t('members.form.title.edit')"
    class="w-full max-w-3xl m-4"
  >
    <div v-if="mode === 'create' || member" class="space-y-6">
      <!-- What is missing or wrong, after "Save" - each name jumps to its field -->
      <div
        v-if="showSummary"
        role="alert"
        data-testid="member-form-error-summary"
        class="rounded border border-l-4 border-solid border-[--el-color-danger] bg-surface-section p-3 text-sm text-text-color"
      >
        <p class="font-semibold">{{ t('members.form.errors.summary', { count: invalidFields.length }, invalidFields.length) }}</p>
        <ul class="mt-1 flex flex-wrap gap-x-3 gap-y-1 list-none p-0 m-0">
          <li v-for="field in invalidFields" :key="field">
            <button
              type="button"
              class="cursor-pointer border-none bg-transparent p-0 text-sm text-text-color underline hover:text-primary focus-visible:outline-2"
              @click="focusField(field)"
            >
              {{ t(memberFieldLabelKey(field)) }}
            </button>
          </li>
        </ul>
      </div>

      <!-- Personal Info -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.personalInfo') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label :for="fieldId('membershipNumber')" class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipNumber') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.membershipNumber"
              v-bind="fieldAttrs('membershipNumber')"
              :placeholder="mode === 'create' ? t('members.form.membershipNumber.placeholderAuto') : t('members.form.membershipNumber.placeholderExample')"
              class="w-full"
              :class="{ 'is-error': errors.membershipNumber }"
            />
            <small v-if="errors.membershipNumber" :id="errorId('membershipNumber')" class="text-[--el-color-danger]">{{ errors.membershipNumber }}</small>
            <small v-else-if="mode === 'create'" class="text-text-muted">{{ t('members.form.membershipNumber.hint') }}</small>
          </div>
          <div>
            <label :for="fieldId('firstName')" class="block text-sm font-semibold mb-2">{{ t('members.fields.firstName') }} *</label>
            <el-input
              v-model="form.firstName"
              v-bind="fieldAttrs('firstName')"
              :placeholder="t('members.fields.firstName')"
              class="w-full"
              :class="{ 'is-error': errors.firstName }"
            />
            <small v-if="errors.firstName" :id="errorId('firstName')" class="text-[--el-color-danger]">{{ errors.firstName }}</small>
          </div>
          <div>
            <label :for="fieldId('lastName')" class="block text-sm font-semibold mb-2">{{ t('members.fields.lastName') }} *</label>
            <el-input
              v-model="form.lastName"
              v-bind="fieldAttrs('lastName')"
              :placeholder="t('members.fields.lastName')"
              class="w-full"
              :class="{ 'is-error': errors.lastName }"
            />
            <small v-if="errors.lastName" :id="errorId('lastName')" class="text-[--el-color-danger]">{{ errors.lastName }}</small>
          </div>
          <div>
            <label :for="fieldId('birthDate')" class="block text-sm font-semibold mb-2">{{ t('members.fields.birthDate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.birthDate"
              v-bind="fieldAttrs('birthDate')"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.birthDate }"
            />
            <small v-if="errors.birthDate" :id="errorId('birthDate')" class="text-[--el-color-danger]">{{ errors.birthDate }}</small>
          </div>
          <div>
            <label :for="fieldId('faculty')" class="block text-sm font-semibold mb-2">{{ t('members.fields.faculty') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.faculty"
              v-bind="fieldAttrs('faculty')"
              :placeholder="t('members.fields.faculty')"
              class="w-full"
              :class="{ 'is-error': errors.faculty }"
            />
            <small v-if="errors.faculty" :id="errorId('faculty')" class="text-[--el-color-danger]">{{ errors.faculty }}</small>
          </div>
          <div>
            <label :for="fieldId('studentId')" class="block text-sm font-semibold mb-2">{{ t('members.fields.studentId') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.studentId"
              v-bind="fieldAttrs('studentId')"
              :placeholder="t('members.fields.studentId')"
              class="w-full"
              :class="{ 'is-error': errors.studentId }"
            />
            <small v-if="errors.studentId" :id="errorId('studentId')" class="text-[--el-color-danger]">{{ errors.studentId }}</small>
          </div>
        </div>
      </div>

      <!-- Address -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.address') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <label :for="fieldId('street')" class="block text-sm font-semibold mb-2">{{ t('members.fields.street') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.street"
              v-bind="fieldAttrs('street')"
              :placeholder="t('members.fields.street')"
              class="w-full"
              :class="{ 'is-error': errors.street }"
            />
            <small v-if="errors.street" :id="errorId('street')" class="text-[--el-color-danger]">{{ errors.street }}</small>
          </div>
          <div>
            <label :for="fieldId('houseNumber')" class="block text-sm font-semibold mb-2">{{ t('members.fields.houseNumber') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.houseNumber"
              v-bind="fieldAttrs('houseNumber')"
              :placeholder="t('members.fields.houseNumber')"
              class="w-full"
              :class="{ 'is-error': errors.houseNumber }"
            />
            <small v-if="errors.houseNumber" :id="errorId('houseNumber')" class="text-[--el-color-danger]">{{ errors.houseNumber }}</small>
          </div>
          <div>
            <label :for="fieldId('postalCode')" class="block text-sm font-semibold mb-2">{{ t('members.fields.postalCode') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.postalCode"
              v-bind="fieldAttrs('postalCode')"
              :placeholder="t('members.fields.postalCode')"
              class="w-full"
              :class="{ 'is-error': errors.postalCode }"
            />
            <small v-if="errors.postalCode" :id="errorId('postalCode')" class="text-[--el-color-danger]">{{ errors.postalCode }}</small>
          </div>
          <div class="col-span-2">
            <label :for="fieldId('city')" class="block text-sm font-semibold mb-2">{{ t('members.fields.city') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.city"
              v-bind="fieldAttrs('city')"
              :placeholder="t('members.fields.city')"
              class="w-full"
              :class="{ 'is-error': errors.city }"
            />
            <small v-if="errors.city" :id="errorId('city')" class="text-[--el-color-danger]">{{ errors.city }}</small>
          </div>
          <div>
            <label :for="fieldId('country')" class="block text-sm font-semibold mb-2">{{ t('members.fields.country') }}</label>
            <el-input
              v-model="form.country"
              v-bind="fieldAttrs('country')"
              :placeholder="t('members.form.countryPlaceholder')"
              maxlength="2"
              class="w-full"
              :class="{ 'is-error': errors.country }"
              @input="form.country = String($event).toUpperCase()"
            />
            <small v-if="errors.country" :id="errorId('country')" class="text-[--el-color-danger]">{{ errors.country }}</small>
            <small v-else class="block text-text-muted">{{ t('members.form.countryHint') }}</small>
          </div>
        </div>
      </div>

      <!-- Contact -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.contact') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label :for="fieldId('phoneLandline')" class="block text-sm font-semibold mb-2">{{ t('members.fields.phoneLandline') }}</label>
            <div class="flex gap-2">
              <el-input
                v-model="form.phoneLandline"
                v-bind="fieldAttrs('phoneLandline')"
                placeholder="+49 123 456789"
                class="w-full"
                :class="{ 'is-error': errors.phoneLandline }"
                @blur="validateOnBlur('phoneLandline')"
              />
              <el-button
                v-if="phoneSuggestions.phoneLandline"
                type="info"
                text
                :icon="IconLightbulb"
                :title="t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneLandline })"
                @click="applyPhoneSuggestion('phoneLandline')"
              />
            </div>
            <small v-if="errors.phoneLandline" :id="errorId('phoneLandline')" class="text-[--el-color-danger]">{{ errors.phoneLandline }}</small>
            <small v-if="phoneSuggestions.phoneLandline" class="block text-blue-600 dark:text-blue-400">
              {{ t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneLandline }) }}
            </small>
            <small v-if="!errors.phoneLandline && !phoneSuggestions.phoneLandline && mode === 'create'" class="text-text-muted">{{ t('members.form.phoneHint.createLandline') }}</small>
          </div>
          <div>
            <label :for="fieldId('phoneMobile')" class="block text-sm font-semibold mb-2">{{ t('members.fields.phoneMobile') }}</label>
            <div class="flex gap-2">
              <el-input
                v-model="form.phoneMobile"
                v-bind="fieldAttrs('phoneMobile')"
                placeholder="+49 123 456789"
                class="w-full"
                :class="{ 'is-error': errors.phoneMobile }"
                @blur="validateOnBlur('phoneMobile')"
              />
              <el-button
                v-if="phoneSuggestions.phoneMobile"
                type="info"
                text
                :icon="IconLightbulb"
                :title="t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneMobile })"
                @click="applyPhoneSuggestion('phoneMobile')"
              />
            </div>
            <small v-if="errors.phoneMobile" :id="errorId('phoneMobile')" class="text-[--el-color-danger]">{{ errors.phoneMobile }}</small>
            <small v-if="phoneSuggestions.phoneMobile" class="block text-blue-600 dark:text-blue-400">
              {{ t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneMobile }) }}
            </small>
            <small v-if="!errors.phoneMobile && !phoneSuggestions.phoneMobile && mode === 'create'" class="text-text-muted">{{ t('members.form.phoneHint.createMobile') }}</small>
          </div>
          <div>
            <label :for="fieldId('emailUniversity')" class="block text-sm font-semibold mb-2">{{ t('members.fields.emailUniversity') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.emailUniversity"
              v-bind="fieldAttrs('emailUniversity')"
              type="email"
              :placeholder="t('members.fields.emailUniversity')"
              class="w-full"
              :class="{ 'is-error': errors.emailUniversity }"
              @blur="validateOnBlur('emailUniversity')"
            />
            <small v-if="errors.emailUniversity" :id="errorId('emailUniversity')" class="text-[--el-color-danger]">{{ errors.emailUniversity }}</small>
          </div>
          <div>
            <label :for="fieldId('emailPrivate')" class="block text-sm font-semibold mb-2">{{ t('members.fields.emailPrivate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.emailPrivate"
              v-bind="fieldAttrs('emailPrivate')"
              type="email"
              :placeholder="t('members.fields.emailPrivate')"
              class="w-full"
              :class="{ 'is-error': errors.emailPrivate }"
              @blur="validateOnBlur('emailPrivate')"
            />
            <small v-if="errors.emailPrivate" :id="errorId('emailPrivate')" class="text-[--el-color-danger]">{{ errors.emailPrivate }}</small>
          </div>
        </div>
      </div>

      <!-- Membership -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.membership') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label :for="fieldId('membershipType')" class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipType') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-select
              v-model="form.membershipType"
              v-bind="fieldAttrs('membershipType')"
              :placeholder="t('members.form.membershipType.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.membershipType }"
            >
              <el-option
                v-for="option in membershipTypeOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
            <small v-if="errors.membershipType" :id="errorId('membershipType')" class="text-[--el-color-danger]">{{ errors.membershipType }}</small>
          </div>
          <div>
            <label :for="fieldId('membershipStartDate')" class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipStartDate') }} *</label>
            <el-input
              v-model="form.membershipStartDate"
              v-bind="fieldAttrs('membershipStartDate')"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.membershipStartDate }"
            />
            <small v-if="errors.membershipStartDate" :id="errorId('membershipStartDate')" class="text-[--el-color-danger]">{{ errors.membershipStartDate }}</small>
          </div>
          <div v-if="mode === 'edit'">
            <label :for="fieldId('membershipEndDate')" class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipEndDate') }}</label>
            <el-input
              v-model="form.membershipEndDate"
              v-bind="fieldAttrs('membershipEndDate')"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.membershipEndDate }"
            />
            <small v-if="errors.membershipEndDate" :id="errorId('membershipEndDate')" class="text-[--el-color-danger]">{{ errors.membershipEndDate }}</small>
          </div>
        </div>
        <div class="flex gap-6 mt-4">
          <div class="flex items-center gap-2">
            <el-checkbox
              id="honorary"
              v-model="form.isHonoraryMember"
            />
            <label for="honorary" class="text-sm font-semibold cursor-pointer">{{ t('members.fields.isHonoraryMember') }}</label>
          </div>
          <div class="flex items-center gap-2">
            <el-checkbox
              :id="mode === 'create' ? 'payment' : 'edit-payment'"
              v-model="form.payment"
            />
            <label :for="mode === 'create' ? 'payment' : 'edit-payment'" class="text-sm font-semibold cursor-pointer">{{ t('members.fields.payment') }}</label>
          </div>
        </div>
      </div>

      <!-- Application -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.application') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label :for="fieldId('applicationSignaturePlace')" class="block text-sm font-semibold mb-2">{{ t('members.fields.applicationSignaturePlace') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.applicationSignaturePlace"
              v-bind="fieldAttrs('applicationSignaturePlace')"
              :placeholder="t('members.fields.applicationSignaturePlace')"
              class="w-full"
              :class="{ 'is-error': errors.applicationSignaturePlace }"
            />
            <small v-if="errors.applicationSignaturePlace" :id="errorId('applicationSignaturePlace')" class="text-[--el-color-danger]">{{ errors.applicationSignaturePlace }}</small>
          </div>
          <div>
            <label :for="fieldId('applicationSignatureDate')" class="block text-sm font-semibold mb-2">{{ t('members.fields.applicationSignatureDate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.applicationSignatureDate"
              v-bind="fieldAttrs('applicationSignatureDate')"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.applicationSignatureDate }"
            />
            <small v-if="errors.applicationSignatureDate" :id="errorId('applicationSignatureDate')" class="text-[--el-color-danger]">{{ errors.applicationSignatureDate }}</small>
          </div>
        </div>
      </div>

      <!-- Banking -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.banking') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <span :id="fieldId('paymentMethod')" class="block text-sm font-semibold mb-2">{{ t('members.fields.paymentMethod') }}{{ mode === 'create' ? ' *' : '' }}</span>
            <el-radio-group
              v-model="form.paymentMethod"
              :aria-labelledby="fieldId('paymentMethod')"
              :aria-invalid="errors.paymentMethod ? 'true' : undefined"
              :aria-describedby="errors.paymentMethod ? errorId('paymentMethod') : undefined"
            >
              <el-radio value="direct_debit">{{ t('members.form.paymentMethod.options.direct_debit') }}</el-radio>
              <!-- The API refuses this to non-board users while bank details are stored -->
              <el-radio value="transfer" :disabled="!canEditBank && !!member?.ibanMasked">{{ t('members.form.paymentMethod.options.transfer') }}</el-radio>
            </el-radio-group>
            <small v-if="errors.paymentMethod" :id="errorId('paymentMethod')" class="block text-[--el-color-danger]">{{ errors.paymentMethod }}</small>
            <small v-else-if="byTransfer && mode === 'edit' && member?.ibanMasked" class="block text-[--el-color-warning]">
              {{ t('members.form.paymentMethod.transferRemovesStored', { iban: member.ibanMasked }) }}
            </small>
            <small v-else-if="byTransfer" class="block text-text-muted">{{ t('members.form.paymentMethod.transferHint') }}</small>
          </div>
          <div v-if="!byTransfer" class="col-span-2">
            <label :for="fieldId('sepaMandateSignedOn')" class="block text-sm font-semibold mb-2">{{ t('members.fields.sepaMandateSignedOn') }}</label>
            <el-input
              v-model="form.sepaMandateSignedOn"
              v-bind="fieldAttrs('sepaMandateSignedOn')"
              type="date"
              class="w-full"
              :disabled="!canEditBank"
              :min="SEPA_DD_START"
              :class="{ 'is-error': errors.sepaMandateSignedOn }"
            />
            <small v-if="errors.sepaMandateSignedOn" :id="errorId('sepaMandateSignedOn')" class="text-[--el-color-danger]">{{ errors.sepaMandateSignedOn }}</small>
            <small v-else class="block text-text-muted">{{ mandateHint }}</small>
          </div>
          <small v-if="!byTransfer && !canEditBank" class="col-span-2 text-text-muted">{{ t('members.form.paymentMethod.boardOnly') }}</small>
          <template v-if="!byTransfer && canEditBank">
            <div class="col-span-2">
              <label :for="fieldId('accountHolder')" class="block text-sm font-semibold mb-2">{{ t('members.fields.accountHolder') }}{{ mode === 'create' ? ' *' : '' }}</label>
              <el-input
                v-model="form.accountHolder"
                v-bind="fieldAttrs('accountHolder')"
                :placeholder="t('members.fields.accountHolder')"
                class="w-full"
                :class="{ 'is-error': errors.accountHolder }"
              />
              <small v-if="errors.accountHolder" :id="errorId('accountHolder')" class="text-[--el-color-danger]">{{ errors.accountHolder }}</small>
            </div>
            <div class="col-span-2">
              <label :for="fieldId('iban')" class="block text-sm font-semibold mb-2">{{ t('members.fields.iban') }}{{ mode === 'create' ? ' *' : '' }}</label>
              <el-input
                v-model="form.iban"
                v-bind="fieldAttrs('iban')"
                :placeholder="t('members.form.iban.placeholder')"
                class="w-full"
                :class="{ 'is-error': errors.iban }"
                @blur="validateOnBlur('iban')"
              />
              <small v-if="errors.iban" :id="errorId('iban')" class="text-[--el-color-danger]">{{ errors.iban }}</small>
              <small v-else-if="mode === 'edit' && member?.ibanMasked" class="text-text-muted">
                {{ t('members.form.iban.stored', { iban: member.ibanMasked }) }}
              </small>
              <el-checkbox
                v-if="mode === 'edit' && member?.ibanMasked"
                v-model="removeBankDetails"
                class="mt-1"
                :label="t('members.form.iban.remove')"
              />
            </div>
            <div class="col-span-2">
              <label :for="fieldId('bic')" class="block text-sm font-semibold mb-2">{{ t('members.fields.bic') }}{{ mode === 'create' ? ' *' : '' }}</label>
              <el-input
                v-model="form.bic"
                v-bind="fieldAttrs('bic')"
                :placeholder="t('members.form.bic.placeholder')"
                class="w-full"
                :class="{ 'is-error': errors.bic }"
              />
              <small v-if="errors.bic" :id="errorId('bic')" class="text-[--el-color-danger]">{{ errors.bic }}</small>
            </div>
          </template>
        </div>
      </div>

      <!-- Application Fields (create only) -->
      <div v-if="mode === 'create'">
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.applicationDetails') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label :for="fieldId('courseId')" class="block text-sm font-semibold mb-2">{{ t('members.fields.courseId') }}{{ isStudent ? ' *' : '' }}</label>
            <el-select
              v-model="form.courseId"
              v-bind="fieldAttrs('courseId')"
              :placeholder="t('members.form.course.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.courseId }"
              filterable
              clearable
            >
              <el-option-group v-for="g in courseGroups" :key="g.university" :label="g.university || t('application.courseOtherGroup')">
                <el-option v-for="course in g.courses" :key="course.id" :label="course.name" :value="course.id" />
              </el-option-group>
              <el-option :label="t('application.courseOther')" :value="OTHER_COURSE" />
            </el-select>
            <small v-if="errors.courseId" :id="errorId('courseId')" class="text-[--el-color-danger]">{{ errors.courseId }}</small>
          </div>
          <div v-if="form.courseId === OTHER_COURSE">
            <label :for="fieldId('courseOther')" class="block text-sm font-semibold mb-2">{{ t('members.fields.courseOther') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.courseOther"
              v-bind="fieldAttrs('courseOther')"
              maxlength="255"
              class="w-full"
              :class="{ 'is-error': errors.courseOther }"
            />
            <small v-if="errors.courseOther" :id="errorId('courseOther')" class="text-[--el-color-danger]">{{ errors.courseOther }}</small>
          </div>
          <div>
            <label :for="fieldId('degree')" class="block text-sm font-semibold mb-2">{{ t('members.fields.degree') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.degree"
              v-bind="fieldAttrs('degree')"
              :placeholder="t('members.form.degree.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.degree }"
            />
            <small v-if="errors.degree" :id="errorId('degree')" class="text-[--el-color-danger]">{{ errors.degree }}</small>
          </div>
          <div>
            <label :for="fieldId('semester')" class="block text-sm font-semibold mb-2">{{ t('members.fields.semester') }}</label>
            <el-input-number
              v-model="form.semester"
              v-bind="fieldAttrs('semester')"
              placeholder="0"
              class="w-full"
            />
          </div>
          <div>
            <label :for="fieldId('fields')" class="block text-sm font-semibold mb-2">{{ t('members.fields.fieldsMultiselect') }}{{ isStudent ? ' *' : '' }}</label>
            <el-select
              v-model="form.fields"
              v-bind="fieldAttrs('fields')"
              multiple
              :placeholder="t('members.form.fieldsMultiselect.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.fields }"
            >
              <el-option
                v-for="field in fields"
                :key="field.id"
                :label="field.name"
                :value="field.id"
              />
            </el-select>
            <small v-if="errors.fields" :id="errorId('fields')" class="text-[--el-color-danger]">{{ errors.fields }}</small>
          </div>
        </div>
      </div>

      <!-- Status Flags (create only) -->
      <div v-if="mode === 'create'">
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.memberStatus') }}</h3>
        <div class="space-y-3">
          <div class="flex items-center gap-3">
            <el-checkbox
              id="messaged"
              v-model="form.messaged"
            />
            <label for="messaged">{{ t('members.fields.messaged') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="talkedTo"
              v-model="form.talkedTo"
            />
            <label for="talkedTo">{{ t('members.fields.talkedTo') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="briefedAboutClub"
              v-model="form.briefedAboutClub"
            />
            <label for="briefedAboutClub">{{ t('members.fields.briefedAboutClub') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="briefedAboutSecurity"
              v-model="form.briefedAboutSecurity"
            />
            <label for="briefedAboutSecurity">{{ t('members.fields.briefedAboutSecurity') }}</label>
          </div>
        </div>
      </div>

      <!-- The applicant gives the consent; the board can only record its withdrawal -->
      <div v-if="mode === 'edit' && canEditBank && member?.publicationConsentAt" class="flex items-center gap-3">
        <el-checkbox id="withdrawPublication" v-model="withdrawPublication" />
        <label for="withdrawPublication">{{ t('members.fields.publicationConsentWithdraw') }}</label>
      </div>

      <!-- Notes -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.notes') }}</h3>
        <el-input
          v-model="form.notes"
          type="textarea"
          :placeholder="t('members.form.notes.placeholder')"
          :rows="4"
          class="w-full"
        />
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="primary" :icon="IconCheck" :loading="loading" @click="handleSubmit">
        {{ mode === 'create' ? t('common.actions.create') : t('common.actions.save') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import type { Member, MemberCreate, MemberUpdate } from '~/types/member'
import {
  MEMBER_FORM_FIELDS,
  SEPA_DD_START,
  isValidMemberPhone,
  memberFieldLabelKey,
  memberFormFields,
  validateMemberForm,
  type MemberFieldIssue,
  type MemberFormField,
} from '~/utils/memberValidation'

const { t } = useI18n()
// Bank details are the board's: leaders neither see nor send those fields
const canEditBank = computed(() => useUserStore().isBoard)
const { suggestPhoneNumber, ibanErrorKey } = useFormValidation()

type Props = {
  visible?: boolean
  mode: 'create' | 'edit'
  member?: Member | null
  loading?: boolean
  /** What the backend refused (a 400), already mapped onto the fields */
  serverIssues?: MemberFieldIssue[] | null
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'save', data: MemberCreate | MemberUpdate): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  member: null,
  loading: false,
  serverIssues: null,
})
const emit = defineEmits<Emits>()
const { $api } = useNuxtApp()
const coursesAndFieldsStore = useCoursesAndFieldsStore()
const logger = useLogger('MemberFormDialog')

// Editing: an empty IBAN field means "keep what is stored", so removing a
// bank account needs its own switch
const removeBankDetails = ref(false)
const withdrawPublication = ref(false)
// Paying by transfer: the bank fields are hidden and nothing of them is sent
const byTransfer = computed(() => form.paymentMethod === 'transfer')
const mandateHint = computed(() =>
  props.mode === 'edit' && props.member?.sepaMandateDateSource
    ? t(`members.form.sepaMandate.source.${props.member.sepaMandateDateSource}`)
    : t('members.form.sepaMandate.defaultHint')
)


const membershipTypeOptions = computed(() => [
  { label: t('members.form.membershipType.options.regular'), value: 'regular' },
  { label: t('members.form.membershipType.options.supporting'), value: 'supporting' },
])

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

// Use computed to always get the latest courses and fields from store
// Courses that were retired stay on existing records but aren't offered
const courseGroups = computed(() => groupCourses(coursesAndFieldsStore.courses.filter((c) => c.active)))
const fields = computed(() => coursesAndFieldsStore.fields)

// Student-specific fields (faculty, student ID, course, degree, fields, university
// email) are only mandatory when creating a regular (student) member. Supporting/
// honorary members - e.g. professors - often have none of these, and editing an
// existing member never enforces these as required.
const isStudent = computed(() => props.mode === 'create' && form.membershipType === 'regular')

const form = reactive<any>({
  membershipNumber: '',
  firstName: '',
  lastName: '',
  birthDate: null,
  faculty: '',
  studentId: '',
  street: '',
  houseNumber: '',
  postalCode: '',
  city: '',
  country: props.mode === 'create' ? 'DE' : '',
  phoneLandline: '',
  phoneMobile: '',
  emailUniversity: '',
  emailPrivate: '',
  membershipType: 'regular',
  isHonoraryMember: false,
  payment: true,
  paymentMethod: 'direct_debit',
  sepaMandateSignedOn: '',
  membershipStartDate: props.mode === 'create' ? todayIso() : '',
  membershipEndDate: null,
  applicationSignaturePlace: '',
  applicationSignatureDate: props.mode === 'create' ? todayIso() : null,
  accountHolder: '',
  iban: '',
  bic: '',
  notes: '',
  courseId: null,
  courseOther: '',
  degree: '',
  semester: null,
  messaged: false,
  talkedTo: false,
  briefedAboutClub: false,
  briefedAboutSecurity: false,
  fields: [],
})

// Errors found here, and errors the backend sent back. A server error stays
// until its field is changed; a client error is recomputed on every change
// once "Save" has been pressed.
const clientErrors = reactive<Partial<Record<MemberFormField, string>>>({})
const serverErrors = reactive<Partial<Record<MemberFormField, string>>>({})
const attempted = ref(false)

const errors = computed<Partial<Record<MemberFormField, string>>>(() =>
  Object.fromEntries(
    MEMBER_FORM_FIELDS.map((field) => [field, clientErrors[field] || serverErrors[field] || ''])
  )
)

/** The fields with an error, top to bottom */
const invalidFields = computed(() => memberFormFields(props.mode).filter((field) => errors.value[field]))
const showSummary = computed(() => attempted.value && invalidFields.value.length > 0)

const fieldId = (field: MemberFormField): string => `member-form-${field}`
const errorId = (field: MemberFormField): string => `member-form-${field}-error`

/** id, aria-invalid and aria-describedby for a field's control */
const fieldAttrs = (field: MemberFormField): Record<string, string | undefined> => ({
  id: fieldId(field),
  'aria-invalid': errors.value[field] ? 'true' : undefined,
  'aria-describedby': errors.value[field] ? errorId(field) : undefined,
})

const issueText = (issue: MemberFieldIssue): string =>
  t(issue.key, { field: t(memberFieldLabelKey(issue.field)), ...issue.params })

const currentIssues = (): MemberFieldIssue[] =>
  validateMemberForm(form, {
    mode: props.mode,
    removeBankDetails: removeBankDetails.value,
    bankDetails: canEditBank.value,
    ibanErrorKey,
  })

const showClientIssues = (issues: MemberFieldIssue[]): void => {
  for (const field of MEMBER_FORM_FIELDS) clientErrors[field] = ''
  for (const issue of issues) clientErrors[issue.field] = issueText(issue)
}

const focusField = async (field: MemberFormField): Promise<void> => {
  await nextTick()
  const element = document.getElementById(fieldId(field))
  if (!element) return
  element.scrollIntoView({ block: 'center' })
  element.focus({ preventScroll: true })
}

// A German number typed without the country code gets a one-click fix -
// shown from the start, as members imported from CSV often have one
const phoneSuggestions = computed<Record<'phoneLandline' | 'phoneMobile', string | null>>(() => {
  const suggestionFor = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() && !isValidMemberPhone(value) ? suggestPhoneNumber(value.trim()) : null
  return {
    phoneLandline: suggestionFor(form.phoneLandline),
    phoneMobile: suggestionFor(form.phoneMobile),
  }
})

// Create mode: fetch next membership number and courses/fields when dialog opens.
// The page mounts the dialog already visible (v-if), so the watcher has to run immediately.
watch(visible, async (isVisible) => {
  if (props.mode !== 'create' || !isVisible) return

  try {
    const numberResult = await $api<{ nextMembershipNumber?: string }>('/members/next-number')
    if (numberResult?.nextMembershipNumber) {
      form.membershipNumber = numberResult.nextMembershipNumber
    }

    // Load courses and fields if not already loaded
    if (coursesAndFieldsStore.courses.length === 0 || coursesAndFieldsStore.fields.length === 0) {
      await coursesAndFieldsStore.fetchFieldsAndCourses()
    }
  } catch (err) {
    logger.error('Failed to fetch courses and fields', err)
  }
}, { immediate: true })

// Edit mode: initialize form whenever the member to edit changes
watch(
  () => props.member,
  (newMember) => {
    if (props.mode !== 'edit' || !newMember) return

    form.membershipNumber = newMember.membershipNumber || ''
    form.firstName = newMember.firstName
    form.lastName = newMember.lastName
    form.birthDate = newMember.birthDate || null
    form.faculty = newMember.faculty || ''
    form.studentId = newMember.studentId || ''
    form.street = newMember.street || ''
    form.houseNumber = newMember.houseNumber || ''
    form.postalCode = newMember.postalCode || ''
    form.city = newMember.city || ''
    form.country = newMember.country || ''
    form.phoneLandline = newMember.phoneLandline || ''
    form.phoneMobile = newMember.phoneMobile || ''
    form.emailUniversity = newMember.emailUniversity || ''
    form.emailPrivate = newMember.emailPrivate || ''
    form.membershipType = newMember.membershipType
    form.isHonoraryMember = newMember.isHonoraryMember
    form.payment = newMember.payment ?? true
    form.paymentMethod = newMember.paymentMethod ?? 'direct_debit'
    form.sepaMandateSignedOn = newMember.sepaMandateSignedOn || ''
    form.membershipStartDate = newMember.membershipStartDate
    form.membershipEndDate = newMember.membershipEndDate || null
    form.applicationSignaturePlace = newMember.applicationSignaturePlace || ''
    form.applicationSignatureDate = newMember.applicationSignatureDate || null
    form.accountHolder = newMember.accountHolder || ''
    // The API only returns the masked IBAN, so the field starts empty and
    // an untouched form must not overwrite what is stored
    form.iban = ''
    form.bic = newMember.bic || ''
    removeBankDetails.value = false
    withdrawPublication.value = false
    form.notes = newMember.notes || ''
  },
  { immediate: true }
)

// Once "Save" has been pressed, errors follow the input: fixed ones go away
watch([form, removeBankDetails], () => {
  if (attempted.value) showClientIssues(currentIssues())
}, { deep: true })

// A server error belongs to the value it was about; changing it clears it
watch(
  () => MEMBER_FORM_FIELDS.map((field) => form[field]),
  (now, before) => {
    MEMBER_FORM_FIELDS.forEach((field, i) => {
      if (now[i] !== before[i]) serverErrors[field] = ''
    })
  }
)

// The backend refused the data: show its errors at their fields
watch(
  () => props.serverIssues,
  (issues) => {
    for (const field of MEMBER_FORM_FIELDS) serverErrors[field] = ''
    if (!issues?.length) return
    for (const issue of issues) serverErrors[issue.field] = issueText(issue)
    attempted.value = true
    const first = invalidFields.value[0]
    if (first) void focusField(first)
  }
)

/**
 * Before the first "Save" only the format of what was typed is checked on
 * leaving a field - a required field left empty is not an error yet
 */
const validateOnBlur = (field: MemberFormField): void => {
  if (attempted.value) return
  const value = form[field]
  const issue = typeof value === 'string' && value.trim()
    ? currentIssues().find((i) => i.field === field)
    : undefined
  if (issue) {
    clientErrors[field] = issueText(issue)
  } else {
    clientErrors[field] = ''
  }
}

/**
 * Apply phone number suggestion
 */
const applyPhoneSuggestion = (fieldName: 'phoneMobile' | 'phoneLandline'): void => {
  const suggestion = phoneSuggestions.value[fieldName]
  if (suggestion) {
    form[fieldName] = suggestion
    clientErrors[fieldName] = ''
  }
}

const handleSubmit = (): void => {
  attempted.value = true
  const issues = currentIssues()
  showClientIssues(issues)
  // Errors the backend sent are shown until their field changes, but don't
  // block sending again - only the backend can say whether they still hold
  if (issues.length > 0) {
    const first = issues[0]
    if (first) void focusField(first.field)
    return
  }

  if (props.mode === 'create') {
    const data: MemberCreate = {
      membershipNumber: form.membershipNumber || null,
      firstName: form.firstName,
      lastName: form.lastName,
      birthDate: form.birthDate || null,
      faculty: form.faculty || null,
      studentId: form.studentId || null,
      street: form.street || null,
      houseNumber: form.houseNumber || null,
      postalCode: form.postalCode || null,
      city: form.city || null,
      country: form.country || null,
      phoneLandline: form.phoneLandline || null,
      phoneMobile: form.phoneMobile || null,
      emailUniversity: form.emailUniversity || null,
      emailPrivate: form.emailPrivate || null,
      membershipType: form.membershipType,
      isHonoraryMember: form.isHonoraryMember,
      payment: form.payment,
      paymentMethod: form.paymentMethod,
      // Empty: the backend takes the entry date
      ...(canEditBank.value && !byTransfer.value && form.sepaMandateSignedOn ? { sepaMandateSignedOn: form.sepaMandateSignedOn } : {}),
      membershipStartDate: form.membershipStartDate,
      applicationSignaturePlace: form.applicationSignaturePlace || null,
      applicationSignatureDate: form.applicationSignatureDate || null,
      ...(canEditBank.value
        ? {
            accountHolder: byTransfer.value ? null : form.accountHolder || null,
            iban: byTransfer.value ? null : form.iban || null,
            bic: byTransfer.value ? null : form.bic || null,
          }
        : {}),
      notes: form.notes || null,
      courseId: form.courseId || null,
      courseOther: form.courseId === OTHER_COURSE ? form.courseOther.trim() || null : null,
      degree: form.degree || null,
      semester: typeof form.semester === 'number' ? form.semester : undefined,
      messaged: form.messaged || false,
      talkedTo: form.talkedTo || false,
      briefedAboutClub: form.briefedAboutClub || false,
      briefedAboutSecurity: form.briefedAboutSecurity || false,
      fields: form.fields || [],
    }
    emit('save', data)
  } else {
    const update: MemberUpdate = {
      firstName: form.firstName,
      lastName: form.lastName,
      birthDate: form.birthDate || null,
      faculty: form.faculty || null,
      studentId: form.studentId || null,
      street: form.street || null,
      houseNumber: form.houseNumber || null,
      postalCode: form.postalCode || null,
      city: form.city || null,
      country: form.country || null,
      phoneLandline: form.phoneLandline || null,
      phoneMobile: form.phoneMobile || null,
      emailUniversity: form.emailUniversity || null,
      emailPrivate: form.emailPrivate || null,
      membershipType: form.membershipType,
      isHonoraryMember: form.isHonoraryMember,
      payment: form.payment,
      paymentMethod: form.paymentMethod,
      // Only a changed date goes out, so the audit log names the field only when it was edited
      ...(canEditBank.value && !byTransfer.value && (form.sepaMandateSignedOn || null) !== (props.member?.sepaMandateSignedOn ?? null)
        ? { sepaMandateSignedOn: form.sepaMandateSignedOn || null }
        : {}),
      membershipStartDate: form.membershipStartDate,
      membershipEndDate: form.membershipEndDate || null,
      applicationSignaturePlace: form.applicationSignaturePlace || null,
      applicationSignatureDate: form.applicationSignatureDate || null,
      // Paying by transfer: whatever is stored is deleted (the backend does
      // the same). Otherwise an empty IBAN field means "keep what is stored" -
      // the form never sees the real IBAN, so it can't send it back
      ...(byTransfer.value
        ? { accountHolder: null, iban: null, bic: null }
        : !canEditBank.value
          ? {}
          : {
            accountHolder: form.accountHolder || null,
            ...(removeBankDetails.value ? { iban: null, bic: null } : {}),
            ...(!removeBankDetails.value && form.iban ? { iban: form.iban } : {}),
            ...(!removeBankDetails.value && form.bic ? { bic: form.bic } : {}),
          }),
      notes: form.notes || null,
      ...(withdrawPublication.value ? { publicationConsentAt: null } : {}),
    }
    emit('save', update)
  }

  // The dialog stays open until the page has saved: if the backend refuses,
  // its errors land on the fields instead of the input being lost
}
</script>
