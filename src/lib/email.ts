import type { EmailDeliveryConfig } from './env';

const RESEND_EMAILS_ENDPOINT = 'https://api.resend.com/emails';

export interface TransactionalEmailMessage {
	to: string;
	subject: string;
	text: string;
	html: string;
}

export interface EmailSendResult {
	provider: 'resend' | 'console-dev';
	id: string | null;
}

function escapeHtml(raw: string): string {
	return raw
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

export function buildVerificationEmail(params: {
	recipientEmail: string;
	recipientName: string;
	verifyUrl: string;
}): TransactionalEmailMessage {
	const safeName = params.recipientName.trim() || 'there';
	const escapedName = escapeHtml(safeName);
	const escapedUrl = escapeHtml(params.verifyUrl);

	return {
		to: params.recipientEmail,
		subject: 'Verify your email address — fesnuk',
		text: [
			`Hi ${safeName},`,
			'',
			'Confirm your email address for fesnuk by opening the link below:',
			params.verifyUrl,
			'',
			'This link expires in 1 hour. If you did not create an account on fesnuk, you can ignore this email.',
		].join('\n'),
		html: [
			`<p>Hi ${escapedName},</p>`,
			'<p>Confirm your email address for <strong>fesnuk</strong> by selecting the link below:</p>',
			`<p><a href="${escapedUrl}">Verify email address</a></p>`,
			`<p>Or copy and paste this URL into your browser:<br><code>${escapedUrl}</code></p>`,
			'<p>This link expires in 1 hour. If you did not create an account on fesnuk, you can ignore this email.</p>',
		].join('\n'),
	};
}

export function buildPasswordResetEmail(params: {
	recipientEmail: string;
	recipientName: string;
	resetUrl: string;
}): TransactionalEmailMessage {
	const safeName = params.recipientName.trim() || 'there';
	const escapedName = escapeHtml(safeName);
	const escapedUrl = escapeHtml(params.resetUrl);

	return {
		to: params.recipientEmail,
		subject: 'Reset your password — fesnuk',
		text: [
			`Hi ${safeName},`,
			'',
			'A password reset was requested for your fesnuk account. Open the link below to choose a new password:',
			params.resetUrl,
			'',
			'This link expires in 1 hour. If you did not request a password reset, you can safely ignore this email.',
		].join('\n'),
		html: [
			`<p>Hi ${escapedName},</p>`,
			'<p>A password reset was requested for your <strong>fesnuk</strong> account. Select the link below to choose a new password:</p>',
			`<p><a href="${escapedUrl}">Reset password</a></p>`,
			`<p>Or copy and paste this URL into your browser:<br><code>${escapedUrl}</code></p>`,
			'<p>This link expires in 1 hour. If you did not request a password reset, you can safely ignore this email.</p>',
		].join('\n'),
	};
}

/**
 * Provider-agnostic transactional email dispatcher.
 *
 * - Sends via Resend HTTP API (`POST https://api.resend.com/emails`) when `resendApiKey` is set.
 * - Falls back to structured console logging ONLY on localhost (`allowConsoleFallback: true`)
 *   when `RESEND_API_KEY` is still a placeholder.
 * - Fails loudly on non-localhost origins if `RESEND_API_KEY` is missing so production
 *   deployments never silently drop verification or password-reset emails.
 */
export async function sendTransactionalEmail(
	message: TransactionalEmailMessage,
	config: EmailDeliveryConfig,
	fetchImpl: typeof fetch = fetch,
): Promise<EmailSendResult> {
	if (!config.resendApiKey) {
		if (!config.allowConsoleFallback) {
			throw new Error(
				'Email delivery is not configured: set RESEND_API_KEY in Worker secrets for non-localhost environments.',
			);
		}

		console.info(
			JSON.stringify({
				event: 'dev_email_preview',
				from: config.from,
				replyTo: config.replyTo,
				to: message.to,
				subject: message.subject,
				text: message.text,
			}),
		);

		return { provider: 'console-dev', id: null };
	}

	const response = await fetchImpl(RESEND_EMAILS_ENDPOINT, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${config.resendApiKey}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			from: config.from,
			...(config.replyTo ? { reply_to: config.replyTo } : {}),
			to: [message.to],
			subject: message.subject,
			text: message.text,
			html: message.html,
		}),
	});

	if (!response.ok) {
		const errorBody = await response.text().catch(() => '');
		throw new Error(`Resend API error (${response.status}): ${errorBody || response.statusText}`);
	}

	const payload = (await response.json()) as { id?: string };
	return {
		provider: 'resend',
		id: payload.id ?? null,
	};
}
