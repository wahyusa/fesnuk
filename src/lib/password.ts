import { timingSafeEqual } from 'node:crypto';

const ALGORITHM_ID = 'pbkdf2_sha256';
/**
 * Cloudflare Workers `workerd` Web Crypto supports up to 100,000 PBKDF2 iterations
 * natively in C++ BoringSSL (< 4 KB memory, < 1ms JS CPU time, safe on Workers Free & Paid).
 */
export const PBKDF2_ITERATIONS = 100_000;
const MIN_ITERATIONS = 10_000;
const MAX_ITERATIONS = 100_000;
const SALT_BYTE_LENGTH = 16;
const KEY_BIT_LENGTH = 256;

function bytesToHex(bytes: Uint8Array): string {
	let out = '';
	for (const byte of bytes) {
		out += byte.toString(16).padStart(2, '0');
	}
	return out;
}

function hexToBytes(hex: string): Uint8Array | null {
	if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
		return null;
	}
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

async function derivePbkdf2Bytes(
	password: string,
	salt: Uint8Array,
	iterations: number,
): Promise<Uint8Array> {
	const passwordBytes = new TextEncoder().encode(password.normalize('NFKC'));
	const keyMaterial = await crypto.subtle.importKey(
		'raw',
		passwordBytes,
		{ name: 'PBKDF2' },
		false,
		['deriveBits'],
	);

	const bits = await crypto.subtle.deriveBits(
		{
			name: 'PBKDF2',
			hash: 'SHA-256',
			salt: salt as BufferSource,
			iterations,
		},
		keyMaterial,
		KEY_BIT_LENGTH,
	);

	return new Uint8Array(bits);
}

/**
 * Hashes a password into a self-describing `pbkdf2_sha256$<iterations>$<saltHex>$<keyHex>` string.
 */
export async function hashWorkerPassword(password: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTE_LENGTH));
	const derived = await derivePbkdf2Bytes(password, salt, PBKDF2_ITERATIONS);
	return `${ALGORITHM_ID}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/**
 * Verifies a plaintext password against a stored `pbkdf2_sha256$...` hash in constant time.
 */
export async function verifyWorkerPassword(params: {
	hash: string;
	password: string;
}): Promise<boolean> {
	const parts = params.hash.split('$');
	if (parts.length !== 4) return false;

	const [algorithm, rawIterations, saltHex, expectedKeyHex] = parts;
	if (algorithm !== ALGORITHM_ID || !rawIterations || !saltHex || !expectedKeyHex) {
		return false;
	}

	if (!/^\d+$/.test(rawIterations)) return false;
	const iterations = Number.parseInt(rawIterations, 10);
	if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
		return false;
	}

	const salt = hexToBytes(saltHex);
	const expectedKey = hexToBytes(expectedKeyHex);
	if (!salt || !expectedKey || expectedKey.byteLength !== KEY_BIT_LENGTH / 8) {
		return false;
	}

	const actualKey = await derivePbkdf2Bytes(params.password, salt, iterations);
	if (actualKey.byteLength !== expectedKey.byteLength) {
		return false;
	}

	return timingSafeEqual(actualKey, expectedKey);
}
