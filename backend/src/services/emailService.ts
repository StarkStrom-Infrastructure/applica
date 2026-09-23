import nodemailer from 'nodemailer';
import type { SentMessageInfo } from 'nodemailer';
import { getEnv } from '../common/util';
import { logger } from '../common/logger';
import deEmail from '../i18n/locales/de/email.json';
import enEmail from '../i18n/locales/en/email.json';
import deApplication from '../i18n/locales/de/application.json';
import enApplication from '../i18n/locales/en/application.json';
import { interpolate } from '../i18n/interpolate';
/**
 * Create reusable transporter with nodemailer settings.
 */
const transporter = nodemailer.createTransport({
    host: getEnv('SMTP_HOST'),
    port: parseInt(getEnv('SMTP_PORT'), 10),
    secure: getEnv('SMTP_PORT') === '465',
    // Optional: relays like the test stack's Mailcatcher don't take a login
    auth: process.env['SMTP_USER']
        ? { user: process.env['SMTP_USER'], pass: getEnv('SMTP_PASS') }
        : undefined,
    // An unreachable mail server must fail quickly instead of holding a
    // request open for minutes (nodemailer defaults to 2 minutes)
    connectionTimeout: Number(process.env['SMTP_TIMEOUT_MS']) || 10_000,
    greetingTimeout: Number(process.env['SMTP_TIMEOUT_MS']) || 10_000,
    socketTimeout: Number(process.env['SMTP_TIMEOUT_MS']) || 20_000,
});

/**
 * Escape HTML special characters for safe interpolation into an email body.
 */
const escapeHtml = (input: string): string =>
    input
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')

export type SupportedLocale = 'en' | 'de'

const RECOVERY_LINK = 'https://idp.example.org/if/flow/default-recovery-flow/'

// Welcome email content per locale, loaded from src/i18n/locales/<locale>/email.json.
// Each locale is a self-contained template (not fragment-shared) since
// German/English prose structure diverges.
const EMAIL_COPY: Record<SupportedLocale, { subject: string; text: string; html: string }> = {
    de: deEmail,
    en: enEmail,
}

/**
 * Compose the email content for member welcome with password recovery link.
 */
const composeEmail = (username: string, locale: SupportedLocale): { text: string; html: string } => {
    const safeUsername = escapeHtml(username)
    const copy = EMAIL_COPY[locale]
    return {
        text: interpolate(copy.text, { username, recoveryLink: RECOVERY_LINK }),
        html: interpolate(copy.html, { safeUsername, recoveryLink: RECOVERY_LINK }),
    }
};

/**
 * Send a welcome email with password recovery link to new member.
 */
export const sendEmail = async (email: string, username: string, locale: SupportedLocale = 'de'): Promise<SentMessageInfo> => {
    const { text, html } = composeEmail(username, locale);

    try {
        const info = await transporter.sendMail({
            from: `"${getEnv('SMTP_FROM_NAME')}" <${getEnv('SMTP_FROM_EMAIL')}>`,
            to: email,
            subject: EMAIL_COPY[locale].subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': getEnv('SMTP_REPLY_TO'),
            }
        });

        logger.info('Welcome email sent successfully', { to: email, username, locale });
        return info;
    } catch (error) {
        logger.error('Error sending welcome email', { err: String(error), to: email });
        throw new Error('Email send failed', { cause: error });
    }
};

// Copy for the membership application mails, same structure as EMAIL_COPY
const APPLICATION_COPY: Record<SupportedLocale, typeof deApplication> = {
    de: deApplication,
    en: enApplication,
};

