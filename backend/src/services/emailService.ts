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
export const transporter = nodemailer.createTransport({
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
export const escapeHtml = (input: string): string =>
    input
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')

export type SupportedLocale = 'en' | 'de'

const RECOVERY_LINK = 'https://idp.example.org/if/flow/default-recovery-flow/'

/** What a mail consists of, in one language or in both */
export type MailContent = { subject: string; text: string; html: string }

/**
 * The plain-text templates are indented in the locale files so they read
 * well there; the mail gets them without that indentation and without the
 * blank lines around them.
 */
const dedent = (text: string): string => {
    const lines = text.replace(/^\s*\n/, '').trimEnd().split('\n')
    const indents = lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length)
    const indent = indents.length ? Math.min(...indents) : 0
    return lines.map((line) => line.slice(indent)).join('\n')
}

const TEXT_SEPARATOR = '-'.repeat(60)

/**
 * Every mail goes out in German and English at once: German first, then
 * English, subject "DE / EN". The recipient's language isn't known for most
 * mails (the board, an applicant who switched the form's language, a member
 * created in the portal), so nobody gets a mail they can't read.
 */
export const bilingual = (de: MailContent, en: MailContent): MailContent => ({
    subject: `${de.subject} / ${en.subject}`,
    text: [
        '(English version below)',
        '',
        dedent(de.text),
        '',
        TEXT_SEPARATOR,
        '',
        dedent(en.text),
        '',
    ].join('\n'),
    html: [
        '<p style="color: #666666; font-size: 0.9em;"><em>English version below</em></p>',
        `<div lang="de">${de.html}</div>`,
        '<hr style="border: none; border-top: 1px solid #cccccc; margin: 24px 0;"/>',
        `<div lang="en">${en.html}</div>`,
    ].join('\n'),
})

/** Fills one language's subject, text and html with the same parameters */
const render = (copy: MailContent, params: Record<string, string>): MailContent => ({
    subject: interpolate(copy.subject, params),
    text: interpolate(copy.text, params),
    html: interpolate(copy.html, params),
})

/** Renders a template from both locale files and combines them */
const renderBilingual = (
    copy: Record<SupportedLocale, MailContent>,
    params: Record<string, string>
): MailContent => bilingual(render(copy.de, params), render(copy.en, params))

// Welcome email content comes from src/i18n/locales/<locale>/email.json. Each
// locale is a self-contained template (not fragment-shared) since
// German/English prose structure diverges.

/**
 * The welcome mail for a new member: username and how to set the password.
 * With `recoveryMailFollows` (Applica asks authentik to send the recovery
 * mail itself) the text announces that mail and keeps the recovery flow
 * link only as a fallback for later; otherwise the link is the way in.
 */
export const composeWelcomeEmail = (username: string, recoveryMailFollows = false): MailContent => {
    const copy = (c: typeof deEmail): MailContent =>
        recoveryMailFollows ? { subject: c.subject, text: c.textAuto, html: c.htmlAuto } : c
    return renderBilingual(
        { de: copy(deEmail), en: copy(enEmail) },
        { username, safeUsername: escapeHtml(username), recoveryLink: RECOVERY_LINK }
    )
}

/**
 * Send a welcome email with password recovery link to new member. The mail
 * is always bilingual; the locale is accepted for existing callers only.
 */
export const sendEmail = async (
    email: string,
    username: string,
    _locale: SupportedLocale = 'de',
    recoveryMailFollows = false
): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeWelcomeEmail(username, recoveryMailFollows);

    try {
        const info = await transporter.sendMail({
            from: `"${getEnv('SMTP_FROM_NAME')}" <${getEnv('SMTP_FROM_EMAIL')}>`,
            to: email,
            subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': getEnv('SMTP_REPLY_TO'),
            }
        });

        logger.info('Welcome email sent successfully', { to: email, username });
        return info;
    } catch (error) {
        logger.error('Error sending welcome email', { err: String(error), to: email });
        throw new Error('Email send failed', { cause: error });
    }
};

// Copy for the membership application mails, same structure as the welcome mail
const APPLICATION_COPY: Record<SupportedLocale, typeof deApplication> = {
    de: deApplication,
    en: enApplication,
};

/** One of the application mails, from both locale files */
const applicationCopy = <K extends keyof typeof deApplication>(kind: K): Record<SupportedLocale, MailContent> => ({
    de: APPLICATION_COPY.de[kind],
    en: APPLICATION_COPY.en[kind],
});

