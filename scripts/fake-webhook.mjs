// Local only. Usage: npm run webhook:fake -- <ORDER_ID> <AMOUNT_IDR> [settlement|expire|pending|refund]
import { createHash } from 'node:crypto';

const [orderId, amount, status = 'settlement'] = process.argv.slice(2);
const key = process.env.MIDTRANS_SERVER_KEY;
const codes = { settlement: '200', pending: '201', expire: '202', refund: '200' };
if (!orderId || !amount || !key || !codes[status]) {
	console.error('Need ORDER_ID, AMOUNT_IDR, a valid status and MIDTRANS_SERVER_KEY in .env');
	process.exit(1);
}

const gross = `${amount}.00`;
const signature = createHash('sha512').update(orderId + codes[status] + gross + key).digest('hex');
const res = await fetch('http://localhost:4321/api/webhooks/midtrans', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({
		order_id: orderId,
		status_code: codes[status],
		gross_amount: gross,
		signature_key: signature,
		transaction_status: status,
	}),
});
console.log(res.status, await res.text());