/** First configured frontend origin - the public address of the portal */
const frontendBaseUrl = (): string =>
    (process.env['FRONTEND_ORIGIN'] || 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');

/**
 * Public address of this API, as a browser reaches it - the confirmation
 * link in the application mail points here, not at the portal.
 */
const apiBaseUrl = (): string =>
    (process.env['PUBLIC_API_BASE_URL'] || 'http://localhost:8080/api').trim().replace(/\/$/, '');

/**
 * What nodemailer puts on its errors, and what actually helps when mail
 * doesn't go out: which server was tried, how far it got, and what the
 * server said. The password is never part of this.
 */
const describeMailError = (error: unknown): Record<string, unknown> => {
    const err = error as {
        message?: string
        code?: string
        errno?: number
        syscall?: string
        address?: string
        port?: number
        command?: string
        responseCode?: number
        response?: string
    } | null

    return {
        err: String(error),
        message: err?.message,
        // ETIMEDOUT/ECONNREFUSED = never reached it, EAUTH = credentials,
        // EENVELOPE = sender or recipient rejected
        code: err?.code,
        errno: err?.errno,
        syscall: err?.syscall,
        // what the SMTP dialogue was doing when it failed (CONN, EHLO, AUTH, ...)
        command: err?.command,
        responseCode: err?.responseCode,
        serverResponse: err?.response,
        smtp: {
            host: process.env['SMTP_HOST'],
            port: process.env['SMTP_PORT'],
            secure: process.env['SMTP_PORT'] === '465',
            startedFrom: err?.address ? `${err.address}:${err.port ?? ''}` : undefined,
            withLogin: Boolean(process.env['SMTP_USER']),
        },
    };
};

/**
 * Checks at startup whether the mail server can be reached at all, so a
 * wrong host or blocked port shows up in the log right away instead of on
 * the first membership application.
 */
export const verifyMailServer = async (): Promise<void> => {
    try {
        await transporter.verify();
        logger.info('SMTP server reachable', {
            host: process.env['SMTP_HOST'],
            port: process.env['SMTP_PORT'],
            withLogin: Boolean(process.env['SMTP_USER']),
        });
    } catch (error) {
        logger.error('SMTP server not reachable - mails will fail', describeMailError(error));
    }
};

type Attachment = { filename: string; content: Buffer; contentType: string };

const sendMail = async (
    to: string,
    subject: string,
    text: string,
    html: string,
    context: Record<string, unknown>,
    attachments?: Attachment[]
): Promise<SentMessageInfo> => {
    try {
        const info = await transporter.sendMail({
            from: `"${getEnv('SMTP_FROM_NAME')}" <${getEnv('SMTP_FROM_EMAIL')}>`,
            to,
            subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': getEnv('SMTP_REPLY_TO'),
            },
            ...(attachments ? { attachments } : {}),
        });

        logger.info('Email sent successfully', { to, ...context });
        return info;
    } catch (error) {
        logger.error('Error sending email', { to, ...context, ...describeMailError(error) });
        throw new Error('Email send failed', { cause: error });
    }
};

/**
 * Double opt-in: the applicant confirms their address before the
 * application reaches the board.
 */
export const sendApplicationConfirmationEmail = async (
    email: string,
    firstName: string,
    confirmationLink: string,
    validDays: number,
    locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const copy = APPLICATION_COPY[locale].confirmation;
    const params = {
        firstName,
        safeFirstName: escapeHtml(firstName),
        confirmationLink,
        validDays: String(validDays),
    };

    return sendMail(
        email,
        copy.subject,
        interpolate(copy.text, params),
        interpolate(copy.html, params),
        { kind: 'application-confirmation' }
    );
};

/**
 * Notifies the board once an application is confirmed. Goes to
 * SMTP_BOARD_EMAIL, or to SMTP_REPLY_TO if that isn't set.
 */
export const sendApplicationBoardNotification = async (
    application: { id: number; firstName: string; lastName: string; emailPrivate: string },
    locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const copy = APPLICATION_COPY[locale].boardNotification;
    const params = {
        firstName: application.firstName,
        lastName: application.lastName,
        safeFirstName: escapeHtml(application.firstName),
        safeLastName: escapeHtml(application.lastName),
        email: application.emailPrivate,
        safeEmail: escapeHtml(application.emailPrivate),
        submittedAt: new Date().toLocaleString('de-DE'),
        portalLink: `${frontendBaseUrl()}/membership-applications`,
    };

    return sendMail(
        process.env['SMTP_BOARD_EMAIL'] || getEnv('SMTP_REPLY_TO'),
        interpolate(copy.subject, params),
        interpolate(copy.text, params),
        interpolate(copy.html, params),
        { kind: 'application-board-notification', applicationId: application.id }
    );
};

/**
 * Tells an applicant that their application was rejected, with the reason
 * the board entered in the portal.
 */
export const sendApplicationRejectedEmail = async (
    application: { id: number; firstName: string; emailPrivate: string },
    reason: string,
    locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const copy = APPLICATION_COPY[locale].rejected;
    const params = {
        firstName: application.firstName,
        safeFirstName: escapeHtml(application.firstName),
        reason,
        safeReason: escapeHtml(reason),
    };

    return sendMail(
        application.emailPrivate,
        copy.subject,
        interpolate(copy.text, params),
        interpolate(copy.html, params),
        { kind: 'application-rejected', applicationId: application.id }
    );
};

/**
 * The applicant's own copy, sent once the board has accepted: the signed
 * application as a PDF, including the SEPA mandate. Sending it only then
 * keeps personal data away from an address that was never confirmed, and
 * the applicant receives the version that actually counts.
 */
export const sendApplicationReceiptEmail = async (
    application: { id: number; firstName: string; emailPrivate: string },
    pdf: Uint8Array,
    locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const copy = APPLICATION_COPY[locale].receipt;
    const params = {
        firstName: application.firstName,
        safeFirstName: escapeHtml(application.firstName),
    };

    return sendMail(
        application.emailPrivate,
        copy.subject,
        interpolate(copy.text, params),
        interpolate(copy.html, params),
        { kind: 'application-receipt', applicationId: application.id },
        [{ filename: copy.filename, content: Buffer.from(pdf), contentType: 'application/pdf' }]
    );
};

export { frontendBaseUrl, apiBaseUrl };
