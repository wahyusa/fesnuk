import { describe, expect, it } from 'vitest';
import {
	BADGE_CATALOG,
	EARLY_SUPPORTER_MAX_USER_NUMBER,
	isKnownBadgeSlug,
	resolveBadgeDefinition,
	shouldAutoAwardEarlySupporter,
} from '../src/lib/badges';

describe('badge catalog & Early Supporter eligibility rules', () => {
	it('resolves known badge definitions and returns null for unknown slugs', () => {
		expect(isKnownBadgeSlug('top_1_curiosity')).toBe(true);
		expect(isKnownBadgeSlug('early_supporter')).toBe(true);
		expect(isKnownBadgeSlug('course_backer')).toBe(true);
		expect(isKnownBadgeSlug('nonexistent_badge')).toBe(false);

		expect(resolveBadgeDefinition('top_1_curiosity')).toEqual(
			BADGE_CATALOG.top_1_curiosity,
		);
		expect(resolveBadgeDefinition('unknown')).toBeNull();
	});

	it('awards Early Supporter strictly to integer userNumbers from #1 through #50', () => {
		expect(shouldAutoAwardEarlySupporter(1)).toBe(true);
		expect(shouldAutoAwardEarlySupporter(25)).toBe(true);
		expect(shouldAutoAwardEarlySupporter(EARLY_SUPPORTER_MAX_USER_NUMBER)).toBe(true);

		expect(shouldAutoAwardEarlySupporter(0)).toBe(false);
		expect(shouldAutoAwardEarlySupporter(EARLY_SUPPORTER_MAX_USER_NUMBER + 1)).toBe(false);
		expect(shouldAutoAwardEarlySupporter(null)).toBe(false);
		expect(shouldAutoAwardEarlySupporter(undefined)).toBe(false);
		expect(shouldAutoAwardEarlySupporter(1.5)).toBe(false);
	});
});
