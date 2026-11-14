import nodemailer from 'nodemailer';
import type { SentMessageInfo } from 'nodemailer';
import { getConfig } from '../config';
import { logger } from '../common/logger';
import deEmail from '../i18n/locales/de/email.json';
import enEmail from '../i18n/locales/en/email.json';
import deApplication from '../i18n/locales/de/application.json';
import enApplication from '../i18n/locales/en/application.json';
import { interpolate } from '../i18n/interpolate';
/**
 * Create reusable transporter with nodemailer settings.
 */
const smtp = getConfig().smtp;

export const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    // Optional: relays like the test stack's Mailcatcher don't take a login
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass as string } : undefined,
    // An unreachable mail server must fail quickly instead of holding a
    // request open for minutes (nodemailer defaults to 2 minutes)
    connectionTimeout: smtp.timeoutMs ?? 10_000,
    greetingTimeout: smtp.timeoutMs ?? 10_000,
    socketTimeout: smtp.timeoutMs ?? 20_000,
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

/** The club's names for the templates; `safe*` are for the html variants */
const orgParams = (): Record<string, string> => {
    const { name, shortName } = getConfig().org
    return { orgName: name, safeOrgName: escapeHtml(name), orgShortName: shortName, safeOrgShortName: escapeHtml(shortName) }
}

/** Fills one language's subject, text and html with the same parameters */
const render = (copy: MailContent, given: Record<string, string>): MailContent => {
    const params = { ...orgParams(), ...given }
    return {
        subject: interpolate(copy.subject, params),
        text: interpolate(copy.text, params),
        html: interpolate(copy.html, params),
    }
}

/** Renders a template from both locale files and combines them */
const renderBilingual = (
    copy: Record<SupportedLocale, MailContent>,
    params: Record<string, string>
): MailContent => bilingual(render(copy.de, params), render(copy.en, params))

// Welcome email content per locale, loaded from src/i18n/locales/<locale>/email.json.
// Each locale is a self-contained template (not fragment-shared) since
// German/English prose structure diverges.
const EMAIL_COPY: Record<SupportedLocale, MailContent> = {
    de: deEmail,
    en: enEmail,
}

/**
 * The welcome mail for a new member: username and the password recovery link.
 */
export const composeWelcomeEmail = (username: string): MailContent => {
    const recoveryLink = getConfig().auth.recoveryUrl
    // Without a recovery link the line (and the button) is left out
    const copy = recoveryLink
        ? EMAIL_COPY
        : {
              de: withoutRecoveryLink(EMAIL_COPY.de),
              en: withoutRecoveryLink(EMAIL_COPY.en),
          }
    const links = getConfig().org.welcomeLinks
    return renderBilingual(links.length ? copy : { de: withoutLinks(copy.de), en: withoutLinks(copy.en) }, {
        usefulLinksText: links.map((l) => `      - ${l.label}: ${l.url}`).join('\n'),
        usefulLinksHtml: `<ul>\n${links.map((l) => `    <li><a href="${escapeHtml(l.url)}" target="_blank">${escapeHtml(l.label)}</a></li>`).join('\n')}\n  </ul>`,
        username,
        safeUsername: escapeHtml(username),
        recoveryLink: recoveryLink ?? '',
        safeRecoveryLink: recoveryLink ? escapeHtml(recoveryLink) : '',
    })
}

// Without WELCOME_MAIL_LINKS the whole "useful links" block is left out
const withoutLinks = (copy: MailContent): MailContent => ({
    ...copy,
    text: copy.text.replace(/^.*\n\s*\{usefulLinksText\}\n(\s*\n)?/m, ''),
    html: copy.html.replace(/\s*<p><strong>[^<]*<\/strong><\/p>\s*\{usefulLinksHtml\}/, ''),
})

const withoutRecoveryLink = (copy: MailContent): MailContent => ({
    ...copy,
    text: copy.text.replace(/^.*\{recoveryLink\}.*\n(\s*\n)?/m, ''),
    html: copy.html.replace(/\s*<p><a href="\{safeRecoveryLink\}"[^>]*>[^<]*<\/a><\/p>/, ''),
})

/**
 * Send a welcome email with password recovery link to new member. The mail
 * is always bilingual; the locale is accepted for existing callers only.
 */
export const sendEmail = async (email: string, username: string, _locale: SupportedLocale = 'de'): Promise<SentMessageInfo> => {
    const { subject, text, html } = composeWelcomeEmail(username);

    try {
        const info = await transporter.sendMail({
            from: `"${getConfig().smtp.fromName}" <${getConfig().smtp.fromEmail}>`,
            to: email,
            subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': getConfig().smtp.replyTo,
            }
        });

        logger.info('Welcome email sent successfully', { username });
        return info;
    } catch (error) {
        logger.error('Error sending welcome email', { err: String(error) });
        throw new Error('Email send failed', { cause: error });
    }
};

// Copy for the membership application mails, same structure as EMAIL_COPY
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
    getConfig().http.frontendUrl;

/**
 * Public address of this API, as a browser reaches it - for the captcha
 * challenge. The confirmation link in the application mail points at the
 * portal instead (a page with a button, see routes/membershipApplication.ts).
 */
const apiBaseUrl = (): string =>
    getConfig().http.publicApiBaseUrl;

/**
 * What nodemailer puts on its errors, and what actually helps when mail
 * doesn't go out: which server was tried, how far it got, and what the
 * server said. The password is never part of this.
 */
/** Mail addresses of recipients must not end up in the logs (SMTP errors quote them) */
const redactAddresses = (text: string | undefined): string | undefined =>
    text?.replace(/[^\s<>"',;:()]+@[^\s<>"',;:()]+/g, '[address]');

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
        err: redactAddresses(String(error)),
        message: redactAddresses(err?.message),
        // ETIMEDOUT/ECONNREFUSED = never reached it, EAUTH = credentials,
        // EENVELOPE = sender or recipient rejected
        code: err?.code,
        errno: err?.errno,
        syscall: err?.syscall,
        // what the SMTP dialogue was doing when it failed (CONN, EHLO, AUTH, ...)
        command: err?.command,
        responseCode: err?.responseCode,
        serverResponse: redactAddresses(err?.response),
        smtp: {
            host: getConfig().smtp.host,
            port: getConfig().smtp.port,
            secure: getConfig().smtp.secure,
            startedFrom: err?.address ? `${err.address}:${err.port ?? ''}` : undefined,
            withLogin: Boolean(getConfig().smtp.user),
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
            host: getConfig().smtp.host,
            port: getConfig().smtp.port,
            withLogin: Boolean(getConfig().smtp.user),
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
            from: `"${getConfig().smtp.fromName}" <${sender?.fromEmail || getConfig().smtp.fromEmail}>`,
            to,
            subject,
            text,
            html,
            headers: {
                'X-Mailer': 'nodemailer',
                'Reply-To': sender?.replyTo || getConfig().smtp.replyTo,
            },
            ...(attachments ? { attachments } : {}),
        });

        logger.info('Email sent successfully', { ...context });
        return info;
    } catch (error) {
        logger.error('Error sending email', { ...context, ...describeMailError(error) });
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
        getConfig().smtp.boardEmail,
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
