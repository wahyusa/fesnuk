import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Database, schema } from '../src/db/index';
import { applyVerifiedPaymentEvent } from '../src/lib/course-orders';
import { getAllCoursesCatalogCounts } from '../src/lib/course-stats';
import type { NormalizedPaymentStatus } from '../src/lib/payments/types';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

describe('refunds', () => {
	let harness: MemoryD1Harness;
	let db: Database;

	const send = (orderId: string, status: NormalizedPaymentStatus) =>
		applyVerifiedPaymentEvent(db, {
			event: {
				provider: 'midtrans',
				orderId,
				providerRef: null,
				grossAmountIdr: 24_404,
				status,
				paidAt: null,
			},
		});
	const addOrder = (id: string) =>
		db.insert(schema.courseOrder).values({
			id,
			userId: 'u1',
			courseSlug: 'c1',
			amountIdr: 24_404,
			provider: 'midtrans',
		});
	const count = async (table: 'courseEnrollment' | 'userBadge') =>
		(await db.select().from(schema[table])).length;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
		db = createDb(harness.d1);
		await db.insert(schema.user).values({ id: 'u1', name: 'A', email: 'a@example.com' });
		await addOrder('A');
		await send('A', 'paid');
	});
	afterEach(() => harness.close());

	it('removes access and badge but still counts the sale', async () => {
		await send('A', 'refunded');
		expect(await count('courseEnrollment')).toBe(0);
		expect(await count('userBadge')).toBe(0);
		expect((await getAllCoursesCatalogCounts(db)).get('c1')?.paidSalesCount).toBe(1);
	});

	it('ignores a late settlement after a refund', async () => {
		await send('A', 'refunded');
		const result = await send('A', 'paid');
		expect(result.order.status).toBe('refunded');
		expect(await count('courseEnrollment')).toBe(0);
	});

	it('keeps access when a duplicate payment is refunded', async () => {
		await addOrder('B');
		await send('B', 'paid');
		await send('B', 'refunded');
		expect(await count('courseEnrollment')).toBe(1);
		expect(await count('userBadge')).toBe(1);
	});

	it('moves access to the other order when the first one is refunded', async () => {
		await addOrder('B');
		await send('B', 'paid');
		await send('A', 'refunded');
		const [enrollment] = await db.select().from(schema.courseEnrollment);
		expect(enrollment?.orderId).toBe('B');
	});

	it('changes nothing on a partial refund', async () => {
		await send('A', 'partially_refunded');
		expect(await count('courseEnrollment')).toBe(1);
	});
});
