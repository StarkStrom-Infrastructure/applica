/**
 * Composable for common form validation utilities
 * Provides reusable validation functions for form fields
 * 
 * Usage:
 * const { isValidEmail, isValidPhone, isValidIban } = useFormValidation()
 */

import { validateIBAN } from 'ngx-iban-validator'

type FormValidation = {
  isValidEmail: (email: string) => boolean
  isValidPhone: (phone: string) => boolean
  suggestPhoneNumber: (phone: string) => string | null
  validateIbanFormat: (iban: string) => { valid: boolean; error?: string }
  validateEmail: (email: string, required?: boolean) => string
  validatePhone: (phone: string, required?: boolean) => string
}

export const useFormValidation = (): FormValidation => {
  const { t } = useI18n()

  /**
   * Validates email format
   * Supports standard email patterns
   */
  const isValidEmail = (email: string): boolean => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  }

  /**
   * Validates international phone format
   * Requires a leading + followed by at least 8 digits (with allowed formatting)
   */
  const isValidPhone = (phone: string): boolean => {
    return /^\+\d[\d\s\-()]+$/.test(phone) && phone.replace(/\D/g, '').length >= 8
  }

  /**
   * Suggest a corrected phone number format for common German-number typos
   * Examples: 15112345678 -> +4915112345678, 015112345678 -> +4915112345678
   */
  const suggestPhoneNumber = (phone: string): string | null => {
    if (!phone) return null

    const digits = phone.replace(/\D/g, '')
    if (!digits) return null

    // Already valid
    if (isValidPhone(phone)) return null

    // Replace leading 0 with +49
    if (digits.startsWith('0')) {
      const suggested = '+49' + digits.substring(1)
      return isValidPhone(suggested) ? suggested : null
    }

    // Add +49 prefix if it starts with German area codes (starts with 1-9)
    if (digits.match(/^[1-9]/)) {
      const suggested = '+49' + digits
      return isValidPhone(suggested) ? suggested : null
    }

    // If starts with 49, prepend +
    if (digits.startsWith('49')) {
      const suggested = '+' + digits
      return isValidPhone(suggested) ? suggested : null
    }

    return null
  }

  /**
   * Validates IBAN format using ngx-iban-validator
   * Returns detailed error information
   */
  const validateIbanFormat = (iban: string): { valid: boolean; error?: string } => {
    if (!iban?.trim()) {
      return { valid: false, error: t('validation.iban.required') }
    }

    const validation = validateIBAN(iban)
    if (validation !== null && validation.ibanInvalid) {
      if (validation.error?.countryUnsupported) {
        return { valid: false, error: t('validation.iban.countryUnsupported') }
      }
      if (validation.error?.codeLengthInvalid) {
        return { valid: false, error: t('validation.iban.lengthInvalid') }
      }
      if (validation.error?.patternInvalid) {
        return { valid: false, error: t('validation.iban.patternInvalid') }
      }
      return { valid: false, error: t('validation.iban.invalid') }
    }

    return { valid: true }
  }

  /**
   * Validates form field presence and format
   * Returns error message or empty string if valid
   */
  const validateEmail = (email: string, required: boolean = true): string => {
    if (!email?.trim()) {
      return required ? t('validation.email.required') : ''
    }
    return isValidEmail(email) ? '' : t('validation.email.invalidFormat')
  }

  /**
   * Validates phone field presence and format
   * Returns error message or empty string if valid
   */
  const validatePhone = (phone: string, required: boolean = true): string => {
    if (!phone?.trim()) {
      return required ? t('validation.phone.required') : ''
    }
    return isValidPhone(phone) ? '' : t('validation.phone.invalidFormat')
  }

  return {
    isValidEmail,
    isValidPhone,
    suggestPhoneNumber,
    validateIbanFormat,
    validateEmail,
    validatePhone,
  }
}