/** First configured frontend origin - the public address of the portal */
const frontendBaseUrl = (): string =>
    (process.env['FRONTEND_ORIGIN'] || 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');

/**
 * Public address of this API, as a browser reaches it - for the captcha
 * challenge. The confirmation link in the application mail points at the
 * portal instead (a page with a button, see routes/membershipApplication.ts).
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

export const sendMail = async (
    to: string,
    subject: string,
    text: string,
    html: string,
    context: Record<string, unknown>,
    attachments?: Attachment[],
    sender?: { fromEmail?: string; replyTo?: string }
): Promise<SentMessageInfo> => {
    try {
        const info = await transporter.sendMail({
            from: `"${getEnv('SMTP_FROM_NAME')}" <${sender?.fromEmail || getEnv('SMTP_FROM_EMAIL')}>`,
            to,
            subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': sender?.replyTo || getEnv('SMTP_REPLY_TO'),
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
export const composeApplicationConfirmationEmail = (
    firstName: string,
    confirmationLink: string,
    validDays: number
): MailContent =>
    renderBilingual(applicationCopy('confirmation'), {
        firstName,
        safeFirstName: escapeHtml(firstName),
        confirmationLink,
        validDays: String(validDays),
    });

/** Always bilingual; the locale is accepted for existing callers only. */
export const sendApplicationConfirmationEmail = async (
    email: string,
    firstName: string,
    confirmationLink: string,
    validDays: number,
    _locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeApplicationConfirmationEmail(firstName, confirmationLink, validDays);
    return sendMail(email, subject, text, html, { kind: 'application-confirmation' });
};

type BoardNotificationApplication = { id: number; firstName: string; lastName: string; emailPrivate: string };

/**
 * Notifies the board once an application is confirmed. Goes to
 * SMTP_BOARD_EMAIL, or to SMTP_REPLY_TO if that isn't set.
 */
export const composeApplicationBoardNotification = (application: BoardNotificationApplication): MailContent =>
    renderBilingual(applicationCopy('boardNotification'), {
        firstName: application.firstName,
        lastName: application.lastName,
        safeFirstName: escapeHtml(application.firstName),
        safeLastName: escapeHtml(application.lastName),
        email: application.emailPrivate,
        safeEmail: escapeHtml(application.emailPrivate),
        submittedAt: new Date().toLocaleString('de-DE'),
        portalLink: `${frontendBaseUrl()}/membership-applications`,
    });

/** Always bilingual; the locale is accepted for existing callers only. */
export const sendApplicationBoardNotification = async (
    application: BoardNotificationApplication,
    _locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeApplicationBoardNotification(application);
    return sendMail(
        process.env['SMTP_BOARD_EMAIL'] || getEnv('SMTP_REPLY_TO'),
        subject,
        text,
        html,
        { kind: 'application-board-notification', applicationId: application.id }
    );
};

/**
 * Tells an applicant that their application was rejected, with the reason
 * the board entered in the portal (in whatever language the board wrote it,
 * in both blocks).
 */
export const composeApplicationRejectedEmail = (firstName: string, reason: string): MailContent =>
    renderBilingual(applicationCopy('rejected'), {
        firstName,
        safeFirstName: escapeHtml(firstName),
        reason,
        safeReason: escapeHtml(reason),
    });

/** Always bilingual; the locale is accepted for existing callers only. */
export const sendApplicationRejectedEmail = async (
    application: { id: number; firstName: string; emailPrivate: string },
    reason: string,
    _locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeApplicationRejectedEmail(application.firstName, reason);
    return sendMail(
        application.emailPrivate,
        subject,
        text,
        html,
        { kind: 'application-rejected', applicationId: application.id }
    );
};

/**
 * The applicant's own copy, sent once the board has accepted: the signed
 * application as a PDF, including the SEPA mandate. Sending it only then
 * keeps personal data away from an address that was never confirmed, and
 * the applicant receives the version that actually counts.
 */
export const composeApplicationReceiptEmail = (firstName: string): MailContent =>
    renderBilingual(applicationCopy('receipt'), { firstName, safeFirstName: escapeHtml(firstName) });

/**
 * The mail is always bilingual. The PDF is not - it is rendered in the
 * locale of the board member who accepted, so the locale still names the
 * attachment.
 */
export const sendApplicationReceiptEmail = async (
    application: { id: number; firstName: string; emailPrivate: string },
    pdf: Uint8Array,
    locale: SupportedLocale = 'de'
): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeApplicationReceiptEmail(application.firstName);
    return sendMail(
        application.emailPrivate,
        subject,
        text,
        html,
        { kind: 'application-receipt', applicationId: application.id },
        [{ filename: APPLICATION_COPY[locale].receipt.filename, content: Buffer.from(pdf), contentType: 'application/pdf' }]
    );
};

export { frontendBaseUrl, apiBaseUrl };
