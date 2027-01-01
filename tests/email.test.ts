import { describe, expect, it, vi } from 'vitest';
import {
	buildPasswordResetEmail,
	buildVerificationEmail,
	sendTransactionalEmail,
} from '../src/lib/email';

describe('transactional email templates & Resend delivery abstraction', () => {
	it('builds multipart text + HTML verification and reset emails with escaped HTML values', () => {
		const verifyMsg = buildVerificationEmail({
			recipientEmail: 'user@example.com',
			recipientName: '<script>alert(1)</script>',
			verifyUrl: 'https://fesn.uk/api/auth/verify-email?token=abc&callbackURL=%2F',
		});

		expect(verifyMsg.to).toBe('user@example.com');
		expect(verifyMsg.text).toContain('https://fesn.uk/api/auth/verify-email?token=abc&callbackURL=%2F');
		expect(verifyMsg.html).not.toContain('<script>');
		expect(verifyMsg.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(verifyMsg.html).toContain('token=abc&amp;callbackURL=%2F');

		const resetMsg = buildPasswordResetEmail({
			recipientEmail: 'user@example.com',
			recipientName: 'Wahyu',
			resetUrl: 'https://fesn.uk/api/auth/reset-password/tok123?callbackURL=%2Freset-password',
		});
		expect(resetMsg.subject).toContain('Reset your password');
		expect(resetMsg.text).toContain('tok123');
		expect(resetMsg.html).toContain('tok123');
	});

	it('dispatches via Resend REST API with From, reply_to, text, and html when configured', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify({ id: 're_msg_123' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}),
		);

		const msg = buildVerificationEmail({
			recipientEmail: 'ada@example.com',
			recipientName: 'Ada',
			verifyUrl: 'https://fesn.uk/api/auth/verify-email?token=xyz',
		});

		const result = await sendTransactionalEmail(
			msg,
			{
				resendApiKey: 're_live_key_123',
				from: 'fesnuk <noreply@fesn.uk>',
				replyTo: 'support@fesn.uk',
				allowConsoleFallback: false,
			},
			mockFetch,
		);

		expect(result).toEqual({ provider: 'resend', id: 're_msg_123' });
		expect(mockFetch).toHaveBeenCalledTimes(1);

		const [calledUrl, init] = mockFetch.mock.calls[0]!;
		expect(calledUrl).toBe('https://api.resend.com/emails');
		expect(init?.method).toBe('POST');
		expect((init?.headers as Record<string, string>).Authorization).toBe(
			'Bearer re_live_key_123',
		);

		const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
		expect(sentBody).toEqual({
			from: 'fesnuk <noreply@fesn.uk>',
			reply_to: 'support@fesn.uk',
			to: ['ada@example.com'],
			subject: msg.subject,
			text: msg.text,
			html: msg.html,
		});
	});

	it('surfaces Resend non-2xx responses as explicit errors', async () => {
		const failingFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response('{"message":"Invalid API key"}', { status: 401 }),
		);

		const msg = buildPasswordResetEmail({
			recipientEmail: 'ada@example.com',
			recipientName: 'Ada',
			resetUrl: 'https://fesn.uk/reset',
		});

		await expect(
			sendTransactionalEmail(
				msg,
				{
					resendApiKey: 're_bad_key',
					from: 'fesnuk <noreply@fesn.uk>',
					replyTo: 'support@fesn.uk',
					allowConsoleFallback: false,
				},
				failingFetch,
			),
		).rejects.toThrow(/Resend API error \(401\)/);
	});

	it('allows console fallback on localhost when RESEND_API_KEY is a placeholder, but throws on production origins', async () => {
		const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
		const msg = buildVerificationEmail({
			recipientEmail: 'local@example.com',
			recipientName: 'Local Dev',
			verifyUrl: 'http://localhost:4321/api/auth/verify-email?token=dev',
		});

		try {
			const devResult = await sendTransactionalEmail(msg, {
				resendApiKey: null,
				from: 'fesnuk <noreply@fesn.uk>',
				replyTo: 'support@fesn.uk',
				allowConsoleFallback: true,
			});
			expect(devResult).toEqual({ provider: 'console-dev', id: null });
			expect(infoSpy).toHaveBeenCalledTimes(1);
		} finally {
			infoSpy.mockRestore();
		}

		await expect(
			sendTransactionalEmail(msg, {
				resendApiKey: null,
				from: 'fesnuk <noreply@fesn.uk>',
				replyTo: 'support@fesn.uk',
				allowConsoleFallback: false,
			}),
		).rejects.toThrow(/set RESEND_API_KEY in Worker secrets/);
	});
});
