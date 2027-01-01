import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from 'astro/markdown';
import { describe, expect, it } from 'vitest';
import {
	courseFrontmatterSchema,
	sumCourseDurationSeconds,
} from '../src/lib/courses';

const COURSES_DIR = join(process.cwd(), 'src', 'content', 'courses');

describe('src/content/courses/*.md content collection validation', () => {
	it('validates every course Markdown file against courseFrontmatterSchema', () => {
		const files = readdirSync(COURSES_DIR).filter((file) => file.endsWith('.md'));
		expect(files.length).toBeGreaterThan(0);

		for (const filename of files) {
			const rawMarkdown = readFileSync(join(COURSES_DIR, filename), 'utf-8');
			const { frontmatter, content } = parseFrontmatter(rawMarkdown);

			const parsed = courseFrontmatterSchema.parse(frontmatter);
			expect(parsed.syllabus.length).toBeGreaterThan(0);
			expect(content.trim().length).toBeGreaterThan(0);
		}
	});

	it('configures the dummy starter course as a 1-hour (3600s) Rp24.404 / 69-sales / 90-days curriculum', () => {
		const raw = readFileSync(
			join(COURSES_DIR, 'astro-cloudflare-from-zero.md'),
			'utf-8',
		);
		const { frontmatter } = parseFrontmatter(raw);
		const course = courseFrontmatterSchema.parse(frontmatter);

		expect(sumCourseDurationSeconds(course.syllabus)).toBe(3600);
		expect(course.pricing).toEqual({
			amountIdr: 24_404,
			unlockSalesTarget: 69,
			freeAfterDays: 90,
		});
	});
});
