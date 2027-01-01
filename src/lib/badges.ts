export const EARLY_SUPPORTER_MAX_USER_NUMBER = 50;

export const BADGE_SLUGS = [
	'top_1_curiosity',
	'early_supporter',
	'course_backer',
] as const;

export type BadgeSlug = (typeof BADGE_SLUGS)[number];
export type BadgeRarity = 'legendary' | 'rare' | 'uncommon';

export interface BadgeDefinition {
	slug: BadgeSlug;
	label: string;
	description: string;
	rarity: BadgeRarity;
}

export const BADGE_CATALOG: Readonly<Record<BadgeSlug, BadgeDefinition>> = {
	top_1_curiosity: {
		slug: 'top_1_curiosity',
		label: 'TOP 1 Curiosity',
		description: 'Registered during the unpolished pre-launch era of fesn.uk.',
		rarity: 'legendary',
	},
	early_supporter: {
		slug: 'early_supporter',
		label: 'Early Supporter',
		description: `Among the first ${EARLY_SUPPORTER_MAX_USER_NUMBER} registered members on fesn.uk.`,
		rarity: 'rare',
	},
	course_backer: {
		slug: 'course_backer',
		label: '69 Club Backer',
		description: 'Backed a course before 69 sales to help unlock it free for everyone.',
		rarity: 'uncommon',
	},
};

export function isKnownBadgeSlug(slug: string): slug is BadgeSlug {
	return Object.hasOwn(BADGE_CATALOG, slug);
}

export function resolveBadgeDefinition(slug: string): BadgeDefinition | null {
	return isKnownBadgeSlug(slug) ? BADGE_CATALOG[slug] : null;
}

/**
 * Returns `true` when a newly allocated `userNumber` qualifies for the automatic
 * "Early Supporter" badge (`#1` through `#50`).
 */
export function shouldAutoAwardEarlySupporter(
	userNumber: number | null | undefined,
): boolean {
	return (
		typeof userNumber === 'number' &&
		Number.isInteger(userNumber) &&
		userNumber >= 1 &&
		userNumber <= EARLY_SUPPORTER_MAX_USER_NUMBER
	);
}
