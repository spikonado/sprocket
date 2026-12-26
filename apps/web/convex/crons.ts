import { cronJobs } from 'convex/server';
import { internal } from '@convex/_generated/api';

const crons = cronJobs();

crons.interval('delete abandoned draft files', { hours: 1 }, internal.files.cleanupDrafts, {});

crons.interval(
	'delete unregistered file bytes',
	{ hours: 1 },
	internal.storageCleanup.cleanupUnregistered,
	{}
);

crons.interval(
	'resync Dodo subscriptions past their billing period',
	{ hours: 1 },
	internal.dodo.syncOverdue,
	{}
);

crons.interval('sync Dodo prices onto tiers', { minutes: 30 }, internal.dodo.syncPrices, {});

crons.daily(
	'delete threads past their cloud retention',
	{ hourUTC: 3, minuteUTC: 40 },
	internal.retention.sweep,
	{}
);

crons.hourly(
	'delete expired token usage and gateway debit records',
	{ minuteUTC: 50 },
	internal.usageRetention.sweep,
	{}
);

crons.daily(
	'pay usage debts from the current allowance and credits',
	{ hourUTC: 0, minuteUTC: 10 },
	internal.usage.settleDebts,
	{}
);

export default crons;
