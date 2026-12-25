import type { LlmEnv, Spend } from './llm';

// ─── What AI calls cost ──────────────────────────────────────────────────────
// Every paid call is added to one row a day per client, purpose and model, in D1. Numbers only: no words from a
// chat or an email, and nothing about a visitor. crm-api reads the rows for Manage Clients (GET /api/admin/ai-costs)
// and takes a deleted client's name off them. The cost is worked out when the call is made, at that day's price.
export type SpendKind = 'chat' | 'lead' | 'email' | 'test';
const TABLE = `CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, client_id TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL,
	calls INTEGER NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, cost REAL NOT NULL, unpriced INTEGER NOT NULL,
	PRIMARY KEY (day, client_id, kind, model))`;
const ADD = `INSERT INTO ai_usage (day, client_id, kind, model, calls, tokens_in, tokens_out, cost, unpriced) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
	ON CONFLICT (day, client_id, kind, model) DO UPDATE SET calls = calls + 1, tokens_in = tokens_in + excluded.tokens_in,
	tokens_out = tokens_out + excluded.tokens_out, cost = cost + excluded.cost, unpriced = unpriced + excluded.unpriced`;

async function save(db: D1Database, day: string, clientId: string, kind: SpendKind, s: Spend) {
	const add = () => db.prepare(ADD).bind(day, clientId, kind, s.model, s.tokensIn, s.tokensOut, s.cost ?? 0, s.cost === null ? 1 : 0).run();
	try { await add(); } catch (e: any) {
		if (!/no such table/i.test(String(e?.message || e))) throw e;
		await db.prepare(TABLE).run(); // the first call ever
		await add();
	}
}

// The env to hand to an AI call, so that what it costs is counted for this client. The counter travels with the call:
// many chats run at once in one worker, so it can't be a shared variable. It works after the reply, and a failure is
// only logged. An unknown client is '' and never BytesFX ('default').
export function counted<E extends LlmEnv & { DB?: D1Database }>(env: E, ctx: Pick<ExecutionContext, 'waitUntil'> | undefined, clientId: string, kind: SpendKind): E {
	return {
		...env,
		onSpend: (s: Spend) => {
			if (!env.DB) return;
			const day = new Date(Date.now()).toISOString().slice(0, 10); // UTC
			const saved = save(env.DB, day, clientId, kind, s).catch((e: any) => console.error('[AI cost] not saved:', clientId, s.model, e?.message || e));
			try { ctx?.waitUntil(saved); } catch { /* an answer that came after its request had ended */ }
		},
	};
}
